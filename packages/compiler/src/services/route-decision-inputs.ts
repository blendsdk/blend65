import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { SlicePair, RouteWorkBudget } from "./route-admission.js";
import type { RouteSegmentTable } from "./route-segments.js";
import {
  routeDeviceAddress,
  routeMemoryAddress,
  routeReadsMemory,
  routeAddressValue,
  routePlacementInput,
} from "./route-memory.js";
import { deriveRouteValueFacts, routeStateNames, routeUntainted } from "./route-value-flow.js";
import type { RouteValueFacts } from "./route-value-flow.js";
import { routeStableAddress } from "./route-address-inputs.js";

/** Actual stores count even when optional memory-effect metadata was omitted. */
function writes(instruction: MachineInstruction): boolean {
  return (
    instruction.memory.some((effect) => effect.kind === "write") ||
    (instruction.mode !== "accumulator" &&
      ["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror", "pha", "php"].includes(
        instruction.opcode,
      ))
  );
}

/** Exclude physically disjoint writes before classifying interrupt-shared storage. */
function mayWriteByte(
  instruction: MachineInstruction,
  address: number,
  program: MachineProgram,
): boolean {
  if (instruction.opcode === "pha" || instruction.opcode === "php")
    return address >= 0x100 && address < 0x200;
  const direct = routeMemoryAddress(instruction, program);
  if (direct !== undefined) return direct === address;
  if (instruction.mode === "zero-page-x" || instruction.mode === "zero-page-y")
    return address < 0x100;
  if (instruction.mode === "absolute-x" || instruction.mode === "absolute-y") {
    const base = routeMemoryAddress({ ...instruction, mode: "absolute" }, program);
    if (base !== undefined) return ((address - base) & 0xffff) < 256;
  }
  return true;
}

/** Use the source entry kind and actual execution domain, not generated function names. */
function asynchronous(fn: MachineFunction, program: MachineProgram): boolean {
  const key = fn.sourceFunction === undefined ? undefined : bindingIdentityKey(fn.sourceFunction);
  const domains = program.cycleSource?.executionDomains?.find(
    (item) => bindingIdentityKey(item.function) === key,
  )?.domains;
  const sourceKind = program.cycleSource?.semantic.functions.find(
    (item) => bindingIdentityKey(item.id) === key,
  )?.entryKind;
  return (
    (fn.executionContext !== undefined && fn.executionContext.domain !== "main") ||
    sourceKind === "interrupt" ||
    domains?.some((domain) => domain !== "main") === true
  );
}

/** One occurrence in the full ordered observation stream. */
interface InputObservation {
  readonly instruction: MachineInstruction;
  readonly read: boolean;
  readonly site: string | undefined;
  readonly address: number | null | undefined;
  readonly operation: string;
  readonly eligible: boolean;
}

/**
 * Pair complete source/address/count/order streams, including volatile writes
 * and call markers. Entry bytes additionally require no preceding possible
 * write and an address outside both serialized images. After pairing, one
 * contextual forward flow carries every unpaired value to its actual consumers.
 * @param pairs Unique physical fragments of the same checked source.
 * @param baselineTable Actual direct construction and attempt-local input facts.
 * @param candidateTable Final challenger and attempt-local input facts.
 * @param budget Shared finite proof-work allowance.
 * @returns False on unclosed analysis; no partial relation can admit a route.
 */
export function pairRouteInputs(
  pairs: readonly SlicePair[],
  baselineTable: RouteSegmentTable,
  candidateTable: RouteSegmentTable,
  budget: RouteWorkBudget,
): boolean {
  const baseline = baselineTable.program;
  const candidate = candidateTable.program;
  const tables = [baselineTable, candidateTable] as const;
  for (const table of tables)
    if (!deriveRouteValueFacts(table.program, table.inputs, new Set(), budget)) return false;
  const seeds = [new Set<MachineInstruction>(), new Set<MachineInstruction>()] as const;
  const inventories = [baseline, candidate].map((program) => {
    const result = [];
    for (const fn of [program.startup, ...program.functions]) {
      if (!asynchronous(fn, program)) continue;
      for (const block of fn.blocks)
        for (const instruction of block.instructions) {
          if (--budget.remaining < 0) return result;
          if (writes(instruction)) result.push(instruction);
        }
    }
    return result;
  });
  for (const pair of pairs) {
    const streams = [pair.baseline, pair.candidate].map((slice, side) => {
      const program = tables[side]!.program;
      const facts = tables[side]!.inputs;
      const result: InputObservation[] = [];
      for (const instruction of slice.instructions) {
        if (--budget.remaining < 0) break;
        if (instruction.opcode === "jsr") {
          result.push({
            instruction,
            read: false,
            site: JSON.stringify(["call", instruction.source, instruction.sourceIteration ?? null]),
            address: null,
            operation: "call",
            eligible: true,
          });
          continue;
        }
        const read = routeReadsMemory(instruction);
        const write = writes(instruction);
        if (!read && !write) continue;
        const entry = read ? facts.reads.get(instruction) : undefined;
        const address = entry?.address ?? routeMemoryAddress(instruction, program);
        let shared = false;
        for (const writer of inventories[side]!) {
          if (--budget.remaining < 0) break;
          if (address === undefined || mayWriteByte(writer, address, program)) {
            shared = true;
            break;
          }
        }
        if (
          !shared &&
          entry?.entry !== true &&
          !(address !== undefined && routeDeviceAddress(address)) &&
          !instruction.memory.some((effect) => effect.volatile)
        )
          continue;
        if (read) pair.inputReads.add(instruction);
        const source =
          instruction.source ??
          (slice.segment.source === undefined ? slice.segment.key : undefined);
        result.push({
          instruction,
          read,
          address,
          site:
            source === undefined
              ? undefined
              : JSON.stringify([source, instruction.sourceIteration ?? null]),
          operation: JSON.stringify([read, write, read && write ? instruction.opcode : null]),
          eligible:
            entry?.entry !== true ||
            (address !== undefined &&
              entry.earlierWrite === false &&
              tables.every(
                (table) =>
                  table.inputs.image !== undefined &&
                  (address < table.inputs.image[0] || address > table.inputs.image[1]),
              )),
        });
      }
      return result;
    });
    if (budget.remaining < 0) return false;
    const left = streams[0]!,
      right = streams[1]!;
    const sameCount = left.length === right.length;
    const sameOrder = left.every(
      (event, index) =>
        event.site !== undefined &&
        event.site === right[index]?.site &&
        event.operation === right[index]?.operation,
    );
    const sameAddresses = left.every(
      (event, index) =>
        event.address !== undefined &&
        event.address === right[index]?.address &&
        event.eligible &&
        right[index]?.eligible,
    );
    if (!sameCount || !sameOrder || !sameAddresses) continue;
    for (const block of pair.baseline.blocks) pair.pairedBlocks[0].add(block);
    for (const block of pair.candidate.blocks) pair.pairedBlocks[1].add(block);
    for (const [index, event] of left.entries()) {
      if (!event.read) continue;
      const other = right[index]!;
      pair.inputPairs.set(event.instruction, other.instruction);
      pair.pairedInputs[0].add(event.instruction);
      pair.pairedInputs[1].add(other.instruction);
    }
  }
  for (const pair of pairs) {
    for (const [side, slice] of [pair.baseline, pair.candidate].entries()) {
      for (const instruction of slice.instructions) {
        if (--budget.remaining < 0) return false;
        if (pair.inputReads.has(instruction) && !pair.pairedInputs[side]!.has(instruction))
          seeds[side]!.add(instruction);
        if (!routePlacementInput(instruction)) continue;
        const stable = routeStableAddress(
          instruction,
          tables[side]!.program,
          tables[1 - side]!.program,
          budget,
        );
        if (instruction.operand?.kind === "label") {
          if (!stable) seeds[side]!.add(instruction);
          continue;
        }
        if (stable) continue;
        const others = (side === 0 ? pair.candidate : pair.baseline).instructions.filter(
          (other) =>
            routePlacementInput(other) &&
            other.opcode === instruction.opcode &&
            JSON.stringify(other.source) === JSON.stringify(instruction.source) &&
            (other.sourceIteration ?? null) === (instruction.sourceIteration ?? null),
        );
        const own = slice.instructions.filter(
          (other) =>
            routePlacementInput(other) &&
            other.opcode === instruction.opcode &&
            JSON.stringify(other.source) === JSON.stringify(instruction.source) &&
            (other.sourceIteration ?? null) === (instruction.sourceIteration ?? null),
        );
        const other = others[own.indexOf(instruction)];
        const value = routeAddressValue(instruction, tables[side]!.program);
        if (
          others.length !== own.length ||
          other === undefined ||
          value === undefined ||
          value !== routeAddressValue(other, tables[1 - side]!.program)
        )
          seeds[side]!.add(instruction);
      }
    }
  }
  for (const [side, table] of tables.entries())
    if (
      seeds[side]!.size > 0 &&
      !deriveRouteValueFacts(table.program, table.inputs, seeds[side]!, budget)
    )
      return false;
  return budget.remaining >= 0;
}

/**
 * Source decisions correlate only when their actual consumed state is clean.
 * Reaching definitions include callee returns, caller entry registers and
 * memory stores; an unrelated paired fragment cannot wash away their taint.
 */
export function routeDecisionCorrelated(
  decision: MachineBlock,
  budget: RouteWorkBudget,
  facts: RouteValueFacts,
): boolean {
  const end = decision.terminator;
  if (end.kind !== "branch" && end.kind !== "long-branch") return true;
  return routeInputsCorrelated(decision, decision.instructions.length, end.uses, facts, budget);
}

/** Query the closed forward state at an instruction or block terminator. */
export function routeInputsCorrelated(
  decision: MachineBlock,
  position: number,
  inputs: MachineInstruction["uses"],
  facts: RouteValueFacts,
  budget: RouteWorkBudget,
): boolean {
  if (--budget.remaining < 0) return false;
  const point =
    position === decision.instructions.length ? decision : decision.instructions[position];
  return point !== undefined && routeUntainted(facts, point, routeStateNames(inputs));
}

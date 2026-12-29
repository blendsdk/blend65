import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { placedEdges } from "./entry-cycle-edges.js";
import { loopBodyDisjoint, placedWriteDisjoint, writesMemory } from "./entry-loop-memory.js";
import { loopCodeVisible, LOOP_INTERRUPT_VECTORS } from "./entry-loop-environment.js";
import {
  controlBranch,
  directByte,
  evaluateControlInstruction,
  loopRam,
  loopRamVisible,
  preheaderState,
} from "./entry-loop-state.js";
import type { LoopMachineState } from "./entry-loop-state.js";
import { closedLoopExecutionContext } from "./entry-execution-context.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { cycleWritePreservesByte } from "./entry-write-address.js";

/** Physical fragments of one source test and update, distinct from its omitted body. */
export interface LoopControlRegion {
  /** Actual initializer's final block. */
  readonly seed: string;
  /** First header fragment. */
  readonly header: string;
  /** All mapped comparison fragments. */
  readonly headers: ReadonlySet<string>;
  /** First successful-body block. */
  readonly body: string;
  /** Source false-condition destination. */
  readonly exit: string;
  /** All update fragments, including carry skips and joins. */
  readonly update: ReadonlySet<string>;
  /** Every body and update fragment. */
  readonly members: ReadonlySet<string>;
  /** True when a separately proved rotation omitted the first test. */
  readonly bottom: boolean;
  /** Independently source-proved number of normally completed iterations. */
  readonly trips: number;
}

/** One deterministic proof-work budget is shared by the placed program. */
export interface LoopEvaluationBudget {
  /** Remaining structural scans, instruction evaluations and transfers. */
  remaining: number;
  /** Work charged, including structural scans and unsuccessful proofs. */
  used: number;
}

/** Control-only clocks; body paths are summarized independently by traversal. */
export interface LoopControlCycles {
  /** All successful tests, normal updates and the final failed test. */
  readonly normal: number;
  /** Test before the first possible abrupt exit, or zero for a rotated loop. */
  readonly first: number;
  /** Tests and updates before the last possible body entry, excluding its update. */
  readonly last: number;
}

/** Consume finite work even for malformed internal cycles. */
function tick(budget: LoopEvaluationBudget): boolean {
  return spendLoopEvaluationWork(budget, 1);
}

/**
 * Reserve structural scans and instruction evaluations in the same finite allowance.
 * A failed reservation records only the cap plus a refusal marker, not admitted work.
 * @param budget Actual analysis allowance, shared by context and loop proofs.
 * @param amount Nonnegative proof work about to be consumed.
 * @returns Whether all requested work was prepaid.
 */
export function spendLoopEvaluationWork(budget: LoopEvaluationBudget, amount: number): boolean {
  if (amount > budget.remaining) {
    budget.used += Math.max(0, budget.remaining) + 1;
    budget.remaining = -1;
    return false;
  }
  budget.used += amount;
  budget.remaining -= amount;
  return true;
}

/**
 * Follow only physical edges inside one control fragment. A fragment may not
 * jump to the body, skip into another update, or borrow an unknown branch flag.
 */
function run(
  start: string,
  allowed: ReadonlySet<string>,
  blocks: ReadonlyMap<string, MachineBlock>,
  state: LoopMachineState,
  budget: LoopEvaluationBudget,
): { target: string; clocks: number } | null {
  let label = start;
  let clocks = 0;
  const visited = new Set<string>();
  while (allowed.has(label)) {
    if (visited.has(label) || !tick(budget)) return null;
    visited.add(label);
    const block = blocks.get(label);
    const edges = block && placedEdges(block, blocks);
    if (!block || !edges?.length) return null;
    for (const i of block.instructions) {
      if (
        !tick(budget) ||
        i.cost.minCycles !== i.cost.maxCycles ||
        !Number.isSafeInteger(i.cost.minCycles) ||
        i.cost.minCycles < 0 ||
        !evaluateControlInstruction(i, state)
      )
        return null;
      clocks += i.cost.minCycles;
    }
    const end = block.terminator;
    let edge = edges[0];
    if (end.kind === "branch" || end.kind === "long-branch") {
      const taken = controlBranch(end.opcode, state);
      if (taken === undefined) return null;
      // Placed edges keep taken first. Equal destinations do not make the
      // taken and untaken instruction paths cost the same.
      edge = edges[taken ? 0 : 1];
    } else if (end.kind !== "jump" && end.kind !== "fallthrough") return null;
    if (!edge) return null;
    clocks += edge.clocks;
    label = edge.target;
  }
  return { target: label, clocks };
}

/** No physical entry may bypass the test entry or the first update fragment. */
function closedEntries(
  region: LoopControlRegion,
  blocks: ReadonlyMap<string, MachineBlock>,
  program: MachineProgram,
  budget: LoopEvaluationBudget,
  code: readonly { readonly start: number; readonly length: number }[],
  forbiddenEntries: readonly LoopWriteRange[],
  objectWrites: ReadonlyMap<MachineInstruction, LoopWriteRange>,
): boolean {
  const firstUpdate = [...region.update][0];
  if (!firstUpdate) return false;
  for (const fn of [program.startup, ...program.functions]) {
    if (
      fn.blocks[0] &&
      (region.headers.has(fn.blocks[0].label) || region.update.has(fn.blocks[0].label))
    )
      return false;
    for (const block of fn.blocks) {
      if (!tick(budget)) return false;
      const end = block.terminator;
      const targets =
        end.kind === "branch"
          ? [end.target, end.fallthrough]
          : end.kind === "long-branch"
            ? [end.fallthrough, end.jump.target]
            : "target" in end
              ? [end.target]
              : [];
      for (const target of targets) {
        if (
          region.headers.has(target) &&
          !region.headers.has(block.label) &&
          !(
            target === region.header &&
            (block.label === region.seed || region.update.has(block.label))
          )
        )
          return false;
        if (
          region.update.has(target) &&
          !region.update.has(block.label) &&
          !(
            target === firstUpdate &&
            (region.members.has(block.label) ||
              (region.body === firstUpdate && region.headers.has(block.label)))
          )
        )
          return false;
      }
      for (const i of block.instructions) {
        if (!tick(budget)) return false;
        // Body pointer stores have their tighter object/counter proof below.
        // Everywhere else, inspect the entire possible indexed/indirect write.
        if (!region.members.has(block.label) || region.update.has(block.label)) {
          const writes = writesMemory(i) || objectWrites.has(i);
          for (const range of code) {
            if (!tick(budget)) return false;
            if (writes && !placedWriteDisjoint(i, range.start, range.length, program, objectWrites))
              return false;
          }
        }
        const operand = i.operand;
        const base = operand?.kind === "label" ? blocks.get(operand.label)?.origin : undefined;
        const address =
          operand?.kind === "absolute"
            ? operand.value
            : base === undefined || operand?.kind !== "label"
              ? undefined
              : base + (operand.offset ?? 0);
        if (address === undefined) continue;
        // A raw entry into an instruction's interior is as unsafe as an entry
        // into a carry block. Code operands are never loop-carried RAM.
        for (const range of forbiddenEntries) {
          if (!tick(budget)) return false;
          if (address >= range.start && address < range.start + range.length) return false;
        }
      }
    }
  }
  return true;
}

/** Include every instruction and transfer byte belonging to these proof dependencies. */
function loopCode(
  labels: Iterable<string>,
  blocks: ReadonlyMap<string, MachineBlock>,
  budget: LoopEvaluationBudget,
): { start: number; length: number }[] | null {
  const code: { start: number; length: number }[] = [];
  for (const label of new Set(labels)) {
    const block = blocks.get(label);
    if (
      !block ||
      block.origin === undefined ||
      !spendLoopEvaluationWork(budget, 1 + block.instructions.length)
    )
      return null;
    const length =
      block.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
      (block.terminator.kind === "return"
        ? 1
        : "cost" in block.terminator
          ? block.terminator.cost.bytes
          : 0);
    if (
      !Number.isSafeInteger(block.origin) ||
      block.origin < 0 ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      block.origin + length > 65536
    )
      return null;
    code.push({ start: block.origin, length });
  }
  return code;
}

/**
 * Evaluate the placed initializer, comparison and update at every source counter
 * value. Callers separately close entries, binary mode and memory interference;
 * this shared numeric check never asks execution-context closure to prove itself.
 *
 * @param region Actual mapped control fragments.
 * @param fact Source recurrence with its constant initializer.
 * @param blocks Actual placed blocks.
 * @param program Program used by the existing preheader memory query.
 * @param low Certified counter's first byte.
 * @param mapping Proved read visibility, or unbanked RAM only.
 * @param budget Shared finite proof-work allowance.
 * @returns Control clocks, or null when the emitted recurrence contradicts the source.
 * @example evaluateLoopRecurrence(region, fact, blocks, program, counterHome, mapping, budget)
 */
export function evaluateLoopRecurrence(
  region: LoopControlRegion,
  fact: FixedLoopFacts,
  blocks: ReadonlyMap<string, MachineBlock>,
  program: MachineProgram,
  low: number,
  mapping: number | undefined,
  budget: LoopEvaluationBudget,
): LoopControlCycles | null {
  if (fact.initial.kind !== "constant") return null;
  const seed = blocks.get(region.seed);
  const end = seed?.terminator;
  if (
    !seed ||
    (end?.kind !== "jump" && end?.kind !== "fallthrough") ||
    end.target !== (region.bottom ? region.body : region.header) ||
    !placedEdges(seed, blocks)
  )
    return null;
  const width = fact.type.kind === "scalar" && fact.type.name === "byte" ? 1 : 2;
  const initial = fact.initial.value;
  const step = fact.step ?? 1;
  if (
    !Number.isInteger(step) ||
    step === 0 ||
    initial < 0 ||
    initial + region.trips * step > (width === 1 ? 255 : 65535) ||
    initial + region.trips * step < 0 ||
    region.trips !== Math.max(0, Math.ceil((fact.bound - initial) / step)) ||
    !spendLoopEvaluationWork(budget, seed.instructions.length)
  )
    return null;
  const seeded = preheaderState(seed.instructions, mapping, (i, byte) =>
    cycleWritePreservesByte(program, i, byte),
  );
  if (
    seeded.memory.get(low) !== (initial & 255) ||
    (width === 2 && seeded.memory.get(low + 1) !== initial >> 8)
  )
    return null;
  const stateAt = (value: number): LoopMachineState => ({
    d: 0,
    mapping,
    memory: new Map(
      width === 1
        ? [[low, value]]
        : [
            [low, value & 255],
            [low + 1, value >> 8],
          ],
    ),
  });
  const valueOf = (state: LoopMachineState) => {
    const lo = state.memory.get(low);
    const hi = width === 1 ? 0 : state.memory.get(low + 1);
    return lo === undefined || hi === undefined ? undefined : lo + hi * 256;
  };
  let total = 0;
  let first = 0;
  let last = 0;
  for (let j = 0; j <= region.trips; j++) {
    const value = initial + j * step;
    if (!(region.bottom && j === 0)) {
      const state = stateAt(value);
      const test = run(region.header, region.headers, blocks, state, budget);
      if (
        !test ||
        test.target !== (j < region.trips ? region.body : region.exit) ||
        valueOf(state) !== value
      )
        return null;
      total += test.clocks;
      if (j === 0) first = total;
    }
    if (j === region.trips) break;
    last = total;
    const state = stateAt(value);
    const update = run([...region.update][0]!, region.update, blocks, state, budget);
    if (
      !update ||
      update.target !== region.header ||
      valueOf(state) !== value + step ||
      state.d !== 0
    )
      return null;
    total += update.clocks;
  }
  return { normal: total, first, last };
}

/**
 * Authenticate seed bytes, then evaluate the final test and update at every
 * source counter value. This is intentionally not an emulator: unsupported
 * operations, unproved pointers, unknown consumed state and exhausted work all
 * yield no proof. After an omitted body only counter bytes and the proved
 * binary-mode contract survive; temporary bytes and A/X/Y/C/Z/N/V do not.
 *
 * @param binary True only after startup and all intervening decimal/status regions close.
 * @returns Control-only clocks, or null when any premise remains unproved.
 */
export function evaluateLoopControl(
  region: LoopControlRegion,
  fact: FixedLoopFacts,
  blocks: ReadonlyMap<string, MachineBlock>,
  program: MachineProgram,
  binary: boolean,
  budget: LoopEvaluationBudget,
): LoopControlCycles | null {
  if (!binary || fact.initial.kind !== "constant") return null;
  const context = closedLoopExecutionContext(
    program,
    (amount) => spendLoopEvaluationWork(budget, amount),
    fact.program,
    budget,
  );
  if (!context?.interruptsClosed) return null;
  const guarded = context.guarded;
  const localCode = loopCode([...region.headers, ...region.members], blocks, budget);
  const initializerCode = loopCode([region.seed], blocks, budget);
  const encodedCode = context.code;
  if (!guarded || !localCode || !initializerCode || !encodedCode) return null;
  // Calls may enter the initializer, but neither an earlier instruction nor a
  // body store may change the initializer or its transfer into the loop.
  const forbiddenEntries = [...localCode, ...guarded.code];
  const code = [...forbiddenEntries, ...initializerCode, ...guarded.setupCode];
  // A writer outside the loop can itself be patched into a loop-code writer.
  // Close over all encoded bytes, while keeping entry and fetch-visibility
  // requirements limited to the actual loop and its setup dependencies.
  // Complete context closure already proves every writer disjoint from all
  // encoded code. Repeating that global cross-product adds no loop premise.
  // If that stronger proof is unavailable, keep the original per-loop check.
  const immutableCode = context.codeStable ? [] : [...code, ...encodedCode];
  if (
    !closedEntries(region, blocks, program, budget, immutableCode, forbiddenEntries, guarded.writes)
  )
    return null;
  const body = new Set([...region.members].filter((label) => !region.update.has(label)));
  const owner = program.functions.find((fn) =>
    fn.blocks.some((block) => block.label === region.header),
  );
  const mapping = context.mapping;
  if (code.some(({ start, length }) => !loopCodeVisible(start, length, mapping))) return null;
  const seed = blocks.get(region.seed);
  if (!seed || [...region.headers, ...region.update].some((label) => !blocks.has(label)))
    return null;
  const end = seed.terminator;
  if (
    (end.kind !== "jump" && end.kind !== "fallthrough") ||
    end.target !== (region.bottom ? region.body : region.header) ||
    !placedEdges(seed, blocks)
  )
    return null;
  const width = fact.type.kind === "scalar" && fact.type.name === "byte" ? 1 : 2;
  const initial = fact.initial.value;
  const step = fact.step ?? 1;
  const maximum = width === 1 ? 255 : 65535;
  if (
    !Number.isInteger(step) ||
    step === 0 ||
    initial + region.trips * step > maximum ||
    initial + region.trips * step < 0 ||
    initial < 0 ||
    initial > maximum ||
    region.trips !== Math.max(0, Math.ceil((fact.bound - initial) / step))
  )
    return null;
  if (!spendLoopEvaluationWork(budget, seed.instructions.length)) return null;
  const seeded = preheaderState(seed.instructions, mapping, (i, byte) =>
    cycleWritePreservesByte(program, i, byte),
  );
  const addresses = new Set<number>();
  for (const label of region.headers)
    for (const i of blocks.get(label)!.instructions) {
      const address = directByte(i);
      if (address !== undefined) {
        addresses.add(address);
        if (width === 2 && loopRam(address - 1)) addresses.add(address - 1);
      }
    }
  const bodyWork =
    [...body].reduce((total, label) => total + (blocks.get(label)?.instructions.length ?? 1), 0) *
    Math.max(1, immutableCode.length + LOOP_INTERRUPT_VECTORS.length);
  for (const low of addresses) {
    // This cheap seed filter selects the candidate home before scanning its body.
    // The shared recurrence evaluator then validates that home independently.
    if (!spendLoopEvaluationWork(budget, bodyWork)) return null;
    if (
      !loopRamVisible(low, mapping) ||
      !loopRamVisible(low + width - 1, mapping) ||
      seeded.memory.get(low) !== (initial & 255) ||
      (width === 2 && seeded.memory.get(low + 1) !== initial >> 8) ||
      !loopBodyDisjoint(
        body,
        blocks,
        program,
        low,
        width,
        step < 0 ? (fact.bodyDomain?.maximum ?? initial) + 1 : fact.bound,
        [...immutableCode, ...LOOP_INTERRUPT_VECTORS],
        undefined,
        mapping,
        owner === undefined ? undefined : guarded.borrows.get(owner.id),
        guarded.writes,
        (instruction) =>
          context.codeStable &&
          context.stackSafe &&
          guarded.calls
            ?.get(instruction)
            ?.some((counter) => counter.address === low && counter.bytes === width) === true,
      )
    )
      continue;
    const recurrence = evaluateLoopRecurrence(region, fact, blocks, program, low, mapping, budget);
    if (recurrence) return recurrence;
  }
  return null;
}

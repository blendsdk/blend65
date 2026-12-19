import type { SourceSpan } from "../project/types.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { machineInstruction } from "./lower-control.js";
import type { MachineFunction, MachineInstruction } from "./machine-types.js";
import type { AppliedRule, RuleSite } from "./optimization-rules.js";

/** A known Y byte, or `null` once two paths disagree or Y was written opaquely. */
type KnownY = number | null;

/**
 * The Y value after one instruction, given its previously proved byte.
 * @param instruction Actual instruction whose register effects are retained.
 * @param before Known incoming byte, or null when no byte has been proved.
 * @returns The resulting byte, or null after an opaque definition or call.
 * @example stepY(loadYZero, null) // 0
 */
export function stepY(instruction: MachineInstruction, before: KnownY): KnownY {
  if (instruction.opcode === "ldy" && instruction.operand?.kind === "immediate")
    return Number(instruction.operand.value) & 0xff;
  if (instruction.opcode === "iny") return before === null ? null : (before + 1) & 0xff;
  if (instruction.opcode === "dey") return before === null ? null : (before - 1) & 0xff;
  if (instruction.opcode === "jsr" || instruction.defines.registers.includes("y")) return null;
  return before;
}

/** Successor labels of one block inside its function. */
function successors(block: MachineFunction["blocks"][number]): readonly string[] {
  const end = block.terminator;
  if (end.kind === "branch") return [end.target, end.fallthrough];
  if (end.kind === "long-branch") return [end.jump.target, end.fallthrough];
  if (end.kind === "jump" || end.kind === "fallthrough") return [end.target];
  return [];
}

/**
 * The Y value on entry to every block: known only when every predecessor in the
 * function agrees. The entry block, any block with no predecessor here, and any
 * block another routine jumps into can be reached with any Y.
 */
function entryValues(
  fn: MachineFunction,
  enteredFromOutside: ReadonlySet<string>,
): ReadonlyMap<string, KnownY> {
  const labels = new Set(fn.blocks.map(({ label }) => label));
  const predecessors = new Map<string, string[]>();
  for (const block of fn.blocks)
    for (const target of successors(block)) {
      if (!labels.has(target)) continue;
      predecessors.set(target, [...(predecessors.get(target) ?? []), block.label]);
    }
  const exit = new Map<string, KnownY>();
  const entry = new Map<string, KnownY>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [index, block] of fn.blocks.entries()) {
      const incoming = predecessors.get(block.label) ?? [];
      let value: KnownY | undefined;
      if (index === 0 || incoming.length === 0 || enteredFromOutside.has(block.label)) value = null;
      else
        for (const label of incoming) {
          if (!exit.has(label)) continue;
          const from = exit.get(label)!;
          value = value === undefined ? from : value === from ? value : null;
        }
      if (value === undefined) continue;
      if (entry.has(block.label) && entry.get(block.label) === value) continue;
      // A block's entry only ever moves from known to unknown, so this settles.
      if (entry.has(block.label) && entry.get(block.label) === null) continue;
      entry.set(block.label, value);
      exit.set(
        block.label,
        block.instructions.reduce((y, i) => stepY(i, y), value),
      );
      changed = true;
    }
  }
  return entry;
}

/** Whether the next instruction overwrites N and Z before anything reads them. */
function flagsReplacedNext(next: MachineInstruction | undefined): boolean {
  return (
    next !== undefined &&
    !next.uses.flags.includes("n") &&
    !next.uses.flags.includes("z") &&
    next.defines.flags.includes("n") &&
    next.defines.flags.includes("z")
  );
}

/**
 * Drop `LDY #k` where Y already holds k, and turn it into `INY` or `DEY` where Y
 * holds k-1 or k+1. `INY`/`DEY` leave N and Z exactly as `LDY #k` would and do
 * not touch carry; a dropped load additionally needs N and Z overwritten by the
 * next instruction, since it no longer sets them.
 * @param cpu Selected CPU, for the replacement instruction's cost.
 * @param all Every emitted routine, including startup, as it will be emitted.
 * @param items Functions the rule may change.
 * @param semanticFor Source owner of a machine function.
 * @returns The changed functions and one applied-rule record.
 * @example knownYIndex(cpu, [startup, ...functions], functions, semanticFor);
 */
export function knownYIndex(
  cpu: CpuFacts,
  all: readonly MachineFunction[],
  items: readonly MachineFunction[],
  semanticFor: (fn: MachineFunction) => SemanticFunction | undefined,
): { readonly functions: readonly MachineFunction[]; readonly applied: readonly AppliedRule[] } {
  const applied: AppliedRule[] = [];
  const functions = items.map((fn) => {
    const own = new Set(fn.blocks.map(({ label }) => label));
    // A block is entered from outside when another routine transfers to it, or
    // when any operand anywhere names it: its own label, or this routine's
    // label plus an offset. This pass sees symbolic code only and ignores
    // numeric operands: source code can name code only through a routine's
    // address, which is that routine's label and so its first block, already
    // treated as entered with any Y.
    const enteredFromOutside = new Set(
      all
        .filter((other) => other.id !== fn.id)
        .flatMap((other) => other.blocks.flatMap(successors))
        .filter((label) => own.has(label)),
    );
    let offsetIntoRoutine = false;
    for (const other of all)
      for (const block of other.blocks)
        for (const { operand } of block.instructions) {
          if (operand?.kind !== "label") continue;
          if (own.has(operand.label)) enteredFromOutside.add(operand.label);
          if (operand.label === fn.id && (operand.offset ?? 0) !== 0) offsetIntoRoutine = true;
        }
    if (offsetIntoRoutine) for (const label of own) enteredFromOutside.add(label);
    const entry = entryValues(fn, enteredFromOutside);
    const sites: RuleSite[] = [];
    const spans: SourceSpan[] = [];
    let savedBytes = 0;
    const blocks = fn.blocks.map((block) => {
      let y: KnownY = entry.get(block.label) ?? null;
      let changedBlock = false;
      const instructions: MachineInstruction[] = [];
      for (const [at, instruction] of block.instructions.entries()) {
        const after = stepY(instruction, y);
        // A load that a final-code check locates by its position (a raw access's
        // recorded sequence) stays exactly where it is; its value is still known.
        const load =
          instruction.opcode === "ldy" &&
          instruction.operand?.kind === "immediate" &&
          instruction.observerOrigins === undefined &&
          y !== null;
        if (load) {
          const k = after!;
          const replacement =
            y === k && flagsReplacedNext(block.instructions[at + 1])
              ? null
              : ((y! + 1) & 0xff) === k
                ? "iny"
                : ((y! - 1) & 0xff) === k
                  ? "dey"
                  : undefined;
          if (replacement !== undefined) {
            sites.push(Object.freeze({ block: block.label, index: at }));
            if (instruction.source !== null) spans.push(instruction.source);
            changedBlock = true;
            if (replacement === null) savedBytes += instruction.cost.bytes;
            else {
              const step = machineInstruction(
                cpu,
                replacement,
                "implied",
                null,
                [],
                instruction.source,
              );
              savedBytes += instruction.cost.bytes - step.cost.bytes;
              instructions.push(step);
            }
            y = after;
            continue;
          }
        }
        instructions.push(instruction);
        y = after;
      }
      return changedBlock
        ? Object.freeze({ ...block, instructions: Object.freeze(instructions) })
        : block;
    });
    const semantic = semanticFor(fn);
    if (sites.length === 0 || semantic === undefined) return fn;
    applied.push(
      Object.freeze({
        ruleId: "cleanup.known-y-index",
        functions: Object.freeze([semantic]),
        changed: Object.freeze(sites),
        obligations: Object.freeze([
          Object.freeze({ kind: "source-equivalence", sites: Object.freeze(spans) }),
          Object.freeze({
            kind: "cost",
            before: Object.freeze({ component: "B", value: String(savedBytes) }),
            after: Object.freeze({ component: "B", value: "0" }),
          }),
        ]),
      }),
    );
    return Object.freeze({ ...fn, blocks: Object.freeze(blocks) });
  });
  return { functions, applied };
}

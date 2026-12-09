import { repairMachineBranches } from "./block-layout.js";
import { BYTE_WINDOW_CHANGED, byteWindowStateMask } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { reachablePredecessors } from "./register-carries.js";

/** Match an immediate instruction with no bus access or source association. */
export function plainImmediate(
  instruction: MachineInstruction | undefined,
  opcode: string,
  value?: number,
) {
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    (value === undefined || instruction.operand.value === value) &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined
  );
}

/** Follow empty jumps and fallthroughs, which emit no instruction, to their real destination. */
function resolve(blocks: ReadonlyMap<string, MachineBlock>, label: string) {
  const seen = new Set<string>();
  let block = blocks.get(label);
  while (
    block !== undefined &&
    block.instructions.length === 0 &&
    (block.terminator.kind === "jump" || block.terminator.kind === "fallthrough") &&
    !seen.has(block.label)
  ) {
    seen.add(block.label);
    block = blocks.get(block.terminator.target);
  }
  return block;
}

/**
 * Remove an immediate load that repeats the value already in A on the only
 * edge into a block. The predecessor's last A definition is the same
 * immediate and nothing after it writes A; only N and Z can differ.
 */
export function repeatedLoads(fn: MachineFunction) {
  const parents = reachablePredecessors(fn);
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  const replaced = new Map<string, MachineBlock>();
  for (const block of fn.blocks) {
    const [first] = block.instructions;
    const from = parents.get(block.label) ?? [];
    const parent = from.length === 1 ? blocks.get(from[0]!) : undefined;
    if (block === fn.blocks[0] || parent === undefined || !plainImmediate(first, "lda")) continue;
    const last = parent.instructions.findLastIndex(
      ({ defines }) => (byteWindowStateMask(defines) & BYTE_WINDOW_CHANGED.a) !== 0,
    );
    const producer = parent.instructions[last];
    // A call's state summary does not name the registers its body changes.
    const transfers = parent.instructions
      .slice(last + 1)
      .some(({ opcode }) => ["jsr", "jmp", "rts", "rti", "brk"].includes(opcode));
    if (
      transfers ||
      !plainImmediate(producer, "lda") ||
      producer?.operand?.kind !== "immediate" ||
      first?.operand?.kind !== "immediate" ||
      producer.operand.value !== first.operand.value
    )
      continue;
    replaced.set(
      block.label,
      Object.freeze({ ...block, instructions: Object.freeze(block.instructions.slice(1)) }),
    );
  }
  return replaced;
}

/** A bare return that no reachable block enters emits a byte that can never execute. */
function withoutDeadReturns(fn: MachineFunction): MachineFunction {
  const parents = reachablePredecessors(fn);
  let changed = false;
  const blocks = fn.blocks.map((block) => {
    if (
      block === fn.blocks[0] ||
      block.instructions.length !== 0 ||
      block.terminator.kind !== "return" ||
      (parents.get(block.label) ?? []).length !== 0
    )
      return block;
    changed = true;
    return Object.freeze({ ...block, terminator: Object.freeze({ kind: "unreachable" as const }) });
  });
  return changed ? Object.freeze({ ...fn, blocks: Object.freeze(blocks) }) : fn;
}

/** Exact body size from the same block placer and branch repair the final layout uses. */
function placedBytes(fn: MachineFunction): number {
  const placed = repairMachineBranches(fn, 0);
  return placed.kind === "complete" ? placed.byteLength : Number.POSITIVE_INFINITY;
}

/**
 * Return directly instead of jumping to a bare return, one site at a time,
 * and keep a change only when the placed body gets smaller. A jump that the
 * placer would turn into a free fallthrough stays as it is.
 */
export function tightenReturns(fn: MachineFunction): MachineFunction {
  let current = withoutDeadReturns(fn);
  for (const { label } of fn.blocks) {
    const blocks = new Map(current.blocks.map((block) => [block.label, block]));
    const block = blocks.get(label);
    if (block?.terminator.kind !== "jump" || block.instructions.length === 0) continue;
    const target = resolve(blocks, block.terminator.target);
    if (target?.instructions.length !== 0 || target.terminator.kind !== "return") continue;
    const trial = withoutDeadReturns(
      Object.freeze({
        ...current,
        blocks: Object.freeze(
          current.blocks.map((other) =>
            other === block ? Object.freeze({ ...block, terminator: target.terminator }) : other,
          ),
        ),
      }),
    );
    if (placedBytes(trial) < placedBytes(current)) current = trial;
  }
  return current;
}

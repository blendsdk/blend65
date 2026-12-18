import type { MachineBlock } from "../machine/machine-types.js";
import type { PlacedCycleEdge } from "./entry-cycle-edges.js";

/** A terminal JSR's already executed prefix and its actual six-clock transfer. */
export interface SteadyCallTransfer {
  /** Original block with only the final call removed from its instruction list. */
  readonly prefix: MachineBlock;
  /** Actual call destination and JSR clocks, not a synthetic JMP or RTS. */
  readonly edge: PlacedCycleEdge;
}

/**
 * Match a placed direct call whose lowering explicitly has no continuation.
 *
 * A steady-state walk must enter this callee rather than demand an RTS that
 * cannot execute. The existing walker still proves every callee edge reaches
 * its anchor; an actual return therefore remains unknown, not a cheap exit.
 * The original complete block retains placement ownership. This temporary
 * instruction-list view only lets ordinary prefix calls keep their existing
 * return-inclusive accounting.
 *
 * @param block Actual placed machine block being measured.
 * @param entries Proved source-function entry identities, not arbitrary block labels.
 * @returns The exact terminal call transfer, or null for any unproved shape.
 * @example const call = steadyCallTransfer(block, functionEntries);
 */
export function steadyCallTransfer(
  block: MachineBlock,
  entries: ReadonlyMap<string, MachineBlock>,
): SteadyCallTransfer | null {
  if (block.terminator.kind !== "unreachable") return null;
  const call = block.instructions.at(-1);
  if (
    call?.opcode !== "jsr" ||
    call.mode !== "absolute" ||
    call.operand?.kind !== "label" ||
    (call.operand.offset ?? 0) !== 0 ||
    !entries.has(call.operand.label) ||
    call.cost.bytes !== 3 ||
    call.cost.minCycles !== 6 ||
    call.cost.maxCycles !== 6
  )
    return null;
  return {
    prefix: { ...block, instructions: block.instructions.slice(0, -1) },
    edge: { target: call.operand.label, clocks: 6 },
  };
}

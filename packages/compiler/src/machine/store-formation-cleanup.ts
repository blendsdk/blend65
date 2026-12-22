import { composedTypedStore } from "./lower-aggregate-direct.js";
import type { MachineFunction, MachineInstruction, MachineStoreLabel } from "./machine-types.js";
import { refreshCachedStoreRegions, requiresStoreRegion } from "./result-store-proofs.js";

/** Match the original encoded step and source, without comparing its observer metadata. */
function sameStep(left: MachineInstruction, right: MachineInstruction): boolean {
  return (
    left.opcode === right.opcode &&
    left.mode === right.mode &&
    left.source === right.source &&
    JSON.stringify(left.operand) === JSON.stringify(right.operand)
  );
}

/**
 * Keep already authenticated store recipes current across proved cleanup.
 * Dead private stores and register forwarding can change the prefix without
 * changing a typed store's destination. Only an exact original full-prefix
 * recipe qualifies, and only in the same function and block with the same label
 * identity. Missing, stale, moved or copied labels gain no authority here.
 *
 * A store whose envelope depends on a captured region, such as a store reusing
 * a pointer cached earlier in its function, keeps its region-owned formation.
 * The region owner re-captures that region over the cleaned body instead.
 *
 * This runs inside the cleanup producer. Final consumers still compare the
 * refreshed recipe with the actual placed instructions; they do not tolerate
 * arbitrary missing or changed steps.
 * @param before Functions supplied to the cleanup rules.
 * @param after Those rules' proved output, before binding and provenance capture.
 * @returns The same instructions with refreshed metadata where the original recipe qualified.
 * @example const functions = refreshStoreFormations(original, cleaned);
 */
export function refreshStoreFormations(
  before: readonly MachineFunction[],
  after: readonly MachineFunction[],
): readonly MachineFunction[] {
  const originals = new Map(before.map((fn) => [fn.id, fn]));
  return after.map((fn) => {
    const original = originals.get(fn.id);
    if (original === undefined) return fn;
    return refreshCachedStoreRegions(
      original,
      Object.freeze({
        ...fn,
        blocks: Object.freeze(
          fn.blocks.map((block) => {
            const prior = original.blocks.find((prior) => prior.label === block.label);
            if (prior === undefined) return block;
            const authentic = new Set<MachineStoreLabel>();
            for (const [index, instruction] of prior.instructions.entries()) {
              const label = instruction.storeLabel;
              if (
                label?.formation?.length === index + 1 &&
                (label.range === undefined || !requiresStoreRegion(label.range)) &&
                label.formation.every((step, at) => sameStep(step, prior.instructions[at]!))
              )
                authentic.add(label);
            }
            if (authentic.size === 0) return block;
            return Object.freeze({
              ...block,
              instructions: Object.freeze(
                block.instructions.map((instruction, index) =>
                  instruction.storeLabel !== undefined && authentic.has(instruction.storeLabel)
                    ? composedTypedStore(instruction, block.instructions.slice(0, index))
                    : instruction,
                ),
              ),
            });
          }),
        ),
      }),
    );
  });
}

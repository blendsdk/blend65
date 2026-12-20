import {
  validUnboundedStoreFormation,
  validUnboundedStoreIndex,
} from "../machine/typed-store-range.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { storeFormationMatches } from "./entry-store-formation.js";

/**
 * Authenticate an unchecked typed store whose actual per-use index has no bound.
 * An unsupported borrowed/result destination or an absent/copyable label is not
 * a substitute for this lowering-owned packet and its complete address recipe.
 * The caller must separately prove positive ordinary-RAM input provenance;
 * authentic source metadata alone never grants an unbounded-write assumption.
 *
 * @param program Complete placed program with its source and storage certificate.
 * @param fn Actual containing function, not another variant with a similar name.
 * @param block Actual containing block.
 * @param index Position of the store in that block.
 * @param charge Shared finite address-proof work budget.
 * @returns Whether this occurrence, recipe and final storage binding are authentic.
 */
export function unboundedTypedStore(
  program: MachineProgram,
  fn: MachineFunction,
  block: MachineBlock,
  index: number,
  charge: (amount: number) => boolean,
): boolean {
  const instruction = block.instructions[index];
  const label = instruction?.storeLabel;
  const proof = label?.unboundedIndex;
  const place = label?.place;
  const access = label?.access;
  const source = program.cycleSource;
  const certificate = program.cycleStorage;
  if (
    !instruction ||
    !label ||
    !proof ||
    !place ||
    !source ||
    !certificate?.closed ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId ||
    proof.program !== source ||
    label.result !== undefined ||
    label.construction !== undefined ||
    label.range !== undefined ||
    label.kind !== "store" ||
    access?.kind !== "typed" ||
    access.operation.kind !== "store" ||
    access.place !== place ||
    access.byte !== label.byte ||
    access.operation.span !== label.span ||
    instruction.source !== label.span ||
    instruction.opcode !== "sta" ||
    instruction.mode !== "indirect-indexed-y" ||
    instruction.operand?.kind !== "absolute" ||
    !Number.isInteger(instruction.operand.value) ||
    instruction.operand.value < 0 ||
    instruction.operand.value > 254 ||
    !validUnboundedStoreIndex(proof, place, label.byte) ||
    !validUnboundedStoreFormation(proof, label.formation, certificate) ||
    (fn.executionContext !== undefined &&
      (fn.executionContext.domain !== "main" || fn.executionContext.activationRoot !== undefined))
  )
    return false;
  const owner = source.semantic.functions.find((owner) => owner.id === fn.sourceFunction);
  const sourceBlock = owner?.blocks.find((block) => block.operations.includes(access.operation));
  if (!sourceBlock || !charge(1 + sourceBlock.operations.length)) return false;
  const occurrences = (fn.cycleBlocks ?? fn.observerBlocks)?.find(
    ([source]) => source === sourceBlock,
  )?.[1];
  return (
    (occurrences ?? [sourceBlock.id]).includes(block.label) &&
    storeFormationMatches(block.instructions, index, label.formation, charge)
  );
}

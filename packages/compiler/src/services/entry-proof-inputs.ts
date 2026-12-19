import type { MachineFunction } from "../machine/machine-types.js";
import type { StorageHome, StorageRequest } from "../storage/storage-types.js";
import { loopRamVisible } from "./entry-loop-state.js";

/**
 * Require the existing storage and direct-read visibility proof for one writer's inputs.
 * A store beneath ROM updates RAM, but its later address/range calculation would read ROM.
 * Check both ends of a certified home, including a word that straddles a banking boundary.
 */
export function proofInputsVisible(
  fn: MachineFunction,
  requests: readonly StorageRequest[],
  homes: ReadonlyMap<string, StorageHome>,
  charge: (amount: number) => boolean,
  mapping?: number,
): boolean {
  const own = requests.filter((request) => request.owner === fn.sourceFunction);
  return (
    charge(own.length + fn.blocks.reduce((n, block) => n + block.instructions.length, 0)) &&
    own.every((request) => {
      const home = homes.get(request.id);
      return (
        home !== undefined &&
        home.bytes === request.bytes &&
        Number.isSafeInteger(home.address) &&
        Number.isSafeInteger(home.bytes) &&
        home.bytes >= 0 &&
        home.address >= 0 &&
        home.address + home.bytes <= 65536 &&
        loopRamVisible(home.address, mapping) &&
        loopRamVisible(home.address + home.bytes - 1, mapping)
      );
    }) &&
    fn.blocks.every((block) =>
      block.instructions.every(
        (instruction) =>
          instruction.operand?.kind !== "absolute" ||
          !["absolute", "zero-page"].includes(instruction.mode) ||
          ["sta", "stx", "sty", "jsr", "jmp"].includes(instruction.opcode) ||
          loopRamVisible(instruction.operand.value, mapping),
      ),
    )
  );
}

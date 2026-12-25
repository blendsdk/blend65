import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { sidMutation } from "../../test-support/sid-observer-mutation.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { validateSizeObservers } from "./size-observers.js";

const SOURCE = `module Game;
function main():void{
  poke($D404,$10);poke($D404,$11);
  poke($D020,2);poke($DC00,$7F);poke($C000,9);
}`;

/** Match an attributed device store, not an incidental setup instruction. */
function storesAt(instruction: MachineInstruction, address: number): boolean {
  return (
    instruction.opcode === "sta" &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === address &&
    instruction.observerOrigins?.some(({ kind }) => kind === "raw") === true
  );
}

describe("optimized mixed SID and other observable writes", () => {
  it("should admit the full trace without erasing adjacent control writes", () => {
    const input = effectFixture(SOURCE, "size", false, "original", "c64-pal-prg-kernal-6581", true);
    expect(input.loweringInput?.optimizationFacts).toBeDefined();
    expect(validateSizeObservers(input).kind).toBe("complete");
    const writes = input.candidate.shared.layout.program.functions.flatMap(({ blocks }) =>
      blocks.flatMap(({ instructions }) =>
        instructions
          .filter(
            (instruction) =>
              instruction.opcode === "sta" &&
              instruction.operand?.kind === "absolute" &&
              instruction.observerOrigins?.some(({ kind, byte }) => kind === "raw" && byte === 0),
          )
          .map(({ operand }) => (operand?.kind === "absolute" ? operand.value : -1)),
      ),
    );
    expect(writes).toEqual([0xd404, 0xd404, 0xd020, 0xdc00, 0xc000]);
  });

  it.each(["reference", "candidate"] as const)(
    "should refuse a missing repeated control write in %s",
    (side) => {
      let removed = 0;
      const input = sidMutation(
        SOURCE,
        side,
        (program): MachineProgram => ({
          ...program,
          functions: program.functions.map((fn) => ({
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: block.instructions.filter((instruction) => {
                if (removed === 0 && storesAt(instruction, 0xd404)) {
                  removed += 1;
                  return false;
                }
                return true;
              }),
            })),
          })),
        }),
        true,
      );
      expect(removed).toBe(1);
      expect(validateSizeObservers(input).kind).not.toBe("complete");
      expect(validateResidualEffects(input).kind).not.toBe("complete");
    },
  );

  it.each(["reference", "candidate"] as const)(
    "should refuse complete SID and CIA source sequences swapped in %s",
    (side) => {
      let swapped = false;
      const input = sidMutation(
        SOURCE,
        side,
        (program): MachineProgram => ({
          ...program,
          functions: program.functions.map((fn) => ({
            ...fn,
            blocks: fn.blocks.map((block) => {
              const first = block.instructions.find((instruction) => storesAt(instruction, 0xd404));
              const second = block.instructions.find((instruction) =>
                storesAt(instruction, 0xdc00),
              );
              if (!first || !second) return block;
              const operations = [first, second].map(
                (instruction) =>
                  instruction.observerOrigins!.find(({ kind }) => kind === "raw")!.operation,
              );
              const groups = operations.map((operation) =>
                block.instructions.filter((instruction) =>
                  instruction.observerOrigins?.some((origin) => origin.operation === operation),
                ),
              );
              expect(groups.map((group) => group.length)).toEqual([2, 2]);
              swapped = true;
              return {
                ...block,
                instructions: block.instructions.flatMap((instruction) => {
                  for (const index of [0, 1]) {
                    if (instruction === groups[index]![0]) return groups[1 - index]!;
                    if (groups[index]!.includes(instruction)) return [];
                  }
                  return [instruction];
                }),
              };
            }),
          })),
        }),
        true,
      );
      expect(swapped).toBe(true);
      expect(validateSizeObservers(input).kind).not.toBe("complete");
      expect(validateResidualEffects(input).kind).not.toBe("complete");
    },
  );
});

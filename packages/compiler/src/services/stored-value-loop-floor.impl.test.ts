import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";

/** Query the actual array store using the placed program and the normal finite budget. */
function pixelRange(program: MachineProgram) {
  const store = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find(
      (instruction) =>
        instruction.storeLabel?.place?.rootType?.kind === "array" &&
        instruction.storeLabel.place.rootType.length === 64 &&
        instruction.storeLabel.place.path.length > 0,
    );
  expect(store).toBeDefined();
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((block) => [block.label, block] as const),
    ),
  );
  let work = 0;
  return guardedLoopWrites(program, blocks, (amount) => (work += amount) <= 2_000_000)?.writes.get(
    store!,
  );
}

describe("placed loop-counter floors", () => {
  it.each(["i", "word(i) + 0"])(
    "should refuse a nonzero unit-step floor after the emitted seed changes for %s",
    (index) => {
      const program = effectFixture(
        `module Game;
place(at: $4000) let pixels: byte[64];
function main(): void {
  asm_sei();
  for (let i: byte = 3; i < 8; i += 1) { pixels[${index}] = 9; }
}`,
        "none",
        false,
      ).reference.shared.layout.program;
      const original = pixelRange(program);
      expect(original).toBeDefined();
      expect(original!.start + original!.length).toBe(0x4008);
      let seeds = 0;
      const changed: MachineProgram = {
        ...program,
        functions: program.functions.map((fn) => ({
          ...fn,
          blocks: fn.blocks.map((block) => ({
            ...block,
            instructions: block.instructions.map((instruction) => {
              if (
                instruction.opcode !== "lda" ||
                instruction.mode !== "immediate" ||
                instruction.operand?.kind !== "immediate" ||
                instruction.operand.value !== 3
              )
                return instruction;
              seeds++;
              return { ...instruction, operand: { ...instruction.operand, value: 0 } };
            }),
          })),
        })),
      };
      expect(seeds).toBe(1);
      // The header still bounds the byte counter. Only the source-only floor is
      // lost, so the original maximum-only envelope remains available.
      expect(pixelRange(changed)).toMatchObject({ start: 0x4000, length: 8 });
    },
  );
});

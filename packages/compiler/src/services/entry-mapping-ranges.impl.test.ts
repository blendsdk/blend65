import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { cycleWriteAddress } from "./entry-write-address.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { rawStoreRanges } from "./entry-raw-store-ranges.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { closeStorage } from "../storage/closure.js";
import { bindMachineProgram } from "../machine/bind.js";
import { layoutC64Program } from "../layout/c64-layout.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import { typedStoreEnvelopes } from "./entry-typed-store-ranges.js";

/** Source guards are unchanged; only the mapping of their later input reads changes. */
function placed(kind: "raw" | "typed", change: boolean) {
  const fixture = effectFixture(
    `module Game;
place(at: $4000) let cells: byte[8];
function main(): void {
  asm_sei();
  ${change ? "poke($01, $37);" : ""}
  for (let index: word = 0; index < 8; index += 1) {
    ${kind === "raw" ? "poke($3000 + index, 1);" : "cells[index] = 1;"}
  }
  while (true) {}
}`,
    "size",
    false,
    "original",
  );
  // Use the real allocator and binder, but make the underlying BASIC RAM the
  // only general function-storage window. Pointer pairs still use real ZP.
  const profile = fixture.checked.profile;
  const selected = {
    ...profile,
    storage: {
      ...profile.storage,
      zeroPage: [{ start: 2, end: 3 }],
      ram: [{ start: 0xa000, end: 0xbfff }],
    },
  };
  const lowered = fixture.candidate.lowered;
  const storage = closeStorage(lowered.inventory, selected.storage, lowered.binder);
  if (storage.kind !== "complete") throw new Error(JSON.stringify(storage));
  const machine = bindMachineProgram(
    { ...lowered.program, storageProfile: selected.storage },
    storage.certificate,
  );
  if (machine.kind !== "complete") throw new Error(JSON.stringify(machine));
  const result = layoutC64Program({
    program: machine.program,
    certificate: storage.certificate,
    profile: selected,
  });
  if (result.kind !== "complete") throw new Error(JSON.stringify(result));
  expect(result.program.cycleStorage!.homes.some((home) => home.address >= 0xa000)).toBe(true);
  return result.program;
}

describe("range proofs remain bound to their CPU read mapping", () => {
  it("should retain the raw bound while the real banked address inputs remain readable", () => {
    const program = placed("raw", false);
    const context = closedExecutionContext(program);
    expect(context).not.toBeNull();
    expect(context?.mapping).toBe(6);
    expect(context?.codeStable).toBe(true);
    expect(
      deriveProgramPathCycles(program).find(({ pathId }) =>
        pathId.startsWith("steady-state.iteration:"),
      )?.cycles,
    ).toEqual({ kind: "exact", value: 3 });
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it.each(["raw", "typed"] as const)(
    "should withdraw a %s envelope after BASIC hides its address inputs",
    (kind) => {
      const program = placed(kind, true);
      const writer = program.functions
        .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
        .find(
          (step) =>
            step.opcode === "sta" &&
            step.mode === "indirect-indexed-y" &&
            step.storeLabel?.access?.kind === kind,
        );
      expect(writer).toBeDefined();
      if (!writer) throw new Error("Expected actual source writer");
      expect(writer.storeLabel?.range).toBeDefined();
      if (kind === "typed") {
        const owner = program.functions.find((fn) =>
          fn.blocks.some((block) => block.instructions.includes(writer)),
        )!;
        expect(
          typedStoreEnvelopes(program, owner, new Map(), () => true, 6).some(
            (entry) => entry.instruction === writer,
          ),
        ).toBe(true);
        expect(
          typedStoreEnvelopes(program, owner, new Map(), () => true).some(
            (entry) => entry.instruction === writer,
          ),
        ).toBe(false);
      }
      const blocks = new Map(
        [program.startup, ...program.functions].flatMap((fn) =>
          fn.blocks.map((block) => [block.label, block] as const),
        ),
      );
      expect(rawStoreRanges(program, () => true, 6).has(writer)).toBe(kind === "raw");
      expect(rawStoreRanges(program, () => true).has(writer)).toBe(false);
      expect(cycleWriteAddress(program, writer).kind).toBe("unknown");
      expect(guardedLoopWrites(program, blocks, () => true)?.writes.has(writer)).toBe(false);
      expect(closedExecutionContext(program)?.codeStable).not.toBe(true);
      expect(cycleWriteAssumptions(program)).toEqual([]);
    },
  );
});

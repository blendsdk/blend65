import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import type { FinalObserverInput } from "./size-observers.js";
import { validateSizeObservers } from "./size-observers.js";

type FinalInstruction = MachineFunction["blocks"][number]["instructions"][number];

/** A fill of a placed array, then a read of its first byte back at the address it was placed at. */
const SOURCE = `module Game;
place(at: $C100) let rows: byte[8];
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { rows[i] = peek($C300); }
  poke($C200, peek($C100));
}`;

/** Build the real reference and candidate for one source. */
function fixture(source = SOURCE): FinalObserverInput {
  return effectFixture(source, "size", false, "original");
}

/** Whether an instruction is the source's raw read at a fixed address. */
function isRawRead(instruction: FinalInstruction, address: number): boolean {
  return (
    instruction.opcode === "lda" &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === address &&
    (instruction.observerOrigins ?? []).some((origin) => origin.kind === "raw")
  );
}

/** Move the first matching instruction of the candidate's main routine to the start of its entry block. */
function hoistInMain(
  input: FinalObserverInput,
  matches: (instruction: FinalInstruction) => boolean,
): { readonly changed: FinalObserverInput; readonly moved: boolean } {
  const program = input.candidate.shared.layout.program;
  let found: FinalInstruction | undefined;
  const functions = program.functions.map((fn) => {
    if (fn.sourceName !== "Game.main") return fn;
    const blocks = fn.blocks.map((block) => {
      if (found !== undefined) return block;
      const index = block.instructions.findIndex(matches);
      if (index < 0) return block;
      found = block.instructions[index];
      return { ...block, instructions: block.instructions.filter((_, i) => i !== index) };
    });
    if (found === undefined) return fn;
    const [entry, ...rest] = blocks;
    return {
      ...fn,
      blocks: [{ ...entry!, instructions: [found, ...entry!.instructions] }, ...rest],
    };
  });
  const shared = input.candidate.shared;
  const changed = {
    ...input,
    candidate: {
      ...input.candidate,
      shared: { ...shared, layout: { ...shared.layout, program: { ...program, functions } } },
    },
  };
  return { changed, moved: found !== undefined };
}

describe("raw reads of placed objects", () => {
  it("should admit a fixed-address read of the placed object it lands in", () => {
    const result = validateSizeObservers(fixture());
    if (result.kind !== "complete") throw new Error(result.reason);
    expect(result.kind).toBe("complete");
  });

  it("should refuse a fixed-address read that also reaches a neighbouring placed object", () => {
    const result = validateSizeObservers(
      fixture(`module Game;
place(at: $C100) let rows: byte[2];
place(at: $C102) let next: byte[2];
function main(): void {
  rows[1] = peek($C300); next[0] = peek($C301);
  poke($C200, byte(peekw($C101)));
}`),
    );
    expect(result.kind).toBe("rejected");
    if (result.kind === "rejected")
      expect(result.reason).toBe("Raw observation overlaps an actual original or selected object");
  });

  it("should refuse a fixed-address read that runs past its placed object into free memory", () => {
    // $C102 belongs to no object, so the word read is not wholly inside `rows`.
    const result = validateSizeObservers(
      fixture(`module Game;
place(at: $C100) let rows: byte[2];
function main(): void {
  rows[1] = peek($C300);
  poke($C200, byte(peekw($C101)));
}`),
    );
    expect(result.kind).toBe("rejected");
  });

  it("should refuse a candidate that moves the read before the store into its object", () => {
    // One straight-line block, so the move changes nothing but the order of
    // the read against the store into the object it reads.
    const input = fixture(`module Game;
place(at: $C100) let rows: byte[2];
function main(): void {
  rows[0] = 5;
  poke($C200, peek($C100));
}`);
    expect(validateSizeObservers(input).kind).toBe("complete");
    const { changed, moved } = hoistInMain(input, (instruction) => isRawRead(instruction, 0xc100));
    expect(moved).toBe(true);
    // Final producer authentication rejects any edited program, so the
    // residual raw-effects proof is called on the moved read directly.
    const result = validateResidualEffects(changed);
    expect(result.kind).toBe("rejected");
    if (result.kind === "rejected")
      expect(result.reason).toBe(
        "A run-time-address read could observe protected memory the candidate changes",
      );
  });
});

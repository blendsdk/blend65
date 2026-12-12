/**
 * Size mode can move a caller's byte index into an untouched register before
 * a direct call. Balanced mode keeps the canonical reload for these callers.
 * A direct or transitive clobber, or a function-value call, requires
 * re-establishing the index after the call. Local debugger homes are allowed.
 */
import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { cost, globalAddress } from "./emitted-routine-support.js";
import type { Artifacts, Instruction } from "./emitted-routine-support.js";

const target = "c64-pal-prg-kernal-6581";
const optimizing = ["balanced", "size"] as const;

/** Keep the guarded index calculation and observable array stores identical. */
function source(kind: "leaf" | "wrapper" | "clobber" | "transitive" | "indirect"): string {
  const functions = {
    leaf: "function touch(): void { stop += 1; }",
    wrapper: "function child(): void { stop += 1; }\nfunction touch(): void { child(); }",
    clobber: "function touch(): void { other[k] = 1; }",
    transitive: "function child(): void { other[k] = 1; }\nfunction touch(): void { child(); }",
    indirect: "function touch(): void { stop += 1; }\nfunction disturb(): void { other[k] = 1; }",
  };
  const call =
    kind === "indirect"
      ? "let action: fn(): void = &touch;\n  if (choose != 0) { action = &disturb; }\n  action();"
      : "touch();";
  return `module Game;
let data: byte[8] = [;0];
let other: byte[8] = [;0];
let seed: byte = 56;
let stop: byte = 0;
let k: byte = 3;
let choose: byte = 1;
${functions[kind]}
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  let ordinal: byte = seed;
  if (ordinal >= 64) { return; }
  let column: byte = ordinal >> 3;
  ${call}
  data[column] = 42;
}
`;
}

/**
 * Locate the literal-42 delivery, distinguishing it from the array-filling
 * loop. Resolve destinations rather than depending on generated symbol hashes.
 */
function delivery(artifacts: Artifacts) {
  const main = linkedRoutine(artifacts, "main");
  const instructions = main.decoded.map(({ instruction }) => instruction);
  const data = globalAddress(main.labels, "data");
  const shown = main.lines.join("\n");
  const accumulatorWriters = new Set([
    "lda",
    "txa",
    "tya",
    "pla",
    "adc",
    "sbc",
    "and",
    "ora",
    "eor",
    "asl",
    "lsr",
    "rol",
    "ror",
    "jsr",
  ]);
  const stores = instructions.flatMap((instruction, position) => {
    if (
      instruction.mnemonic !== "sta" ||
      instruction.address !== data ||
      instruction.index === undefined
    )
      return [];
    // Loading an index after loading 42 is also a valid delivery order.
    const value = instructions
      .slice(0, position)
      .findLast((candidate) => accumulatorWriters.has(candidate.mnemonic));
    return value?.mnemonic === "lda" && value.immediate === 42 ? [position] : [];
  });
  expect(stores, `one indexed literal-42 delivery:\n${shown}`).toHaveLength(1);
  const store = stores[0]!;
  const call = instructions.findLastIndex(
    (instruction, position) => position < store && instruction.mnemonic === "jsr",
  );
  expect(call, `call before the delivery:\n${shown}`).toBeGreaterThanOrEqual(0);
  return { main, instructions, store, call, shown, register: instructions[store]!.index! };
}

/** Accept a direct memory reload or an accumulator reload followed by a transfer. */
function reloadsIndex(instructions: readonly Instruction[], register: "x" | "y"): boolean {
  return instructions.some((instruction, position) => {
    const memory = instruction.mode !== "immediate" && instruction.address !== undefined;
    if (instruction.mnemonic === `ld${register}` && memory) return true;
    if (instruction.mnemonic !== `ta${register}`) return false;
    const previous = instructions[position - 1];
    return (
      previous?.mnemonic === "lda" &&
      previous.mode !== "immediate" &&
      previous.address !== undefined
    );
  });
}

describe.each(optimizing)("call-surviving index registers in %s mode", (mode) => {
  it.each(["leaf", "wrapper"] as const)(
    "should use the selected mode's index handling for an untouched-register %s call",
    async (kind) => {
      const artifacts = await buildProfileSource(source(kind), target, mode);
      const { instructions, call, store, shown, register } = delivery(artifacts);
      const touch = linkedRoutine(artifacts, "touch");
      expect(instructions[call]!.address, shown).toBe(touch.entry);

      if (mode === "balanced") {
        const reference = await buildProfileSource(source(kind), target, "none");
        const canonical = delivery(reference);
        const window = instructions.slice(call + 1, store + 1);
        const canonicalWindow = canonical.instructions.slice(
          canonical.call + 1,
          canonical.store + 1,
        );
        expect(reloadsIndex(canonicalWindow, canonical.register), canonical.shown).toBe(true);
        expect(reloadsIndex(window, register), shown).toBe(true);
        // Compare the reload and store forms without depending on their linked addresses.
        const forms = (instructions: readonly Instruction[]) =>
          instructions.map(({ mnemonic, mode, index, immediate }) => ({
            mnemonic,
            mode,
            index,
            immediate,
          }));
        expect(forms(window), shown).toEqual(forms(canonicalWindow));
        return;
      }

      let transfer = call - 1;
      const beforeCall = instructions[transfer];
      // A debugger home may be committed on either side of the transfer.
      // Its direct STA does not change A or the selected index register.
      if (
        beforeCall?.mnemonic === "sta" &&
        beforeCall.index === undefined &&
        beforeCall.address !== undefined
      )
        transfer -= 1;
      expect(instructions[transfer]?.mnemonic, `transfer at the home store:\n${shown}`).toBe(
        `ta${register}`,
      );
      expect(
        instructions.slice(call + 1, store + 1).map((instruction) => instruction.mnemonic),
        `no index reload between call and delivery:\n${shown}`,
      ).toEqual(["lda", "sta"]);
      expect(instructions[call + 1]!.immediate, shown).toBe(42);
      const window = [instructions[transfer]!, ...instructions.slice(call, store + 1)];
      expect(
        window.reduce((bytes, instruction) => bytes + cost(instruction).bytes, 0),
        `expert transfer/call/load/store window:\n${shown}`,
      ).toBeLessThanOrEqual(9);
      expect(
        window.reduce((cycles, instruction) => cycles + cost(instruction).cycles, 0),
        `expert transfer/call/load/store cycles:\n${shown}`,
      ).toBeLessThanOrEqual(15);
    },
    180_000,
  );

  it.each(["clobber", "transitive", "indirect"] as const)(
    "should reload the index after a %s call",
    async (kind) => {
      const artifacts = await buildProfileSource(source(kind), target, mode);
      const { instructions, call, store, shown, register } = delivery(artifacts);
      expect(
        reloadsIndex(instructions.slice(call + 1, store), register),
        `the delivery index is re-established after the call:\n${shown}`,
      ).toBe(true);
    },
    180_000,
  );
});

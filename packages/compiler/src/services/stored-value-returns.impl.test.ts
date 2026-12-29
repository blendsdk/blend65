import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { storedDirectAddress } from "./entry-stored-writers.js";
import { storedTransferLabel } from "../machine/control-walk.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { closeCanonicalReference, closeCanonicalStorage } from "./size-selection.js";

/** Lower a real word-returning source so both A and X affect the final index. */
function placed(): MachineProgram {
  return effectFixture(
    `module Game;
place(at: $4000) let pixels: byte[64];
let lane: byte = 1;
function current(): word { return word(lane); }
function main(): void { asm_sei(); pixels[current() * 16] = 9; }`,
    "none",
    false,
  ).reference.shared.layout.program;
}

/** Observe the emitted index destination rather than the return declaration. */
function range(program: MachineProgram) {
  const store = program.functions
    .flatMap((fn) => fn.blocks.flatMap((b) => b.instructions))
    .find((i) => i.storeLabel?.place?.path.some((part) => part.kind === "index"));
  expect(store).toBeDefined();
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((b) => [b.label, b] as const),
    ),
  );
  let work = 0;
  return guardedLoopWrites(program, blocks, (n) => (work += n) <= 2_000_000)?.writes.get(store!);
}

/** Replace the return body with one selected machine tail, retaining the source call. */
function tailed(program: MachineProgram, kind: "edge" | "direct" | "indirect") {
  const fn = program.functions.find((fn) => fn.sourceName === "Game.current");
  if (!fn || fn.blocks.length !== 1) throw new Error("Missing single-block word return");
  const original = fn.blocks[0]!;
  const tail: MachineFunction = {
    id: "stored.return.tail",
    blocks: [{ ...original, label: "stored.return.tail.entry" }],
  };
  const tailCall: MachineFunction = {
    ...fn,
    blocks: [
      {
        ...original,
        instructions:
          kind === "edge"
            ? []
            : [
                machineInstruction(
                  NMOS_6510,
                  "jmp",
                  kind === "direct" ? "absolute" : "indirect",
                  kind === "direct"
                    ? { kind: "label", label: tail.id }
                    : { kind: "absolute", value: 0xc100 },
                ),
              ],
        terminator: kind === "edge" ? { kind: "jump", target: tail.id } : { kind: "unreachable" },
        ...(kind === "indirect" ? { indirectTargets: [tail.id] } : {}),
      },
    ],
  };
  return {
    ...program,
    functions: [...program.functions.map((body) => (body === fn ? tailCall : body)), tail],
  };
}

/** Alter one actual result register while leaving the source result and tail graph intact. */
function changedResult(
  program: MachineProgram,
  register: "a" | "x",
  value: number,
): MachineProgram {
  let changed = 0;
  const result = {
    ...program,
    functions: program.functions.map((fn) =>
      fn.id !== "stored.return.tail"
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: block.instructions.map((i, index) => {
                if (
                  index !==
                  block.instructions.findLastIndex((i) => i.defines.registers.includes(register))
                )
                  return i;
                changed++;
                return machineInstruction(
                  NMOS_6510,
                  register === "a" ? "lda" : "ldx",
                  "immediate",
                  { kind: "immediate", value },
                );
              }),
            })),
          },
    ),
  };
  expect(changed).toBe(1);
  return result;
}

/** Keep one local return and one real optimized tail whose result register is unbounded. */
function mixedExit(register: "a" | "x", bounded = false): MachineProgram {
  const type = register === "x" ? "word" : "byte";
  const update =
    register === "x"
      ? `poke($C200, 3); poke($C201, ${bounded ? "0" : "peek($C100)"});`
      : `sample = ${bounded ? "3" : "peek($C100)"};`;
  const placement = register === "x" ? "place(at: $C200) " : "";
  const { checked } = effectFixture(
    `module Game;
place(at: $4000) let pixels: byte[64];
let c: byte = 0;
${placement}let sample: ${type} = 3;
function g(): ${type} { return sample; }
function f(): ${type} { if (c != 0) { return 3; } return g(); }
function main(): void {
  asm_sei();
  c = peek($C101) & 1;
  ${update}
  pixels[word(f()) * 16] = 9;
}`,
    "size",
    false,
  );
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const storage = closeCanonicalStorage(checked, facts);
  if (storage.kind !== "complete") throw new Error("Missing optimized mixed-exit storage");
  const reference = closeCanonicalReference(storage.value);
  if (reference.kind !== "feasible") throw new Error("Missing optimized mixed-exit layout");
  return reference.shared.layout.program;
}

describe("actual stored-value return and tail shapes", () => {
  it.each(["a", "x"] as const)(
    "should deny a mixed local RTS and optimized tail with independently unbounded %s",
    (register) => {
      expect(range(mixedExit(register, true))).toBeDefined();
      const program = mixedExit(register);
      const fn = program.functions.find((body) => body.sourceName === "Game.f");
      const callee = program.functions.find((body) => body.sourceName === "Game.g");
      expect(fn).toBeDefined();
      expect(callee).toBeDefined();
      const targets = new Set([callee!.id, callee!.blocks[0]!.label]);
      expect(fn!.blocks.some((block) => block.terminator.kind === "return")).toBe(true);
      expect(
        fn!.blocks.some(
          (block) =>
            ((block.terminator.kind === "jump" || block.terminator.kind === "fallthrough") &&
              targets.has(block.terminator.target)) ||
            block.instructions.some(
              (i) => i.opcode === "jmp" && targets.has(storedTransferLabel(i) ?? ""),
            ),
        ),
      ).toBe(true);
      expect(
        fn!.blocks
          .flatMap((block) => block.instructions)
          .some((i) => i.opcode === "jsr" && targets.has(storedTransferLabel(i) ?? "")),
      ).toBe(false);
      const sample = program.data.find((data) => data.sourceName === "Game.sample");
      const address = program.cycleData?.find(([id]) => id === sample?.id)?.[1];
      expect(address).toBeDefined();
      const instructions = callee!.blocks.flatMap((block) => block.instructions);
      expect(
        instructions.some(
          (i) => ["lda", "ldx"].includes(i.opcode) && storedDirectAddress(program, i) === address,
        ),
      ).toBe(true);
      if (register === "x") {
        expect(address).toBe(0xc200);
        expect(
          instructions.some(
            (i) => i.opcode === "lda" && storedDirectAddress(program, i) === address,
          ),
        ).toBe(true);
        expect(
          instructions.some(
            (i) =>
              ["lda", "ldx"].includes(i.opcode) && storedDirectAddress(program, i) === address! + 1,
          ),
        ).toBe(true);
        expect(instructions.some((i) => i.defines.registers.includes("x"))).toBe(true);
        expect(
          program.functions
            .filter((body) => body.sourceName === "Game.main")
            .flatMap((body) => body.blocks.flatMap((block) => block.instructions))
            .some((i) => i.opcode === "sta" && storedDirectAddress(program, i) === address! + 1),
        ).toBe(true);
      }
      expect(range(program)).toBeUndefined();
    },
  );

  it.each(["edge", "direct", "indirect"] as const)(
    "should join both actual return registers through a %s tail",
    (kind) => {
      const program = tailed(placed(), kind);
      expect(range(program)).toBeDefined();
      expect(range(changedResult(program, "a", 255))).toBeUndefined();
      expect(range(changedResult(program, "x", 1))).toBeUndefined();
    },
  );

  it("should deny an unknown tail even if an earlier physical block has a bounded return", () => {
    const program = tailed(placed(), "direct");
    const changed = {
      ...program,
      functions: program.functions.map((fn) =>
        fn.sourceName !== "Game.current"
          ? fn
          : {
              ...fn,
              blocks: fn.blocks.map((block) => ({
                ...block,
                instructions: [
                  machineInstruction(NMOS_6510, "jmp", "absolute", {
                    kind: "absolute",
                    value: 0xc123,
                  }),
                ],
              })),
            },
      ),
    };
    expect(range(changed)).toBeUndefined();
  });
});

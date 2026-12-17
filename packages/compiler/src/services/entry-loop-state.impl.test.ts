import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { closedDecimal } from "./entry-loop-memory.js";
import { loopCodeVisible } from "./entry-loop-environment.js";
import { controlBranch, evaluateControlInstruction, preheaderState } from "./entry-loop-state.js";
import type { LoopMachineState } from "./entry-loop-state.js";

const profile = selectTargetProfile("c64-pal-prg-kernal-6581");
if (profile.kind !== "complete") throw new Error("Expected the real CPU profile");
const implied = (op: string) =>
  op === "jsr"
    ? machineInstruction(profile.profile.cpu, op, "absolute", { kind: "label", label: "callee" })
    : machineInstruction(profile.profile.cpu, op, "implied", null);
const immediate = (op: string, value: number) =>
  machineInstruction(profile.profile.cpu, op, "immediate", { kind: "immediate", value });

describe("loop-control CPU state", () => {
  it.each([
    [0x9fff, 2, undefined, false],
    [0xa000, 2, 7, false],
    [0xa000, 2, 6, true],
    [0xe000, 2, 6, false],
    [0xe000, 2, 5, true],
    [0xd000, 2, 6, false],
    [0xc000, 2, undefined, true],
  ] as const)(
    "should prove placed code visibility at %i+%i with mapping %s: %s",
    (address, length, mapping, visible) => {
      expect(loopCodeVisible(address, length, mapping)).toBe(visible);
    },
  );

  it("should require RAM visibility for banked control temporaries, not only counter homes", () => {
    const load = machineInstruction(profile.profile.cpu, "lda", "absolute", {
      kind: "absolute",
      value: 0xa000,
    });
    for (const mapping of [undefined, 7]) {
      expect(evaluateControlInstruction(load, { mapping, memory: new Map([[0xa000, 1]]) })).toBe(
        false,
      );
    }
    expect(evaluateControlInstruction(load, { mapping: 6, memory: new Map([[0xa000, 1]]) })).toBe(
      true,
    );
  });

  it.each(["bcc", "bcs", "beq", "bne", "bmi", "bpl", "bvs", "bvc"])(
    "should require the actual flag consumed by %s",
    (opcode) => {
      expect(controlBranch(opcode, { memory: new Map() })).toBeUndefined();
    },
  );
  it("should preserve carry through loads, stores and INC while changing N/Z", () => {
    const state: LoopMachineState = { a: 0xff, c: 1, d: 0, memory: new Map([[0x20, 0xff]]) };
    expect(evaluateControlInstruction(immediate("lda", 0), state)).toBe(true);
    expect(state).toMatchObject({ a: 0, c: 1, z: 1, n: 0 });
    expect(
      evaluateControlInstruction(
        machineInstruction(profile.profile.cpu, "inc", "zero-page", {
          kind: "absolute",
          value: 0x20,
        }),
        state,
      ),
    ).toBe(true);
    expect(state.memory.get(0x20)).toBe(0);
    expect(state).toMatchObject({ c: 1, z: 1, n: 0 });
    expect(
      evaluateControlInstruction(
        machineInstruction(profile.profile.cpu, "sta", "zero-page", {
          kind: "absolute",
          value: 0x21,
        }),
        state,
      ),
    ).toBe(true);
    expect(state).toMatchObject({ c: 1, z: 1, n: 0 });
  });

  it.each(["adc", "sbc"])("should require C and proved D=0 at %s", (op) => {
    for (const flags of [{ c: 0, d: 1 }, { c: 0 }, { d: 0 }]) {
      expect(
        evaluateControlInstruction(immediate(op, 1), { a: 9, ...flags, memory: new Map() }),
      ).toBe(false);
    }
    const state = { a: 9, c: op === "adc" ? 0 : 1, d: 0, memory: new Map() };
    expect(evaluateControlInstruction(immediate(op, 1), state)).toBe(true);
    expect(state.a).toBe(op === "adc" ? 10 : 8);
  });

  it("should use actual binary overflow and no-borrow flags", () => {
    const state: LoopMachineState = { a: 127, c: 0, d: 0, memory: new Map() };
    expect(evaluateControlInstruction(immediate("adc", 1), state)).toBe(true);
    expect(state).toMatchObject({ a: 128, n: 1, v: 1, z: 0, c: 0 });
    expect(evaluateControlInstruction(implied("sec"), state)).toBe(true);
    expect(evaluateControlInstruction(immediate("sbc", 1), state)).toBe(true);
    expect(state).toMatchObject({ a: 127, n: 0, v: 1, z: 0, c: 1 });
  });

  it("should not invent values for consumed unknown registers or memory", () => {
    const state: LoopMachineState = { d: 0, memory: new Map() };
    expect(evaluateControlInstruction(immediate("cmp", 1), state)).toBe(false);
    expect(evaluateControlInstruction(implied("tax"), state)).toBe(false);
    expect(
      evaluateControlInstruction(
        machineInstruction(profile.profile.cpu, "lda", "zero-page", {
          kind: "absolute",
          value: 0x20,
        }),
        state,
      ),
    ).toBe(false);
    expect(evaluateControlInstruction(implied("php"), state)).toBe(false);
    expect(evaluateControlInstruction(implied("plp"), state)).toBe(false);
  });

  it("should forget a seed after an unresolved store", () => {
    const state = preheaderState([
      immediate("lda", 7),
      machineInstruction(profile.profile.cpu, "sta", "zero-page", {
        kind: "absolute",
        value: 0x20,
      }),
      machineInstruction(profile.profile.cpu, "sta", "indirect-indexed-y", {
        kind: "absolute",
        value: 0x30,
      }),
    ]);
    expect(state.memory.size).toBe(0);
  });

  it.each([1, 0x100, 0xd000, 0xffff])(
    "should not interpret mapped or reserved memory at %i",
    (value) => {
      expect(
        evaluateControlInstruction(
          machineInstruction(profile.profile.cpu, "lda", "absolute", { kind: "absolute", value }),
          { memory: new Map([[value, 1]]) },
        ),
      ).toBe(false);
    },
  );
});

describe("closed decimal regions", () => {
  it("should admit a straight-line SED/CLD pair", () => {
    expect(closedDecimal([implied("sed"), immediate("adc", 1), implied("cld")], 0)).toBe(true);
  });
  it.each(["jsr", "php", "plp", "rti", "brk", "sed"])(
    "should not close decimal state through %s",
    (op) => {
      expect(closedDecimal([implied("sed"), implied(op), implied("cld")], 0)).toBe(false);
    },
  );
  it("should not close an unterminated decimal region", () => {
    expect(closedDecimal([implied("sed"), immediate("adc", 1)], 0)).toBe(false);
  });
});

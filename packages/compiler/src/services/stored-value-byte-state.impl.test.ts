import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { exactStoredByte, joinStoredBytes, stepStoredByte } from "./entry-stored-byte-state.js";
import type { StoredByteBounds, StoredByteState } from "./entry-stored-byte-state.js";

/** Start from arbitrary registers; no declared byte type supplies a value fact. */
function state(a?: StoredByteBounds): StoredByteState {
  return {
    a,
    x: undefined,
    y: undefined,
    carry: undefined,
    binary: true,
    memory: new Map(),
  };
}

/** Use the real target's register/flag effects rather than a hand-written instruction model. */
function immediate(opcode: MachineInstruction["opcode"], value: number) {
  return machineInstruction(NMOS_6510, opcode, "immediate", { kind: "immediate", value });
}

/** Replay one actual instruction with an exact memory or literal operand. */
function step(
  current: StoredByteState,
  opcode: MachineInstruction["opcode"],
  value: number,
  mode: "immediate" | "accumulator" | "absolute" = "immediate",
) {
  const instruction =
    mode === "immediate"
      ? immediate(opcode, value)
      : machineInstruction(
          NMOS_6510,
          opcode,
          mode,
          mode === "accumulator" ? null : { kind: "absolute", value: 0xc100 },
        );
  return stepStoredByte(
    instruction,
    current,
    () => exactStoredByte(value),
    () => undefined,
  );
}

describe("inclusive stored-byte instruction bounds", () => {
  it("should bound unknown inputs by every immediate mask, including zero and all bits", () => {
    for (let mask = 0; mask < 256; mask++) {
      const current = state();
      step(current, "and", mask);
      expect(current.a).toEqual({ minimum: 0, maximum: mask });
    }
    expect(joinStoredBytes([exactStoredByte(3), undefined])).toBeUndefined();
    expect(joinStoredBytes([])).toBeUndefined();
  });

  it("should include carry, borrow and wrap rather than treating byte arithmetic as integers", () => {
    for (const [opcode, left, right, carry, expected] of [
      ["adc", 255, 0, 1, 0],
      ["adc", 127, 128, 0, 255],
      ["sbc", 0, 0, 0, 255],
      ["sbc", 0, 255, 1, 1],
    ] as const) {
      const current = state(exactStoredByte(left));
      current.carry = carry;
      step(current, opcode, right);
      expect(current.a).toEqual(exactStoredByte(expected));
    }
    const crossing = state({ minimum: 254, maximum: 255 });
    crossing.carry = 0;
    step(crossing, "adc", 1);
    expect(crossing.a).toEqual({ minimum: 0, maximum: 255 });
    const unknownCarry = state(exactStoredByte(3));
    step(unknownCarry, "adc", 4);
    expect(unknownCarry.a).toEqual({ minimum: 7, maximum: 8 });
    const decimal = state(exactStoredByte(9));
    decimal.binary = false;
    step(decimal, "adc", 1);
    expect(decimal.a).toBeUndefined();
  });

  it("should include all byte/rotate results and both possibilities for an unknown carry", () => {
    for (const opcode of ["asl", "lsr", "rol", "ror"] as const) {
      for (let value = 0; value < 256; value++) {
        const current = state(exactStoredByte(value));
        step(current, opcode, 0, "accumulator");
        const results = [0, 1].map((carry) => {
          if (opcode === "asl") return (value << 1) & 255;
          if (opcode === "lsr") return value >>> 1;
          if (opcode === "rol") return ((value << 1) | carry) & 255;
          return (value >>> 1) | (carry << 7);
        });
        for (const result of results) {
          expect(current.a).toBeDefined();
          expect(result).toBeGreaterThanOrEqual(current.a!.minimum);
          expect(result).toBeLessThanOrEqual(current.a!.maximum);
        }
      }
    }
  });

  it("should return memory read-modify-write bounds without changing the accumulator", () => {
    const current = state(exactStoredByte(7));
    expect(step(current, "asl", 3, "absolute")).toEqual(exactStoredByte(6));
    expect(step(current, "inc", 255, "absolute")).toEqual(exactStoredByte(0));
    expect(step(current, "dec", 0, "absolute")).toEqual(exactStoredByte(255));
    expect(current.a).toEqual(exactStoredByte(7));
  });

  it("should clear unsupported outputs and block-local memory across an ordinary call", () => {
    const current = state(exactStoredByte(7));
    step(current, "eor", 255);
    expect(current.a).toBeUndefined();
    current.memory.set(0xc100, exactStoredByte(3));
    current.y = exactStoredByte(2);
    stepStoredByte(
      machineInstruction(NMOS_6510, "jsr", "absolute", { kind: "label", label: "actual.entry" }),
      current,
      () => undefined,
      () => ({ a: exactStoredByte(9), x: exactStoredByte(0) }),
    );
    expect(current.a).toEqual(exactStoredByte(9));
    expect(current.x).toEqual(exactStoredByte(0));
    expect(current.y).toBeUndefined();
    expect(current.carry).toBeUndefined();
    expect(current.memory.size).toBe(0);
  });
});

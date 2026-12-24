import { describe, expect, it } from "vitest";
import { machineCost, machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { tryC64FunctionOrder } from "./c64-function-order.js";
import { orderFixture, orderPlace, orderProfile } from "./function-order-test-support.js";

/** Exact documented instruction forms; the first operand can exclude the cartridge marker. */
function cartridgeFixture(firstOperand = 0xc2c3, origin = 0x7ff3) {
  const cpu = orderProfile().cpu;
  const instruction = (opcode: string, value: number, immediate = false) =>
    machineInstruction(
      cpu,
      opcode,
      immediate ? "immediate" : "absolute",
      immediate ? { kind: "immediate", value } : { kind: "absolute", value },
      [],
    );
  const stores = (base: number) =>
    [1, 2, 3].flatMap((value, index) => [
      instruction("lda", value, true),
      instruction("sta", base + index),
    ]);
  const done = {
    kind: "return" as const,
    opcode: "rts" as const,
    cost: machineCost(cpu, "rts", "implied"),
  };
  const f: MachineFunction = {
    id: "F",
    blocks: [
      {
        label: "F.entry",
        instructions: [instruction("lda", firstOperand), instruction("cmp", 0x3038)],
        terminator: {
          kind: "branch",
          opcode: "bcc",
          uses: { registers: [], flags: ["c"] },
          target: "F.done",
          fallthrough: "F.stores",
          cost: machineCost(cpu, "bcc", "relative"),
        },
      },
      {
        label: "F.stores",
        instructions: stores(0x4000),
        terminator: { kind: "fallthrough", target: "F.done" },
      },
      { label: "F.done", instructions: [], terminator: done },
    ],
  };
  const g: MachineFunction = {
    id: "G",
    blocks: [{ label: "G.entry", instructions: stores(0x4010), terminator: done }],
  };
  const base = orderFixture();
  return {
    ...base,
    loadRange: { ...base.loadRange, end: origin + 39 },
    intervals: [
      base.intervals[0]!,
      {
        id: "program.code.1",
        kind: "code" as const,
        start: origin,
        end: origin + 39,
        bytes: new Array<number>(40).fill(0),
      },
    ],
    program: {
      ...base.program,
      functions: [base.program.functions[0]!, orderPlace(f, origin), orderPlace(g, origin + 24)],
    },
  };
}

describe("firmware-visible code relocation", () => {
  it("refuses a cheaper branch order that would create the cartridge signature", () => {
    const before = cartridgeFixture();
    expect(tryC64FunctionOrder(before, orderProfile())).toBeUndefined();
  });

  it("accepts the same order when one resolved operand byte excludes the signature", () => {
    const trial = tryC64FunctionOrder(cartridgeFixture(0xc2c4), orderProfile());
    expect(trial).toBeDefined();
    expect(trial!.layout.program.functions.find(({ id }) => id === "F")!.origin).toBe(0x8003);
    expect(trial!.proof.fasterBranches).toHaveLength(1);
  });

  it("does not change admission for the same placement away from the cartridge bytes", () => {
    expect(tryC64FunctionOrder(cartridgeFixture(0xc2c3, 0x20f3), orderProfile())).toBeDefined();
  });
});

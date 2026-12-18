import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineBlock, MachineTerminator } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { zeroClockEndpoint } from "./entry-cycle-edges.js";

const nop = machineInstruction(NMOS_6510, "nop", "implied", null);
const block = (label: string, origin: number, terminator: MachineTerminator): MachineBlock => ({
  label,
  origin,
  instructions: [],
  terminator,
});
const fallthrough = (target: string): MachineTerminator => ({ kind: "fallthrough", target });
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
});
const work: MachineBlock = {
  ...block("work", 0x4000, jump("work")),
  instructions: [nop],
};

/** Explicit physical origins distinguish a real free alias from address guesses. */
const blocks = (...values: MachineBlock[]) => new Map(values.map((value) => [value.label, value]));

describe("zero-clock cycle boundaries", () => {
  it("should resolve a physically validated alias chain", () => {
    const placed = blocks(
      block("anchor", 0x4000, fallthrough("middle")),
      block("middle", 0x4000, fallthrough("work")),
      work,
    );
    expect(zeroClockEndpoint("anchor", placed)).toBe("work");
    expect(zeroClockEndpoint("middle", placed)).toBe("work");
  });

  it.each([undefined, "missing"])("should reject an absent start %s", (start) => {
    expect(zeroClockEndpoint(start, blocks(work))).toBeUndefined();
  });

  it("should reject a missing alias destination", () => {
    expect(
      zeroClockEndpoint("anchor", blocks(block("anchor", 0x4000, fallthrough("missing")))),
    ).toBeUndefined();
  });

  it("should reject a nonadjacent alias destination", () => {
    expect(
      zeroClockEndpoint("anchor", blocks(block("anchor", 0x4001, fallthrough("work")), work)),
    ).toBeUndefined();
  });

  it.each([false, true])("should reject a cyclic alias chain with intermediate %s", (chain) => {
    const placed = blocks(
      block("anchor", 0x4000, fallthrough(chain ? "middle" : "anchor")),
      block("middle", 0x4000, fallthrough("anchor")),
    );
    expect(zeroClockEndpoint("anchor", placed)).toBeUndefined();
  });

  it("should stop before an instruction, even when its fallthrough is valid", () => {
    const anchor = { ...block("anchor", 0x3fff, fallthrough("work")), instructions: [nop] };
    expect(zeroClockEndpoint("anchor", blocks(anchor, work))).toBe("anchor");
  });

  it("should stop before a JMP, even when the destination has the same address", () => {
    expect(zeroClockEndpoint("anchor", blocks(block("anchor", 0x4000, jump("work")), work))).toBe(
      "anchor",
    );
  });
});

import { describe, expect, it } from "vitest";
import { NMOS_6510 } from "../target/nmos6510.js";
import { machineCost, machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineTerminator } from "./machine-types.js";
import { repairMachineBranches } from "./block-layout.js";
import { repeatedLoads, tightenReturns } from "./block-tightening.js";

const lda = (value: number) =>
  machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value });
const cmp = (value: number) =>
  machineInstruction(NMOS_6510, "cmp", "absolute", { kind: "absolute", value });
const sta = (value: number) =>
  machineInstruction(NMOS_6510, "sta", "absolute", { kind: "absolute", value });
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: machineCost(NMOS_6510, "jmp", "absolute"),
});
const branch = (opcode: string, target: string, fallthrough: string): MachineTerminator => ({
  kind: "branch",
  opcode,
  target,
  fallthrough,
  uses: { registers: [], flags: ["z"] },
  cost: machineCost(NMOS_6510, opcode, "relative"),
});
const block = (
  label: string,
  instructions: MachineBlock["instructions"],
  terminator: MachineTerminator,
): MachineBlock => ({ label, instructions, terminator });
const ret: MachineTerminator = { kind: "return", opcode: "rts" };

describe("return tightening", () => {
  it("returns directly from an arm when that shrinks the placed body", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(0)], branch("bne", "f.far", "f.near")),
        block("f.near", [sta(2)], jump("f.end")),
        block("f.end", [], ret),
        block("f.far", [sta(3)], jump("f.end")),
      ],
    };
    const bytes = (body: MachineFunction) => {
      const placed = repairMachineBranches(body, 0);
      return placed.kind === "complete" ? placed.byteLength : undefined;
    };
    const tightened = tightenReturns(fn);
    expect(bytes(fn)).toBe(14);
    expect(bytes(tightened)).toBe(12);
    expect(tightened.blocks.filter(({ terminator }) => terminator.kind === "return")).toHaveLength(
      2,
    );
  });

  it("keeps a jump that the placer already turns into a free fallthrough", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [block("f.near", [sta(2)], jump("f.end")), block("f.end", [], ret)],
    };
    expect(tightenReturns(fn)).toBe(fn);
  });

  it("removes a return that no reachable block enters", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [block("f.loop", [sta(2)], jump("f.loop")), block("f.end", [], ret)],
    };
    expect(tightenReturns(fn).blocks[1]?.terminator).toEqual({ kind: "unreachable" });
  });
});

describe("repeated immediate loads", () => {
  it("drops a load whose only incoming edge already holds the same value in A", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(17), cmp(3)], branch("bcs", "f.same", "f.other")),
        block("f.other", [lda(20)], ret),
        block("f.same", [lda(17)], ret),
      ],
    };
    expect([...repeatedLoads(fn).keys()]).toEqual(["f.same"]);
  });

  it("keeps the load when a second edge, a later A write or a call can supply another value", () => {
    const joined: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(17), cmp(3)], branch("bcs", "f.same", "f.other")),
        block("f.other", [lda(20)], jump("f.same")),
        block("f.same", [lda(17)], ret),
      ],
    };
    const overwritten: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(17), lda(5)], branch("bcs", "f.same", "f.other")),
        block("f.other", [], ret),
        block("f.same", [lda(17)], ret),
      ],
    };
    // A call returns its byte in A even though its state summary names only S.
    const called: MachineFunction = {
      id: "f",
      blocks: [
        block(
          "f.test",
          [
            lda(0),
            sta(3),
            machineInstruction(NMOS_6510, "jsr", "absolute", { kind: "label", label: "g" }),
            machineInstruction(NMOS_6510, "cmp", "immediate", { kind: "immediate", value: 17 }),
          ],
          branch("bne", "f.other", "f.same"),
        ),
        block("f.other", [], ret),
        block("f.same", [lda(0), sta(4)], ret),
      ],
    };
    expect(repeatedLoads(joined).size).toBe(0);
    expect(repeatedLoads(overwritten).size).toBe(0);
    expect(repeatedLoads(called).size).toBe(0);
  });
});

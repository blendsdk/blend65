import { describe, expect, it } from "vitest";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile } from "./lowering-test-support.js";
import type { MachineBlock, MachineInstruction, MachineTerminator } from "./machine-types.js";
import { cheapestFlagSettle } from "./returned-flag-settle.js";

const cpu = selectedProfile().cpu;
const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const immediate = (opcode: string) =>
  machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value: 1 });
const absolute = (opcode: string, mode = "absolute") =>
  machineInstruction(cpu, opcode, mode, { kind: "absolute", value: 0x4300 });

const RETURN: MachineTerminator = { kind: "return" };
const UNREACHABLE: MachineTerminator = { kind: "unreachable" };
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
});
const branch = (target: string, fallthrough: string): MachineTerminator => ({
  kind: "branch",
  opcode: "beq",
  target,
  fallthrough,
  uses: { registers: [], flags: ["z"] },
  cost: { bytes: 2, minCycles: 2, maxCycles: 3 },
});
const block = (
  label: string,
  instructions: readonly MachineInstruction[],
  terminator: MachineTerminator,
  overrides: Partial<MachineBlock> = {},
): MachineBlock => ({ label, instructions, terminator, ...overrides });

/** The caller's branch on the returned byte, with two arms a case fills in. */
function choose(taken: MachineBlock, untaken: MachineBlock, others: MachineBlock[] = []) {
  const start = block("call", [], branch(taken.label, untaken.label));
  const blocks = new Map([start, taken, untaken, ...others].map((b) => [b.label, b] as const));
  return cheapestFlagSettle(cpu, (label) => blocks.get(label), start, 0, null).opcode;
}

/** Both arms end the program after their own instructions. */
const arms = (taken: readonly MachineInstruction[], untaken: readonly MachineInstruction[]) =>
  choose(block("taken", taken, UNREACHABLE), block("untaken", untaken, UNREACHABLE));

describe("the cheapest flag restatement after a returned byte", () => {
  it("transfers to X when every path overwrites X before reading it", () => {
    expect(arms([immediate("ldx")], [immediate("lda"), immediate("ldx")])).toBe("tax");
  });

  it("transfers to X when no path reads it before the program ends", () => {
    expect(arms([immediate("lda")], [])).toBe("tax");
  });

  it("transfers to Y when one path reads X but none reads Y", () => {
    expect(arms([absolute("stx")], [immediate("ldx")])).toBe("tay");
    expect(arms([absolute("lda", "absolute-x")], [])).toBe("tay");
    expect(arms([implied("txa")], [])).toBe("tay");
  });

  it("restates with ora #0 when both index registers are read", () => {
    expect(arms([absolute("stx")], [absolute("sty")])).toBe("ora");
    expect(arms([absolute("lda", "absolute-x"), absolute("lda", "absolute-y")], [])).toBe("ora");
  });

  it("counts an indirect indexed operand as a read of Y", () => {
    const indirect = machineInstruction(cpu, "lda", "indirect-indexed-y", {
      kind: "absolute",
      value: 2,
    });
    expect(arms([absolute("stx")], [indirect])).toBe("ora");
  });

  // What follows a call, a return or a raw transfer is out of sight, so the
  // register may be read there.
  it("treats every path it cannot follow as reading both registers", () => {
    const call = machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: "fn.x" });
    expect(arms([call], [])).toBe("ora");
    expect(arms([absolute("jmp")], [])).toBe("ora");
    expect(arms([implied("rts")], [])).toBe("ora");
    expect(choose(block("taken", [], RETURN), block("untaken", [], UNREACHABLE))).toBe("ora");
    expect(
      choose(
        block("taken", [], UNREACHABLE, { indirectTargets: ["fn.x"] }),
        block("untaken", [], UNREACHABLE),
      ),
    ).toBe("ora");
  });

  it("treats an unknown or ambiguous label as reading both registers", () => {
    expect(choose(block("taken", [], jump("absent")), block("untaken", [], UNREACHABLE))).toBe(
      "ora",
    );
    const start = block("call", [], jump("twice"));
    expect(cheapestFlagSettle(cpu, () => null, start, 0, null).opcode).toBe("ora");
  });

  it("follows jumps and stops at a loop back to a block it has scanned", () => {
    const loop = block("loop", [immediate("lda")], branch("loop", "done"));
    const done = block("done", [immediate("ldx")], UNREACHABLE);
    expect(
      choose(block("taken", [], jump("loop")), block("untaken", [], UNREACHABLE), [loop, done]),
    ).toBe("tax");
    const reader = block("done", [absolute("stx")], UNREACHABLE);
    expect(
      choose(block("taken", [], jump("loop")), block("untaken", [], UNREACHABLE), [loop, reader]),
    ).toBe("tay");
  });

  it("starts at the given position, ignoring what comes before it", () => {
    const start = block("call", [absolute("stx"), immediate("ldx")], UNREACHABLE);
    expect(cheapestFlagSettle(cpu, () => undefined, start, 1, null).opcode).toBe("tax");
    expect(cheapestFlagSettle(cpu, () => undefined, start, 0, null).opcode).toBe("tay");
  });

  // Every choice must leave A as it is and touch no flag besides N and Z, which
  // is exactly what the replaced load did.
  it("keeps A and every flag but N and Z in every choice", () => {
    for (const [taken, untaken] of [
      [[], []],
      [[absolute("stx")], []],
      [[absolute("stx")], [absolute("sty")]],
    ] as const) {
      const settle = cheapestFlagSettle(
        cpu,
        (label) =>
          label === "taken"
            ? block("taken", taken, UNREACHABLE)
            : label === "untaken"
              ? block("untaken", untaken, UNREACHABLE)
              : undefined,
        block("call", [], branch("taken", "untaken")),
        0,
        null,
      );
      expect([...settle.defines.flags].sort()).toEqual(["n", "z"]);
      expect(settle.uses.registers).toContain("a");
      if (settle.opcode === "ora") expect(settle.operand).toEqual({ kind: "immediate", value: 0 });
      else expect(settle.defines.registers).not.toContain("a");
    }
  });

  it("costs one byte for a transfer and two for ora #0", () => {
    expect(
      cheapestFlagSettle(cpu, () => undefined, block("call", [], UNREACHABLE), 0, null).cost.bytes,
    ).toBe(1);
    expect(
      cheapestFlagSettle(cpu, () => undefined, block("call", [], RETURN), 0, null).cost.bytes,
    ).toBe(2);
  });
});

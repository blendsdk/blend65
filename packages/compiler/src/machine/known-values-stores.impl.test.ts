import { describe, expect, it } from "vitest";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile } from "./lowering-test-support.js";
import { reuseKnownValues } from "./known-values.js";
import { checkKnownValues } from "./known-values-check.js";
import type { KnownValueEdit, KnownValueMemory } from "./known-values.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";

const cpu = selectedProfile().cpu;
const imm = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value });
const mem = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "absolute", { kind: "absolute", value });
const block = (label: string, instructions: readonly MachineInstruction[]): MachineBlock => ({
  label,
  instructions,
  terminator: { kind: "return" },
});
const memory: KnownValueMemory = {
  bytes: new Set([0x2000, 0x2001]),
  privateBytes: new Map([["f", new Set([0x2000])]]),
};

/** Give differing result registers and flags a counted, overwriting caller. */
function program(
  instructions: readonly MachineInstruction[],
  helper?: MachineFunction,
): MachineProgram {
  const fn: MachineFunction = {
    id: "f",
    blocks: [block("f.entry", instructions)],
  };
  return {
    functions: helper === undefined ? [fn] : [fn, helper],
    data: [],
    requiredStorage: [],
    startup: {
      id: "startup",
      blocks: [
        block("startup.entry", [
          machineInstruction(cpu, "jsr", "absolute", {
            kind: "label",
            label: "f",
          }),
          imm("lda", 0),
          imm("ldx", 0),
          imm("ldy", 0),
        ]),
      ],
    },
  };
}
const volatileRead = {
  ...mem("lda", 0x2000),
  memory: [
    {
      kind: "read" as const,
      address: { kind: "absolute" as const, value: 0x2000 },
      width: 1 as const,
      volatile: true,
      order: 0,
    },
  ],
};

describe("known-value temporary stores", () => {
  it("should remove an unread compiler temporary but retain a declared byte", () => {
    const input = program([imm("lda", 7), mem("sta", 0x2000), imm("lda", 8), mem("sta", 0x2001)]);
    const result = reuseKnownValues(input, cpu, memory);
    expect(checkKnownValues(input, result.program, result.edits, memory)).toBe(true);
    expect(
      result.program.functions[0]!.blocks[0]!.instructions.filter((i) => i.opcode === "sta").map(
        (i) => i.operand,
      ),
    ).toEqual([{ kind: "absolute", value: 0x2001 }]);
  });

  it("should remove only the store overwritten before a surviving read", () => {
    const input = program([
      imm("lda", 7),
      mem("sta", 0x2000),
      imm("lda", 8),
      mem("sta", 0x2000),
      volatileRead,
      mem("sta", 0xd000),
    ]);
    const result = reuseKnownValues(input, cpu, memory);
    expect(checkKnownValues(input, result.program, result.edits, memory)).toBe(true);
    expect(
      result.edits.filter((e) => e.before[0]?.opcode === "sta" && e.after.length === 0),
    ).toHaveLength(1);
  });

  it.each(["read", "write"] as const)(
    "should retain a temporary across an unknown indirect %s",
    (kind) => {
      const indirect = machineInstruction(
        cpu,
        kind === "read" ? "lda" : "sta",
        "indirect-indexed-y",
        { kind: "absolute", value: 2 },
      );
      const input = program([imm("lda", 7), mem("sta", 0x2000), indirect]);
      const result = reuseKnownValues(input, cpu, memory);
      expect(checkKnownValues(input, result.program, result.edits, memory)).toBe(true);
      expect(result.program.functions[0]!.blocks[0]!.instructions).toContain(
        input.functions[0]!.blocks[0]!.instructions[1],
      );
    },
  );

  it("should retain a temporary when any branch reads it", () => {
    const input = program([]);
    const entry: MachineBlock = {
      ...block("f.entry", [imm("lda", 7), mem("sta", 0x2000)]),
      terminator: {
        kind: "branch",
        opcode: "beq",
        target: "read",
        fallthrough: "exit",
        uses: { registers: [], flags: ["z"] },
        cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
      },
    };
    const before = {
      ...input,
      functions: [
        {
          ...input.functions[0]!,
          blocks: [entry, block("read", [volatileRead]), block("exit", [])],
        },
      ],
    };
    const result = reuseKnownValues(before, cpu, memory);
    expect(checkKnownValues(before, result.program, result.edits, memory)).toBe(true);
    expect(result.program.functions[0]!.blocks[0]!.instructions).toHaveLength(2);
  });

  it("should not carry private-byte deadness across a call", () => {
    const helper: MachineFunction = { id: "g", blocks: [block("g.entry", [])] };
    const input = program(
      [
        imm("lda", 7),
        mem("sta", 0x2000),
        machineInstruction(cpu, "jsr", "absolute", {
          kind: "label",
          label: "g",
        }),
      ],
      helper,
    );
    const result = reuseKnownValues(input, cpu, memory);
    expect(checkKnownValues(input, result.program, result.edits, memory)).toBe(true);
    expect(result.edits).toHaveLength(0);
  });

  it("should independently reject forged deadness even if the edit record repeats it", () => {
    const input = program([imm("lda", 7), mem("sta", 0x2000), volatileRead, mem("sta", 0xd000)]);
    const fn = input.functions[0]!,
      first = fn.blocks[0]!;
    const after = {
      ...input,
      functions: [
        {
          ...fn,
          blocks: [
            {
              ...first,
              instructions: [first.instructions[0]!, ...first.instructions.slice(2)],
            },
          ],
        },
      ],
    };
    const edits: KnownValueEdit[] = [
      {
        functionId: "f",
        block: "f.entry",
        index: 1,
        before: [first.instructions[1]!],
        after: [],
      },
    ];
    expect(checkKnownValues(input, after, edits, memory)).toBe(false);
    const declared = {
      ...memory,
      privateBytes: new Map<string, ReadonlySet<number>>(),
    };
    expect(checkKnownValues(input, after, edits, declared)).toBe(false);
  });

  it("should remove a dead store inside a spare-index edit and authenticate the remaining setup", () => {
    const input = program([
      mem("lda", 0x2001),
      imm("lda", 0),
      mem("sta", 0x2000),
      mem("lda", 0x2001),
      imm("lda", 0),
      mem("sta", 0x2001),
    ]);
    const result = reuseKnownValues(input, cpu, memory);
    expect(
      result.edits.some(
        (e) =>
          e.before.length === 2 &&
          e.before[1]?.operand?.kind === "absolute" &&
          e.before[1].operand.value === 0x2000 &&
          e.after.every((i) => !i.opcode.startsWith("st")),
      ),
    ).toBe(true);
    expect(checkKnownValues(input, result.program, result.edits, memory)).toBe(true);
  });
});

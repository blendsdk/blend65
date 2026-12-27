import { describe, expect, it } from "vitest";
import { machineInstruction, byteWindowStateMask } from "./lower-control.js";
import { selectedProfile } from "./lowering-test-support.js";
import { reuseKnownValues } from "./known-values.js";
import { checkKnownValues } from "./known-values-check.js";
import { continuationsIgnoreState } from "./byte-update-continuations.js";
import type { KnownValueEdit } from "./known-values.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "./machine-types.js";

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
const memory = {
  bytes: new Set([0x2000, 0x2001, 0x2002, 0x2003]),
  privateBytes: new Map<string, ReadonlySet<number>>(),
};

/** Count a real call and overwrite register results at the program boundary. */
function program(blocks: readonly MachineBlock[]): MachineProgram {
  return {
    functions: [{ id: "f", blocks }],
    startup: {
      id: "startup",
      blocks: [
        block("startup.entry", [
          machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: "f" }),
          imm("lda", 0),
          imm("ldx", 0),
          imm("ldy", 0),
        ]),
      ],
    },
    data: [],
    requiredStorage: [],
  };
}

describe("known-value edited flow and independent entry boundaries", () => {
  it("should recompute successor facts after spare-register stores leave A changed", () => {
    const first = {
      ...block("first", [
        imm("lda", 5),
        mem("sta", 0x2000),
        imm("lda", 7),
        mem("sta", 0x2001),
        imm("lda", 5),
        mem("sta", 0x2002),
      ]),
      terminator: { kind: "fallthrough" as const, target: "second" },
    };
    const second = block("second", [imm("lda", 5), mem("cmp", 0x2003)]);
    const before = program([first, second]);
    const result = reuseKnownValues(before, cpu, memory);
    expect(result.edits.some((edit) => edit.block === "first")).toBe(true);
    expect(result.edits.filter((edit) => edit.block === "second")).toEqual([]);
    expect(checkKnownValues(before, result.program, result.edits, memory)).toBe(true);
  });

  it.each(["relative", "jmp", "jsr"])(
    "should independently refuse an inline %s transfer",
    (kind) => {
      const transfer =
        kind === "relative"
          ? machineInstruction(cpu, "bne", "relative", { kind: "label", label: "exit" })
          : mem(kind, 0xc000);
      const first = block("first", [imm("lda", 5), transfer, imm("lda", 5), mem("sta", 0xd020)]);
      const before = program([first, block("exit", [])]);
      expect(reuseKnownValues(before, cpu, memory).edits).toEqual([]);
      const after = {
        ...before,
        functions: [
          {
            ...before.functions[0]!,
            blocks: [
              {
                ...first,
                instructions: [first.instructions[0]!, transfer, first.instructions[3]!],
              },
              before.functions[0]!.blocks[1]!,
            ],
          },
        ],
      };
      const edits: KnownValueEdit[] = [
        { functionId: "f", block: "first", index: 2, before: [first.instructions[2]!], after: [] },
      ];
      expect(checkKnownValues(before, after, edits, memory)).toBe(false);
      expect(
        continuationsIgnoreState(before, [
          {
            block: first,
            index: 1,
            changed: byteWindowStateMask({ registers: ["a"], flags: [] }),
          },
        ]),
      ).toBe(false);
    },
  );

  it.each(["successor", "operand", "indirect"] as const)(
    "should independently stop a backwards proof at an outside %s entry",
    (kind) => {
      const head = {
        ...block("first", [imm("lda", 5)]),
        terminator: { kind: "fallthrough" as const, target: "entered" },
      };
      const entered = block("entered", [imm("lda", 5), mem("sta", 0xd020)]);
      const input = program([head, entered]);
      const outside: MachineBlock = {
        ...block(
          "outside",
          kind === "operand"
            ? [
                machineInstruction(cpu, "ldx", "immediate", {
                  kind: "label",
                  label: "entered",
                  addressByte: "low",
                }),
              ]
            : [],
        ),
        ...(kind === "successor"
          ? {
              terminator: {
                kind: "jump" as const,
                opcode: "jmp" as const,
                target: "entered",
                cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
              },
            }
          : kind === "indirect"
            ? { indirectTargets: ["entered"] }
            : {}),
      };
      const before = {
        ...input,
        functions: [...input.functions, { id: "outside", blocks: [outside] }],
      };
      const after = {
        ...before,
        functions: [
          {
            ...before.functions[0]!,
            blocks: [head, { ...entered, instructions: [entered.instructions[1]!] }],
          },
          before.functions[1]!,
        ],
      };
      const edits: KnownValueEdit[] = [
        {
          functionId: "f",
          block: "entered",
          index: 0,
          before: [entered.instructions[0]!],
          after: [],
        },
      ];
      expect(reuseKnownValues(before, cpu, memory).edits).toEqual([]);
      expect(checkKnownValues(before, after, edits, memory)).toBe(false);
    },
  );
});

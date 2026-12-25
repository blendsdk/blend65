import { describe, expect, it } from "vitest";
import type { SemanticType } from "../frontend/semantic-types.js";
import type { MachineInstruction } from "./machine-types.js";
import type { SemanticOperation } from "../semantic/operations.js";
import {
  BOOLEAN,
  BYTE,
  WORD,
  VOID,
  loadOperation,
  lowerFunctions,
  semanticBlock,
  semanticFunction,
  sourceParameter,
  sourceSpan,
} from "./lowering-test-support.js";

/**
 * A comparison's recorded ordering is the operands' source type. The lowered
 * operand's own sign flag must not decide: here every operand is a parameter
 * whose flag says the opposite of the recorded ordering.
 */
const SWORD: SemanticType = { kind: "scalar", name: "sword" };
const SBYTE: SemanticType = { kind: "scalar", name: "sbyte" };

type Operator = "<" | "<=" | ">" | ">=";

/** Lower `parameter OP limit` as a branch and return its entry block. */
function compare(
  type: SemanticType,
  operator: Operator,
  limit: number,
  ordering: "signed" | "unsigned",
) {
  const parameter = sourceParameter(9391, type);
  const operations: SemanticOperation[] = [
    loadOperation("value", parameter, 9392),
    {
      kind: "constant",
      result: "limit",
      value: BigInt(limit),
      type,
      integer: null,
      span: sourceSpan(9393),
    },
    {
      kind: "binary",
      result: "comparison",
      operator,
      left: "value",
      right: "limit",
      ordering,
      type: BOOLEAN,
      integer: null,
      span: sourceSpan(9394),
    },
  ];
  const fn = semanticFunction(9390, "ordering", [parameter], VOID, [
    semanticBlock("entry", operations, {
      kind: "branch",
      condition: "comparison",
      whenTrue: "yes",
      whenFalse: "no",
    }),
    semanticBlock("yes", [], { kind: "return", value: null }),
    semanticBlock("no", [], { kind: "return", value: null }),
  ]);
  const lowered = lowerFunctions([fn], []);
  if (lowered.kind !== "complete") throw new Error(lowered.reason);
  return lowered.program.functions[0]!.blocks[0]!;
}

/** Whether the block biases a high byte by $80, the signed-ordering step. */
function biased(instructions: readonly MachineInstruction[]): boolean {
  return instructions.some(
    ({ opcode, operand }) =>
      opcode === "eor" && operand?.kind === "immediate" && operand.value === 0x80,
  );
}

describe("comparison ordering from the source type", () => {
  // `<` and `>=` keep their operands; `>` and `<=` swap them first. Both
  // routes must read the record, not the flag of whichever operand ends up left.
  it.each(["<", "<=", ">", ">="] as const)(
    "compares unsigned-flagged word operands as signed for %s",
    (operator) => {
      expect(biased(compare(WORD, operator, 300, "signed").instructions)).toBe(true);
    },
  );

  it.each(["<", "<=", ">", ">="] as const)(
    "compares signed-flagged word operands as unsigned for %s",
    (operator) => {
      expect(biased(compare(SWORD, operator, 300, "unsigned").instructions)).toBe(false);
    },
  );

  it.each(["<", "<=", ">", ">="] as const)(
    "compares unsigned-flagged byte operands as signed for %s",
    (operator) => {
      expect(biased(compare(BYTE, operator, 100, "signed").instructions)).toBe(true);
    },
  );

  it("keeps the unsigned byte sign test for a recorded unsigned ordering only", () => {
    expect(compare(SBYTE, "<", 128, "unsigned").terminator).toMatchObject({ opcode: "bpl" });
    const signed = compare(BYTE, "<", 128, "signed");
    expect(signed.instructions.some(({ opcode }) => opcode === "cmp")).toBe(true);
    expect(signed.terminator).not.toMatchObject({ opcode: "bpl" });
  });

  // Without a record the comparison falls back to the operand's flag, so a
  // byte zero-extended to `sword` must carry the flag of its own type.
  it("flags a byte zero-extended to sword as signed for an unrecorded comparison", () => {
    const byte = sourceParameter(9381, BYTE);
    const word = sourceParameter(9382, SWORD);
    const fn = semanticFunction(9380, "fallback", [byte, word], VOID, [
      semanticBlock(
        "entry",
        [
          loadOperation("narrow", byte, 9383),
          {
            kind: "convert",
            result: "widened",
            operand: "narrow",
            conversion: "zero-extend",
            type: SWORD,
            integer: null,
            span: sourceSpan(9384),
          },
          loadOperation("other", word, 9385),
          {
            kind: "binary",
            result: "comparison",
            operator: "<",
            left: "widened",
            right: "other",
            type: BOOLEAN,
            integer: null,
            span: sourceSpan(9386),
          },
        ],
        { kind: "branch", condition: "comparison", whenTrue: "yes", whenFalse: "no" },
      ),
      semanticBlock("yes", [], { kind: "return", value: null }),
      semanticBlock("no", [], { kind: "return", value: null }),
    ]);
    const lowered = lowerFunctions([fn], []);
    if (lowered.kind !== "complete") throw new Error(lowered.reason);
    expect(biased(lowered.program.functions[0]!.blocks[0]!.instructions)).toBe(true);
  });

  it("keeps the unsigned word limit test for a recorded unsigned ordering only", () => {
    expect(compare(SWORD, "<", 256, "unsigned").instructions.map(({ opcode }) => opcode)).toEqual([
      "lda",
    ]);
    expect(
      compare(WORD, "<", 256, "signed").instructions.some(({ opcode }) => opcode === "sbc"),
    ).toBe(true);
  });
});

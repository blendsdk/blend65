import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { analyzeProject } from "../frontend/service.js";
import { collectSourceLoopNesting } from "../semantic/fixed-loop-facts.js";
import type { SemanticBlock, SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import { closeCanonicalStorage } from "../services/size-selection.js";
import type { LoweredValue } from "./lower-control.js";
import { functionValueUses } from "./lower-state.js";
import { selectShiftCountsInX, xMayBeHeld, type XOccupancy } from "./lower-variable-shift.js";
import type { MachineInstruction } from "./machine-types.js";
import { deriveOptimizationFacts } from "./optimization-facts.js";

/** A volatile shift count read between two other volatile copies. */
const SHIFT = `module Game;
let value: byte = peek($C000);
function main(): void {
  poke($C100, peek($C102));
  poke($C10A, value << peek($C101));
  poke($C103, peek($C104));
}`;

/** Checked source and its size-mode optimization facts. */
function checkedSource(source: string) {
  const { checked: fixture } = effectFixture(source, "size", false);
  const analyzed = analyzeProject(fixture.snapshot);
  if (analyzed.kind !== "complete") throw new Error("Missing checked source");
  const checked = {
    ...fixture,
    loopNesting: collectSourceLoopNesting(fixture.program, analyzed.program),
  };
  return { checked, facts: deriveOptimizationFacts({ checked, mode: "size" }) };
}

/** Opcode and fixed address, or the role of any other operand. */
function encode(instruction: MachineInstruction): string {
  const operand = instruction.operand;
  if (operand === null) return instruction.opcode;
  if (operand.kind === "absolute")
    return `${instruction.opcode} $${operand.value.toString(16).padStart(4, "0")}`;
  if (operand.kind === "storage") return `${instruction.opcode} home`;
  if (operand.kind === "immediate") return `${instruction.opcode} #${operand.value}`;
  return `${instruction.opcode} mem`;
}

/** Encoded instructions of `main` in the optimized or unoptimized canonical lowering. */
function mainCode(source: string, optimized: boolean): string[] {
  const { checked, facts } = checkedSource(source);
  const storage = closeCanonicalStorage(checked, optimized ? facts : undefined);
  if (storage.kind !== "complete") throw new Error(JSON.stringify(storage));
  const main = storage.value.lowered.program.functions.find(
    (fn) => fn.sourceName?.split(".").at(-1) === "main",
  );
  if (main === undefined) throw new Error("Missing main");
  return main.blocks.flatMap(({ instructions }) => instructions.map(encode));
}

/** How the count byte at `$C101` reaches X. */
function countLoad(code: readonly string[]): string[] {
  const read = code.findIndex((step) => step.endsWith("$c101"));
  return code.slice(read, code.indexOf("cpx #8"));
}

describe("volatile shift count loaded straight into X", () => {
  it("should read the count once with LDX, in source order, in an optimized build", () => {
    const code = mainCode(SHIFT, true);
    expect(code.filter((step) => /\$c10[124]$/u.test(step))).toEqual([
      "lda $c102",
      "ldx $c101",
      "lda $c104",
    ]);
    expect(countLoad(code)).toEqual(["ldx $c101", "lda mem"]);
    // The zero test reads X explicitly, so no flag from the load is relied on.
    expect(code).toContain("cpx #0");
  });

  it("should keep the unoptimized build's staged count", () => {
    expect(countLoad(mainCode(SHIFT, false))).toEqual([
      "lda $c101",
      "sta home",
      "ldx home",
      "lda mem",
    ]);
  });

  it.each([
    ["a run-time count address", "let where: word = $C101;\n", "value << peek(where)"],
    ["a word shift", "let wide: word = 7;\n", "byte(wide << peek($C101))"],
  ])("should keep the staged count for %s", (_name, declaration, expression) => {
    const source = SHIFT.replace("function main", `${declaration}function main`).replace(
      "value << peek($C101)",
      expression,
    );
    const code = mainCode(source, true);
    expect(code).not.toContain("ldx $c101");
  });
});

describe("shift count selection", () => {
  /** `main` of the shift program with its count read and the shift that consumes it. */
  function parts() {
    const { checked } = checkedSource(SHIFT);
    const main = checked.program.semantic.functions.find(
      (fn) => fn.name?.split(".").at(-1) === "main",
    )!;
    const block = main.blocks.find((candidate) =>
      candidate.operations.some((operation) => operation.kind === "binary"),
    )!;
    const shift = block.operations.find(
      (operation): operation is Extract<SemanticOperation, { kind: "binary" }> =>
        operation.kind === "binary" && operation.operator === "<<",
    )!;
    const read = block.operations.find(
      (operation): operation is Extract<SemanticOperation, { kind: "memory-read" }> =>
        operation.kind === "memory-read" && operation.result === shift.right,
    )!;
    return { main, block, shift, read };
  }

  /** Selection over `main` with one block's operations replaced. */
  function select(
    main: SemanticFunction,
    block: SemanticBlock,
    operations: readonly SemanticOperation[],
    drop: string | null = null,
    optimized = true,
  ): ReadonlyMap<string, string> {
    const blocks = main.blocks.map((candidate) =>
      candidate === block ? { ...candidate, operations } : candidate,
    );
    const singleUse = new Set(functionValueUses(blocks).singleUseValues);
    if (drop !== null) singleUse.delete(drop);
    return selectShiftCountsInX(blocks, singleUse, optimized);
  }

  it("should select the count read of the program with the value its shift moves", () => {
    const { main, block, read, shift } = parts();
    expect(select(main, block, block.operations)).toEqual(new Map([[read.result, shift.left]]));
  });

  it("should select nothing in an unoptimized build", () => {
    const { main, block } = parts();
    expect(select(main, block, block.operations, null, false).size).toBe(0);
  });

  it("should select nothing when the read has another use", () => {
    const { main, block, read } = parts();
    expect(select(main, block, block.operations, read.result).size).toBe(0);
  });

  it("should select nothing for a read from a run-time address", () => {
    const { main, block, read, shift } = parts();
    const operations = block.operations.map((operation) =>
      operation === read ? { ...read, address: shift.left } : operation,
    );
    expect(select(main, block, operations).size).toBe(0);
  });

  it("should select nothing for a two-byte read", () => {
    const { main, block, read } = parts();
    const operations = block.operations.map((operation) =>
      operation === read ? { ...read, width: 2 as const } : operation,
    );
    expect(select(main, block, operations).size).toBe(0);
  });

  it("should look past a constant but not past code between the read and the shift", () => {
    const { main, block, read, shift } = parts();
    const at = block.operations.indexOf(shift);
    const constant = block.operations.find((operation) => operation.kind === "constant")!;
    const load = block.operations.find((operation) => operation.kind === "load")!;
    const between = (operation: SemanticOperation) => [
      ...block.operations.slice(0, at),
      { ...operation, result: "between" },
      ...block.operations.slice(at),
    ];
    expect(select(main, block, between(constant))).toEqual(new Map([[read.result, shift.left]]));
    expect(select(main, block, between(load)).size).toBe(0);
  });
});

describe("X occupancy before a direct count load", () => {
  const inX: LoweredValue = { kind: "register", registers: "x", bytes: 1 };
  const inA: LoweredValue = { kind: "register", registers: "a", bytes: 1 };
  /** The occupancy with the shifted value `v` held as `shifted`, and an unrelated `w` in X. */
  const state = (shifted: LoweredValue, change: Partial<XOccupancy> = {}): XOccupancy => ({
    stackXValid: false,
    stackDepth: 0,
    values: new Map([
      ["v", shifted],
      ["w", inX],
    ]),
    ...change,
  });

  it("should find X free when the shifted value is not in X, whatever else X held", () => {
    // Every variable shift loads X itself, so an earlier value in X is lost on
    // either path; only the shifted value's own load can still need X.
    expect(xMayBeHeld(state(inA), "v")).toBe(false);
  });

  const held: [string, XOccupancy, string][] = [
    ["the shifted value in X", state(inX), "v"],
    ["the shifted value in A and X", state({ kind: "register", registers: "ax", bytes: 2 }), "v"],
    [
      "the shifted value widened from X",
      state({ kind: "zero-extended", low: inX, bytes: 2, signed: false }),
      "v",
    ],
    ["a shifted value not lowered yet", state(inA), "unknown"],
    ["a stack-pointer copy", state(inA, { stackXValid: true }), "v"],
    ["pushed stack bytes", state(inA, { stackDepth: 1 }), "v"],
  ];

  it.each(held)("should keep the ordinary path for %s", (_name, occupancy, shifted) => {
    expect(xMayBeHeld(occupancy, shifted)).toBe(true);
  });
});

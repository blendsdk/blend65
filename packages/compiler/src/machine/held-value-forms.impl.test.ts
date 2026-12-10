import { describe, expect, it } from "vitest";
import { NMOS_6510 } from "../target/nmos6510.js";
import { heldValueForms } from "./held-value-forms.js";
import { machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";

const cpu = NMOS_6510;
const imm = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value });
const home = (opcode: string, requestId: string) =>
  machineInstruction(cpu, opcode, "storage", { kind: "storage", requestId, offset: 0 });
const byte = (opcode: string, name: string) =>
  machineInstruction(cpu, opcode, "absolute", { kind: "label", label: `global.${name}` });
const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const call = (label: string) =>
  machineInstruction(cpu, "jsr", "absolute", { kind: "label", label });

const ret: MachineBlock["terminator"] = { kind: "return" };
const to = (target: string): MachineBlock["terminator"] => ({ kind: "fallthrough", target });
const branch = (opcode: string, target: string, fallthrough: string) =>
  ({
    kind: "branch",
    opcode,
    target,
    fallthrough,
    uses: { registers: [], flags: [opcode === "bcc" || opcode === "bcs" ? "c" : "z"] },
  }) as const;
const block = (
  label: string,
  instructions: readonly MachineInstruction[],
  terminator: MachineBlock["terminator"],
): MachineBlock => ({ label, instructions, terminator });
const body = (id: string, blocks: readonly MachineBlock[]): MachineFunction => ({
  id,
  executionContext: { domain: "main" },
  blocks,
});
const startup: MachineFunction = { id: "startup", blocks: [block("startup.entry", [], ret)] };

/**
 * `floor(column, feet)` shaped like the lowered source: the entry tests the
 * column against 11, and the block it branches to loads 15 to test it again.
 */
function floor(k = 15, opcode = "bcs", entry: readonly MachineInstruction[] = []) {
  return body("f", [
    block("f.entry", [home("lda", "column"), imm("cmp", 11), ...entry], {
      ...branch("bcs", "f.upper", "f.ground"),
    }),
    block("f.upper", [imm("lda", k), home("cmp", "column")], branch(opcode, "f.ledge", "f.ground")),
    block("f.ledge", [imm("lda", 17), home("cmp", "feet")], branch("bcs", "f.done", "f.ground")),
    block("f.ground", [imm("lda", 20)], to("f.done")),
    block("f.done", [], ret),
  ]);
}

/** A caller that overwrites every register and flag after the call, or reads `uses`. */
const caller = (target: string, uses: readonly MachineInstruction[] = [], id = "main") =>
  body(id, [
    block(
      `${id}.entry`,
      [call(target), ...uses, imm("lda", 0), imm("ldx", 0), imm("ldy", 0), implied("clc")],
      ret,
    ),
  ]);

const run = (...functions: MachineFunction[]) => heldValueForms({ functions, startup }, cpu);
const rewritten = (result: ReturnType<typeof run>, label: string) =>
  result.functions.flatMap(({ blocks }) => blocks).find((item) => item.label === label)!;
const shape = (instruction: MachineInstruction) => {
  const operand = instruction.operand;
  return [
    instruction.opcode,
    operand?.kind === "immediate"
      ? operand.value
      : operand?.kind === "label"
        ? operand.label
        : operand?.kind === "storage"
          ? operand.requestId
          : null,
  ];
};

describe("comparisons against the value A already holds", () => {
  it("compares the held column with the next constant and flips the branch", () => {
    const result = run(floor(), caller("f.entry"));
    const upper = rewritten(result, "f.upper");
    expect(upper.instructions.map(shape)).toEqual([["cmp", 16]]);
    expect(upper.terminator).toMatchObject({
      kind: "branch",
      opcode: "bcc",
      target: "f.ledge",
      fallthrough: "f.ground",
    });
    expect(result.sites).toEqual([
      expect.objectContaining({ owner: "f", label: "f.upper", form: "held-comparison" }),
    ]);
    expect(result.remap({ label: "f.upper", index: 0 })).toEqual({ label: "f.upper", index: 0 });
    expect(result.remap({ label: "f.upper", index: 1 })).toBeUndefined();
    expect(result.remap({ label: "f.upper", index: 2 })).toEqual({ label: "f.upper", index: 1 });
    expect(result.remap({ label: "f.ledge", index: 2 })).toEqual({ label: "f.ledge", index: 2 });
  });

  it("takes the same branch for every held byte and constant", () => {
    for (const opcode of ["bcs", "bcc"])
      for (const k of [0, 1, 15, 127, 128, 200, 254]) {
        const upper = rewritten(run(floor(k, opcode), caller("f.entry")), "f.upper");
        const [compare] = upper.instructions;
        if (upper.terminator.kind !== "branch" || compare?.operand?.kind !== "immediate")
          throw new Error(`k=${k} ${opcode} was not rewritten`);
        const next = upper.terminator.opcode;
        const constant = compare.operand.value;
        for (let m = 0; m < 256; m += 1) {
          // CMP sets carry when the register is at least the operand.
          const before = k >= m;
          const after = m >= constant;
          expect(opcode === "bcs" ? before : !before, `k=${k} m=${m} ${opcode}`).toBe(
            next === "bcs" ? after : !after,
          );
        }
      }
  });

  it("keeps the load when no next constant exists or A may hold something else", () => {
    // 255 has no next byte to compare against.
    expect(run(floor(255), caller("f.entry")).sites).toEqual([]);
    // A is replaced after the column load.
    expect(run(floor(15, "bcs", [implied("txa")]), caller("f.entry")).sites).toEqual([]);
    // Memory may change after the load.
    expect(run(floor(15, "bcs", [home("sta", "column")]), caller("f.entry")).sites).toEqual([]);
    // A different home was loaded.
    const other = floor();
    const wrongHome = body("f", [
      block("f.entry", [home("lda", "feet"), imm("cmp", 11)], branch("bcs", "f.upper", "f.ground")),
      ...other.blocks.slice(1),
    ]);
    expect(run(wrongHome, caller("f.entry")).sites).toEqual([]);
  });

  it("keeps the load when another block can also enter the comparison", () => {
    const shared = floor();
    const twoWays = body("f", [
      ...shared.blocks.slice(0, 3),
      block("f.ground", [imm("lda", 20)], branch("beq", "f.upper", "f.done")),
      shared.blocks[4]!,
    ]);
    expect(run(twoWays, caller("f.entry")).sites).toEqual([]);
  });

  it("keeps the load when a caller reads the flipped carry", () => {
    expect(run(floor(), caller("f.entry", [imm("adc", 1)])).sites).toEqual([]);
  });
});

/** Two stores of 1 with other stores between them, as a game sets two flags. */
function flags(
  between: readonly MachineInstruction[] = [],
  after: readonly MachineInstruction[] = [],
) {
  return body("g", [
    block(
      "g.entry",
      [
        imm("lda", 1),
        byte("sta", "hasToken"),
        imm("lda", 32),
        byte("sta", "cell"),
        ...between,
        imm("lda", 1),
        byte("sta", "notePlaying"),
        ...after,
      ],
      to("g.next"),
    ),
    block("g.next", [byte("lda", "frame")], ret),
  ]);
}

describe("a repeated store constant in a free index register", () => {
  it("loads the constant into X once and stores it twice", () => {
    const result = run(flags(), caller("g.entry"));
    expect(rewritten(result, "g.entry").instructions.map(shape)).toEqual([
      ["ldx", 1],
      ["stx", "global.hasToken"],
      ["lda", 32],
      ["sta", "global.cell"],
      ["stx", "global.notePlaying"],
    ]);
    expect(result.sites).toEqual([
      expect.objectContaining({ label: "g.entry", form: "shared-constant" }),
    ]);
    // The point just after the dropped load no longer exists; later points move down.
    expect(result.remap({ label: "g.entry", index: 5 })).toBeUndefined();
    expect(result.remap({ label: "g.entry", index: 6 })).toEqual({ label: "g.entry", index: 5 });
  });

  it("uses Y when the block uses X", () => {
    const result = run(flags([imm("ldx", 3), byte("stx", "row")]), caller("g.entry"));
    expect(
      rewritten(result, "g.entry")
        .instructions.map(shape)
        .filter(([opcode]) => opcode === "ldy" || opcode === "sty"),
    ).toEqual([
      ["ldy", 1],
      ["sty", "global.hasToken"],
      ["sty", "global.notePlaying"],
    ]);
  });

  it("keeps both loads when no index register is free or a later read needs A", () => {
    const busy = [imm("ldx", 3), byte("stx", "row"), imm("ldy", 4), byte("sty", "column")];
    expect(run(flags(busy), caller("g.entry")).sites).toEqual([]);
    // The final store still expects the 1 the dropped load put in A.
    expect(run(flags([], [byte("sta", "again")]), caller("g.entry")).sites).toEqual([]);
  });

  it("keeps both loads when a call between them could change the register", () => {
    // The callee replaces X, so the second store would write 9 instead of 1.
    const clobber = body("c", [block("c.entry", [imm("ldx", 9)], ret)]);
    const across = run(
      flags([call("c.entry")]),
      clobber,
      caller("g.entry"),
      caller("c.entry", [], "other"),
    );
    expect(across.sites).toEqual([]);
  });

  it("keeps both loads when a call after them could read A", () => {
    // The callee stores A, which no longer holds the dropped load's 1.
    const reads = body("r", [block("r.entry", [byte("sta", "copy")], ret)]);
    const after = run(
      flags([], [call("r.entry")]),
      reads,
      caller("g.entry"),
      caller("r.entry", [], "other"),
    );
    expect(after.sites).toEqual([]);
  });

  it("keeps both loads when the code after the block reads the register", () => {
    const reads = body("g", [flags().blocks[0]!, block("g.next", [byte("stx", "row")], ret)]);
    expect(run(reads, caller("g.entry")).sites).toEqual([]);
  });

  it("leaves a load that A still holds to the existing reload cleanup", () => {
    const noReload = body("g", [
      block(
        "g.entry",
        [imm("lda", 1), byte("sta", "hasToken"), imm("lda", 1), byte("sta", "notePlaying")],
        to("g.next"),
      ),
      block("g.next", [byte("lda", "frame")], ret),
    ]);
    expect(run(noReload, caller("g.entry")).sites).toEqual([]);
  });
});

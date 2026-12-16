import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { buildProject } from "../services/services.js";
import { knownYIndex } from "./known-y-index.js";
import { machineInstruction } from "./lower-control.js";
import { VOID, selectedProfile, semanticBlock, semanticFunction } from "./lowering-test-support.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineTerminator,
} from "./machine-types.js";

const cpu = selectedProfile().cpu;
const SOURCE = semanticFunction(10, "reader", [], VOID, [
  semanticBlock("reader.entry", [], Object.freeze({ kind: "return" as const, value: null })),
]);
const semanticFor = () => SOURCE;

/** Two byte reads through run-time addresses in a row: the second `LDY #0` repeats the first. */
const TWO_RAW_READS =
  "module Game;function main():void{poke($C200,peek(peekw($C110)));poke($C201,peek(peekw($C112)));}";

const ldy = (value: number) =>
  machineInstruction(cpu, "ldy", "immediate", { kind: "immediate", value });
const readField = machineInstruction(cpu, "lda", "indirect-indexed-y", {
  kind: "absolute",
  value: 2,
});
const store = (value: number) =>
  machineInstruction(cpu, "sta", "absolute", { kind: "absolute", value });
const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const call = machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: "helper" });

const rts: MachineTerminator = {
  kind: "return",
  opcode: "rts",
  cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
};
const next = (target: string): MachineTerminator => ({ kind: "fallthrough", target });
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
  cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
});
const block = (
  label: string,
  instructions: MachineInstruction[],
  terminator: MachineTerminator,
): MachineBlock => ({
  label,
  instructions,
  terminator,
});
const body = (id: string, blocks: MachineBlock[]): MachineFunction => ({ id, blocks });

/** Run the rule on one routine and return its blocks' opcodes. */
function rewrite(fn: MachineFunction, others: MachineFunction[] = []) {
  const result = knownYIndex(cpu, [fn, ...others], [fn], semanticFor);
  const changed = result.functions[0]!;
  return {
    result,
    opcodes: Object.fromEntries(
      changed.blocks.map((b) => [
        b.label,
        b.instructions.map((i) =>
          i.operand?.kind === "immediate" ? `${i.opcode} #${i.operand.value}` : i.opcode,
        ),
      ]),
    ),
  };
}

describe("known Y index", () => {
  it("should drop a reload of the same field on both sides of a branch", () => {
    const { opcodes, result } = rewrite(
      body("f", [
        block("entry", [ldy(1), readField, store(0xc200), ldy(1), readField], branch("yes", "no")),
        block("no", [ldy(1), readField, store(0xc205)], rts),
        block("yes", [ldy(1), readField, store(0xc206)], rts),
      ]),
    );
    expect(opcodes).toEqual({
      entry: ["ldy #1", "lda", "sta", "lda"],
      no: ["lda", "sta"],
      yes: ["lda", "sta"],
    });
    expect(result.applied.map(({ ruleId }) => ruleId)).toEqual(["cleanup.known-y-index"]);
  });

  it("should step to the neighbouring field with INY or DEY", () => {
    const { opcodes } = rewrite(
      body("f", [block("entry", [ldy(1), readField, ldy(2), readField, ldy(1), readField], rts)]),
    );
    expect(opcodes.entry).toEqual(["ldy #1", "lda", "iny", "lda", "dey", "lda"]);
  });

  it("should keep a load whose flags the next instruction still needs", () => {
    // `sta` leaves N and Z from `ldy`, which the branch then reads.
    const { opcodes } = rewrite(
      body("f", [
        block("entry", [ldy(0), readField, ldy(0), store(0xc200)], branch("a", "b")),
        block("a", [], rts),
        block("b", [], rts),
      ]),
    );
    expect(opcodes.entry).toEqual(["ldy #0", "lda", "ldy #0", "sta"]);
  });

  it("should keep the load where two paths reach a block with different Y", () => {
    const { opcodes } = rewrite(
      body("f", [
        block("entry", [store(0xc200)], branch("left", "right")),
        block("right", [ldy(1)], jump("join")),
        // Either path alone would justify a rewrite: dropping the load after Y=1,
        // or DEY after Y=2. Only the join of both keeps it.
        block("left", [ldy(2)], next("join")),
        block("join", [ldy(1), readField], rts),
      ]),
    );
    expect(opcodes.join).toEqual(["ldy #1", "lda"]);
  });

  it("should forget Y across a call and at the routine's entry", () => {
    const { opcodes } = rewrite(
      body("f", [block("entry", [ldy(1), readField, call, ldy(1), readField], rts)]),
    );
    expect(opcodes.entry).toEqual(["ldy #1", "lda", "jsr", "ldy #1", "lda"]);
  });

  it("should forget Y after an opaque write such as TAY", () => {
    const { opcodes } = rewrite(
      body("f", [block("entry", [ldy(1), readField, implied("tay"), ldy(1), readField], rts)]),
    );
    expect(opcodes.entry).toEqual(["ldy #1", "lda", "tay", "ldy #1", "lda"]);
  });

  it("should not trust a block that another routine jumps into", () => {
    const fn = body("f", [
      block("entry", [ldy(1), readField], next("shared")),
      block("shared", [ldy(1), readField], rts),
    ]);
    const other = body("g", [block("g.entry", [ldy(7)], jump("shared"))]);
    expect(rewrite(fn).opcodes.shared).toEqual(["lda"]);
    expect(rewrite(fn, [other]).opcodes.shared).toEqual(["ldy #1", "lda"]);
  });

  it("should keep every load a final-code check locates by its position", () => {
    // Each read through a run-time address records its `LDY #0` by position.
    const input = effectFixture(TWO_RAW_READS, "size", false, "original");
    const functions = input.candidate.shared.layout.program.functions;
    const main = functions.find((fn) => fn.sourceName === "Game.main")!;
    const tagged = (fn: MachineFunction) =>
      fn.blocks.flatMap((b) =>
        b.instructions.filter((i) => i.opcode === "ldy" && i.observerOrigins !== undefined),
      );
    expect(tagged(main).length).toBeGreaterThanOrEqual(2);
    const changed = knownYIndex(cpu, functions, [main], semanticFor).functions[0]!;
    expect(tagged(changed)).toEqual(tagged(main));
  });

  it("should still build two reads through run-time addresses in a row", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "known-y-raw-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src", "game.blend"), TWO_RAW_READS);
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "raw",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          outDir: "out",
          optimization: "size",
        }),
      );
      const built = await buildProject({ project });
      expect(built.kind === "success" ? "success" : JSON.stringify(built.diagnostics)).toBe(
        "success",
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 60_000);

  it.each([
    ["names the block", { kind: "label" as const, label: "shared" }],
    ["calls into the routine at an offset", { kind: "label" as const, label: "f", offset: 2 }],
  ])("should not trust a block when an operand elsewhere %s", (_, operand) => {
    const fn = body("f", [
      block("entry", [ldy(1), readField], next("shared")),
      block("shared", [ldy(1), readField], rts),
    ]);
    const other = body("g", [
      block("g.entry", [ldy(7), machineInstruction(cpu, "jsr", "absolute", operand)], rts),
    ]);
    expect(rewrite(fn).opcodes.shared).toEqual(["lda"]);
    expect(rewrite(fn, [other]).opcodes.shared).toEqual(["ldy #1", "lda"]);
  });

  it("should leave a routine with nothing to change untouched", () => {
    const fn = body("f", [block("entry", [ldy(1), readField], rts)]);
    const { result } = rewrite(fn);
    expect(result.functions[0]).toBe(fn);
    expect(result.applied).toEqual([]);
  });
});

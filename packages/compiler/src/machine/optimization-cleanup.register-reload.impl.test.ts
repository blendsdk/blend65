import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "../services/services.js";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile, sourceSpan } from "./lowering-test-support.js";
import type { MachineInstruction, MachineObserverOrigin } from "./machine-types.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { SOURCE, block } from "./optimization-cleanup-test-support.js";
import { deriveOptimizationFacts } from "./optimization-facts.js";
import { applyOptimizationRules } from "./optimization-rules.js";

/**
 * A byte stored to a private home and later loaded into X, with nothing in
 * between that touches X, is normally handed over with `TAX` right after the
 * store. When that load is a numbered member of a raw or platform sequence,
 * such as the index setup of a raw indexed read, it must stay where it is:
 * dropping it would leave the sequence's other members without its position.
 */
describe("register reload folding", () => {
  const cpu = selectedProfile().cpu;
  const span = sourceSpan(22);
  const ret = Object.freeze({ kind: "return" as const });

  /** Run the cleanup on `sta home; lda #1; ldx home; lda $C118,x` and return the result. */
  function run(record?: "raw" | "platform") {
    // A real closed candidate carries the storage selection this rule needs.
    const input = effectFixture(SOURCE, "size", true, "original");
    const checked = input.checked;
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const before = input.candidate.lowered.program;
    const home = before.requiredStorage.find(({ bytes }) => bytes === 1)!.id;
    const operand = Object.freeze({ kind: "storage" as const, requestId: home, offset: 0 });
    const operation = checked.program.semantic.functions
      .flatMap(({ blocks }) => blocks)
      .flatMap(({ operations }) => operations)
      .find((entry) => entry.kind === "memory-read");
    if (operation?.kind !== "memory-read") throw new Error("Expected the source read");
    const origin = (position: number, byte: number | null): MachineObserverOrigin =>
      Object.freeze({
        kind: record ?? "raw",
        operation,
        recipe: record === "platform" ? "platform" : "raw-indexed",
        position,
        length: 2,
        byte,
      });
    const member = (instruction: MachineInstruction, position: number, byte: number | null) =>
      record !== undefined
        ? Object.freeze({
            ...instruction,
            observerOrigins: Object.freeze([origin(position, byte)]),
          })
        : instruction;
    const [main, ...rest] = before.functions;
    const crafted = Object.freeze({
      ...before,
      functions: Object.freeze([
        Object.freeze({
          ...main!,
          blocks: Object.freeze([
            block(
              "after",
              [
                machineInstruction(cpu, "sta", "storage", operand, [], span),
                machineInstruction(
                  cpu,
                  "lda",
                  "immediate",
                  { kind: "immediate", value: 1 },
                  [],
                  span,
                ),
                member(machineInstruction(cpu, "ldx", "storage", operand, [], span), 0, null),
                member(
                  machineInstruction(
                    cpu,
                    "lda",
                    "absolute-x",
                    { kind: "absolute", value: 0xc118 },
                    [],
                    span,
                  ),
                  1,
                  0,
                ),
              ],
              ret,
            ),
          ]),
        }),
        ...rest,
      ]),
    });
    const result = applyOptimizationRules(facts, crafted);
    if (result.kind !== "complete") throw new Error(result.reason);
    const after = result.program.functions[0]!.blocks.find(({ label }) => label === "after")!;
    return { after, applied: result.applied.map(({ ruleId }) => ruleId) };
  }

  it("hands a plain reload over with TAX", () => {
    const { after, applied } = run();
    const opcodes = after.instructions.map(({ opcode }) => opcode);
    expect(applied).toContain("cleanup.fold-register-reload");
    // Later cleanup also drops the store and the unused load the hand-over left dead.
    expect(opcodes).toContain("tax");
    expect(opcodes).not.toContain("ldx");
  });

  it.each(["raw", "platform"] as const)(
    "keeps a reload that is a numbered member of a %s sequence",
    (record) => {
      const { after, applied } = run(record);
      expect(applied).not.toContain("cleanup.fold-register-reload");
      expect(after.instructions.map(({ opcode }) => opcode)).toEqual(["sta", "lda", "ldx", "lda"]);
      expect(after.instructions[2]!.observerOrigins?.map(({ position }) => position)).toEqual([0]);
    },
  );
});

/**
 * The same shape in a whole program: the index local is stored, and the read
 * that tests it then loads it back into X. A loop inside the `if` keeps the
 * store alive, so the reload is the one the rule would hand over with `TAX`.
 * Every mode must build.
 */
const COPIED_INDEX = `module Game;
let start: byte = 0;
let out: byte = 0;
function main(): void {
  let index: byte = start;
  if (peek($C000 + index) == 32) {
    for (let i: word = 0; i < 2; i += 1) { out += byte(i); }
  }
  poke($D020, out);
}`;

describe("a raw indexed read through a stored index local", () => {
  it.each(["none", "size", "speed", "balanced"] as const)("builds in %s", async (optimization) => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "copied-index-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src/game.blend"), COPIED_INDEX);
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "copied-index",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          assetPaths: [],
          outDir: "out",
          optimization: "none",
        }),
      );
      const built = await buildProject({ project, optimization });
      expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

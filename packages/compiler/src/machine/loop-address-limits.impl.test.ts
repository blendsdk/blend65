import { describe, expect, it } from "vitest";
import { semanticSource } from "../../test-support/semantic-source-fixture.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { SemanticFunction, SemanticProgram } from "../semantic/operations.js";
import { simplifySemanticProgram } from "../semantic/simplify.js";
import { closeWholeProgram } from "../semantic/whole-program.js";
import { closeCanonicalStorage } from "../services/size-selection.js";

/** Ten records of three bytes: the last one starts 27 bytes after the first. */
const RECORDS = `module Game;
struct Enemy { x: byte; hp: byte; frame: byte; }
place(at: $C100) let enemies: Enemy[10];
function main(): void {
  for (let i: byte = 0; i < 10; i += 1) {
    if (enemies[i].hp > 0) { enemies[i].frame += 1; }
  }
}`;
const LAST_RECORD = 27;

/**
 * Every instruction the code generator selects for a program.
 * @param text Source of module `Game`.
 * @param edit Changes the simplified program first, for a form that no source gives.
 */
function instructions(text: string, edit = (program: SemanticProgram) => program) {
  const { program, profile } = semanticSource(text);
  const closed = closeWholeProgram(
    edit(simplifySemanticProgram(program)),
    profile.interrupts,
    profile.storage,
    true,
  );
  if (closed.kind !== "complete") throw new Error(JSON.stringify(closed.diagnostics));
  const { checked } = effectFixture(text, "size", false);
  const storage = closeCanonicalStorage({ ...checked, program: closed.program });
  if (storage.kind !== "complete") throw new Error(JSON.stringify(storage));
  return storage.value.lowered.program.functions.flatMap(({ blocks }) =>
    blocks.flatMap((block) => block.instructions),
  );
}

/** The largest Y the code generator recorded for each access that adds Y to the array itself. */
const recordedLimits = (text: string): readonly (number | undefined)[] =>
  instructions(text).flatMap((one) =>
    one.mode === "absolute-y"
      ? (one.observerOrigins ?? []).flatMap((origin) =>
          origin.kind === "typed" ? [origin.indexValueMaximum] : [],
        )
      : [],
  );

describe("limit of an index that a loop scaled", () => {
  it("covers the last record, not the last counter value", () => {
    const limits = recordedLimits(RECORDS);
    // The test of hp, and the read and the write of frame.
    expect(limits).toHaveLength(3);
    for (const limit of limits) expect(limit ?? 0xff).toBeGreaterThanOrEqual(LAST_RECORD);
  });
});

/** The loop starts at an index whose limit the store in front of the loop has recorded. */
const START = `module Game;
place(at: $C110) let list: byte[600];
place(at: $C400) let other: byte[600];
function main(): void {
  let i: byte = 0;
  let at: word = peek($C000);
  if (at < 200) {
    other[at] = 7;
    while (i < 9) { list[at + i] = 1; i += 1; }
  }
}`;

/**
 * Let the loop use the very value that the store in front of it used, and end the block with that
 * store: everything the simplification moved in front of the loop goes.
 */
function shareStart(program: SemanticProgram): SemanticProgram {
  const edit = (fn: SemanticFunction): SemanticFunction => {
    const walked = fn.blocks.flatMap(({ operations }) =>
      operations.flatMap((one) =>
        one.kind === "store"
          ? one.place.path.flatMap((step) =>
              step.kind === "index" && step.walk?.base != null ? [step.walk] : [],
            )
          : [],
      ),
    )[0];
    if (walked === undefined) return fn;
    const before = fn.blocks.find(({ id }) => id === walked.before)!;
    const last = before.operations.findLastIndex(
      (one) => one.kind === "store" && one.place.path.length > 0,
    );
    const store = before.operations[last]!;
    const index = store.kind === "store" ? store.place.path[0] : undefined;
    if (index?.kind !== "index") throw new Error("Expected the store in front of the loop");
    const text = JSON.stringify(fn.blocks, (_key, value: unknown) =>
      typeof value === "bigint" ? { bigint: String(value) } : value,
    ).replaceAll(JSON.stringify(walked.base), JSON.stringify(index.value));
    const blocks = JSON.parse(text, (_key, value: { bigint?: string } | null) =>
      value?.bigint === undefined ? value : BigInt(value.bigint),
    ) as typeof fn.blocks;
    return {
      ...fn,
      blocks: blocks.map((block) =>
        block.id === before.id
          ? { ...block, operations: block.operations.slice(0, last + 1) }
          : block,
      ),
    };
  };
  return { ...program, functions: program.functions.map(edit) };
}

describe("limit of the operation in front of a loop", () => {
  it("should not shorten the address that is formed after it", () => {
    const stored = instructions(START, shareStart);
    /** How the high byte of a pointer comes about: the two instructions before it is stored. */
    const high = (pointer: RegExp) => {
      const end = stored.findIndex(
        ({ opcode, operand }) =>
          opcode === "sta" &&
          operand?.kind === "storage" &&
          operand.offset === 1 &&
          pointer.test(operand.requestId),
      );
      return stored.slice(end - 2, end).map(({ opcode, mode }) => `${opcode} ${mode}`);
    };
    // The store in front of the loop uses the limit: the high byte of its index counts as zero.
    expect(high(/:aggregate-address$/u)).toEqual(["lda immediate", "adc immediate"]);
    // The address for the loop does not: it adds the high byte itself.
    expect(high(/:aggregate-address:loop:/u)).toEqual(["lda storage", "adc immediate"]);
  });
});

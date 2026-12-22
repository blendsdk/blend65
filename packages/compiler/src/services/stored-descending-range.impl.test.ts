import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { storedCounterMinimum } from "../machine/typed-store-range.js";
import { storedValueWriteRanges } from "./entry-stored-write-ranges.js";
import { storedPrefixEvaluator } from "./entry-stored-prefix.js";
import { storedQueryScope } from "./entry-stored-cycles.js";
import { typedStoreEnvelopes } from "./entry-typed-store-ranges.js";
import { bodyStorageRequest } from "./entry-storage-requests.js";
import { storedFunctionEntries, storedWriters } from "./entry-stored-writers.js";
import { machineInstruction } from "../machine/lower-control.js";

/** Real source and final storage; the countdown's lower bound is not zero. */
function fixture(start = 200, bound = 100, type: "byte" | "word" = "byte") {
  const input = effectFixture(
    `module Game;
place(at: $4000) let buffer: byte[1024];
function main():void {
  asm_sei();
  for(let i:${type}=${start};i>${bound};i-=1) { buffer[i] = 9; }
}`,
    "none",
    false,
  );
  const program = input.reference.shared.layout.program;
  const fact = program.cycleLoops?.[0];
  if (!fact) throw new Error("Expected the real countdown fact");
  const fn = program.functions.find((fn) => fn.sourceFunction === fact.function.id)!;
  const request = bodyStorageRequest(program, fn, fact.counter);
  const home = program.cycleStorage!.homes.find((home) => home.requestId === request?.id)!;
  const writer = storedWriters(program, () => true)!.find((writer) =>
    writer.instruction.storeLabel?.place?.path.some((part) => part.kind === "index"),
  )!;
  expect(writer).toBeDefined();
  return { program, fact, fn, home, writer, cpu: input.checked.profile.cpu };
}

/** Evaluate the actual prefix under the conditional loop premise, not invented initial RAM. */
function prefix(program: MachineProgram, f: ReturnType<typeof fixture>, count: number) {
  const fn = program.functions.find((fn) => fn.id === f.fn.id)!;
  const block = fn.blocks.find((block) => block.label === f.writer.block.label)!;
  return storedPrefixEvaluator({
    program,
    borrows: new Map(),
    writers: storedWriters(program, () => true)!,
    footprints: new Map(),
    external: { writes: [], hasCalls: false, mayTerminate: false },
    restores: new Map(),
    binary: true,
    functions: storedFunctionEntries(program),
    charge: () => true,
    query: storedQueryScope(),
    byteValue: () => undefined,
  }).prefix(fn, block, count, [f.fact]);
}

/** Query just the late producer-refusal stage; final countdown-guard authentication stays separate. */
function range(program: MachineProgram, f: ReturnType<typeof fixture>) {
  const fn = program.functions.find((fn) => fn.id === f.fn.id)!;
  const candidates = typedStoreEnvelopes(
    program,
    fn,
    new Map(),
    () => true,
    undefined,
    undefined,
    true,
  );
  const writer = fn.blocks
    .flatMap((block) => block.instructions)
    .find((i) => i.storeLabel?.place?.path.some((part) => part.kind === "index"))!;
  return storedValueWriteRanges(program, new Map(), [], candidates, () => true).get(writer);
}

describe("stored countdown counter domains", () => {
  it("should seed the actual body interval and keep its positive stored-write floor", () => {
    const f = fixture();
    expect(f.fact.bodyDomain).toEqual({ minimum: 101, maximum: 200 });
    expect(storedCounterMinimum(f.fact)).toBe(101);
    expect(prefix(f.program, f, 0).memory.get(f.home.address)).toEqual({
      minimum: 101,
      maximum: 200,
    });
    expect(range(f.program, f)).toMatchObject({ start: 101, end: 200 });
  });

  it("should refuse an emitted index shifted outside the proved countdown body", () => {
    const f = fixture();
    expect(range(f.program, f)).toBeDefined();
    let edits = 0;
    const changed: MachineProgram = {
      ...f.program,
      functions: f.program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.flatMap((i): MachineInstruction[] => {
            if (i !== f.writer.instruction) return [i];
            expect(i.mode).toBe("absolute-y");
            edits++;
            return [machineInstruction(f.cpu, "iny", "implied", null), i];
          }),
        })),
      })),
    };
    expect(edits).toBe(1);
    expect(range(changed, f)).toBeUndefined();
  });

  it("should widen only the low-byte interval when a word domain crosses pages", () => {
    const f = fixture(767, 257, "word");
    const state = prefix(f.program, f, 0);
    expect(storedCounterMinimum(f.fact)).toBe(256);
    expect(state.memory.get(f.home.address)).toEqual({ minimum: 0, maximum: 255 });
    expect(state.memory.get(f.home.address + 1)).toEqual({ minimum: 1, maximum: 2 });
  });

  it("should not seed counter homes for an empty countdown body", () => {
    const f = fixture(100, 100);
    expect(f.fact.bodyDomain).toBeNull();
    expect(prefix(f.program, f, 0).memory.has(f.home.address)).toBe(false);
  });
});

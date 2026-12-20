import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";

const SOURCE = `module Game;
struct Cursor { x: byte; y: byte; }
place(at: $4000) let pixels: byte[64];
let cursor: Cursor = { x: 0, y: 0 };
function plot(p: const Cursor): void { pixels[word(p.y) * 16 + word(p.x)] = 9; }
function update(): void { cursor.y = peek($C101) & 3; }
function main(): void {
  asm_sei();
  cursor.x = peek($C100) & 3;
  update();
  for (let trip: byte = 0; trip < 3; trip += 1) {
    plot(cursor);
    cursor.x = (cursor.x + 1) & 3;
  }
}`;

/** Lower real source through the ordinary final-layout path, without installed output. */
function placed(source = SOURCE): MachineProgram {
  return effectFixture(source, "none", false).reference.shared.layout.program;
}

/** Find the one actual indexed destination rather than its address-setup stores. */
function destination(program: MachineProgram): MachineInstruction {
  const stores = program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter(
        (instruction) =>
          instruction.opcode === "sta" &&
          instruction.storeLabel?.place?.path.some((part) => part.kind === "index"),
      ),
    ),
  );
  if (stores.length !== 1)
    throw new Error(`Expected one dynamic destination, got ${stores.length}`);
  return stores[0]!;
}

/** Inspect the conditional envelope independently of unrelated interrupt-closure refusal. */
function range(program: MachineProgram, instruction = destination(program)) {
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((block) => [block.label, block] as const),
    ),
  );
  let work = 0;
  return guardedLoopWrites(program, blocks, (amount) => (work += amount) <= 2_000_000)?.writes.get(
    instruction,
  );
}

/** Change final instructions only; source identities and source-level masks remain unchanged. */
function change(
  program: MachineProgram,
  edit: (instruction: MachineInstruction) => readonly MachineInstruction[],
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.flatMap(edit),
      })),
    })),
  };
}

describe("bounded values from the complete stored-writer inventory", () => {
  it("should count a writer reached only through a call and a masked self-update", () => {
    const program = placed();
    expect(range(program)).toMatchObject({ start: 0x4000, length: 52 });
    expect(closedExecutionContext(program)).toMatchObject({
      codeStable: true,
      stackSafe: true,
      interruptsClosed: true,
    });
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should transfer a stored scalar through an actual call result", () => {
    const program = placed(`module Game;
place(at: $4000) let pixels: byte[64];
let lane: byte = 0;
function current(): byte { return lane; }
function update(): void { lane = peek($C101) & 3; }
function main(): void {
  asm_sei(); update();
  for (let trip: byte = 0; trip < 3; trip += 1) {
    pixels[word(current()) * 16 + word(trip)] = 9;
    lane = (lane + 1) & 3;
  }
}`);
    expect(range(program)).toBeDefined();
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
    const body = program.functions.find((fn) => fn.sourceName === "Game.current");
    const load = body?.blocks
      .flatMap((block) => block.instructions)
      .find((instruction) => instruction.opcode === "lda");
    expect(load).toBeDefined();
    const altered = change(program, (instruction) =>
      instruction !== load
        ? [instruction]
        : [
            {
              ...instruction,
              mode: "immediate",
              operand: { kind: "immediate", value: 255 },
            },
          ],
    );
    // The source still returns the bounded global. The actual return no longer does.
    expect(range(altered)).toBeUndefined();
  });

  it.each([
    ["unbounded helper", "cursor.y = peek($C101) & 3;", "cursor.y = peek($C101);"],
    ["I/O source", "cursor.y = peek($C101) & 3;", "cursor.y = peek($D012);"],
    ["outside index", "cursor.y = peek($C101) & 3;", "cursor.y = peek($C101) & 7;"],
    ["opaque writer", "update();", "update(); poke(peekw($C110), 9);"],
  ])("should deny a stored-value envelope with an %s", (_name, from, to) => {
    const program = placed(SOURCE.replace(from, to));
    expect(range(program)).toBeUndefined();
  });

  it("should include an unbounded interrupt-handler writer, not only mainline stores", () => {
    // A global read isolates writer completeness from the separate direct-borrow
    // enumeration, which deliberately refuses a program with an opaque IRQ tail.
    const direct = SOURCE.replace(
      "function plot(p: const Cursor): void { pixels[word(p.y) * 16 + word(p.x)] = 9; }",
      "function plot(): void { pixels[cursor.y] = 9; }",
    ).replace("plot(cursor);", "plot();");
    const text = direct
      .replace("module Game;", "module Game;\nimport { setIRQ, restoreIRQ } from c64.system;")
      .replace(
        "function main():",
        `interrupt function handler(): void {
  cursor.y = peek($C103);
}
function main():`,
      )
      .replace("asm_sei();", "setIRQ(&handler); asm_sei();")
      .replace(/\n\}$/u, "\n  restoreIRQ();\n}");
    const program = effectFixture(text, "size", false).reference.shared.layout.program;
    const source = program.cycleSource!;
    const handler = source.roots.find((root) => root.kind === "interrupt");
    expect(handler).toBeDefined();
    const body = source.semantic.functions.find(
      (fn) => handler?.kind === "interrupt" && fn.id === handler.function,
    );
    const store = body?.blocks
      .flatMap((block) => block.operations)
      .find((operation) => operation.kind === "store");
    expect(store).toBeDefined();
    expect(
      program.functions
        .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
        .some((instruction) => instruction.storeLabel?.access?.operation === store),
    ).toBe(true);
    expect(range(program)).toBeUndefined();
    const bounded = effectFixture(
      text.replace("cursor.y = peek($C103);", "cursor.y = peek($C103) & 3;"),
      "size",
      false,
    ).reference.shared.layout.program;
    expect(range(bounded)).toBeDefined();
    const relay = text
      .replace("pixels[cursor.y]", "pixels[cursor.x]")
      .replace("cursor.y = peek($C101) & 3;", "cursor.y = 3; cursor.x = cursor.y;");
    // An interrupt can run between this helper's store and reload. A block-local
    // last write cannot hide that handler when the value is copied elsewhere.
    expect(
      range(effectFixture(relay, "size", false).reference.shared.layout.program),
    ).toBeUndefined();
  });

  it("should reject an emitted helper mask changed after lowering", () => {
    const program = placed();
    expect(range(program)).toBeDefined();
    let replaced = false;
    const altered = change(program, (instruction) => {
      if (instruction.opcode !== "and" || instruction.operand?.kind !== "immediate")
        return [instruction];
      replaced = true;
      return [{ ...instruction, operand: { kind: "immediate", value: 255 } }];
    });
    expect(replaced).toBe(true);
    expect(range(altered)).toBeUndefined();
  });

  it("should not treat an unrecovered helper writer as no writer", () => {
    const program = placed();
    const helper = program.functions.find((fn) => fn.sourceName?.endsWith(".update"));
    if (!helper) throw new Error("Missing helper control");
    const removed = new Set(
      helper.blocks.flatMap((block) =>
        block.instructions.filter((instruction) => instruction.opcode === "sta"),
      ),
    );
    expect(removed.size).toBeGreaterThan(0);
    expect(
      range(change(program, (instruction) => (removed.has(instruction) ? [] : [instruction]))),
    ).toBeUndefined();
  });

  it("should reject a copied source destination and an exhausted proof budget", () => {
    const program = placed();
    const store = destination(program);
    const copied = change(program, (instruction) =>
      instruction !== store
        ? [instruction]
        : [
            {
              ...instruction,
              storeLabel: {
                ...store.storeLabel!,
                place: { ...store.storeLabel!.place! },
              },
            },
          ],
    );
    expect(range(copied)).toBeUndefined();
    const blocks = new Map(
      program.functions.flatMap((fn) => fn.blocks.map((block) => [block.label, block] as const)),
    );
    expect(guardedLoopWrites(program, blocks, () => false)).toBeNull();
  });

  it("should reject a changed placed destination and missing source provenance", () => {
    const program = placed();
    const store = destination(program);
    expect(range(program)).toBeDefined();
    const operand = store.operand;
    if (operand?.kind !== "absolute") throw new Error("Missing bound pointer slot");
    const altered = change(program, (instruction) =>
      instruction !== store
        ? [instruction]
        : [
            {
              ...instruction,
              operand: { ...operand, value: operand.value + 2 },
            },
          ],
    );
    expect(range(altered)).toBeUndefined();
    const { cycleSource: _source, cycleLoops: _loops, ...missing } = program;
    expect(range(missing)).toBeUndefined();
    expect(range({ ...program, cycleSource: { ...program.cycleSource! } })).toBeUndefined();
  });

  it("should not trust a source field bound after its actual load changes", () => {
    const program = placed();
    const plot = program.functions.find((fn) => fn.sourceName === "Game.plot");
    const load = plot?.blocks
      .flatMap((block) => block.instructions)
      .find(
        (instruction) => instruction.opcode === "lda" && instruction.mode === "indirect-indexed-y",
      );
    expect(load).toBeDefined();
    expect(range(program)).toBeDefined();
    const altered = change(program, (instruction) =>
      instruction !== load
        ? [instruction]
        : [
            {
              ...instruction,
              mode: "immediate",
              operand: { kind: "immediate", value: 255 },
            },
          ],
    );
    expect(range(altered)).toBeUndefined();
  });
});

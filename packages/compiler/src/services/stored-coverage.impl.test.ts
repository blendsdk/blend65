import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { storedSourceCovered } from "./entry-stored-coverage.js";
import { storedWriters } from "./entry-stored-writers.js";

/**
 * A global record assigned from a literal in another routine, then lent to the
 * indexing callee. The call between them leaves only the whole-program writer
 * inventory to supply the record's bytes, so coverage decides the proof.
 */
const LITERAL = `module Game;
struct Cursor { column: byte; row: byte; }
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
let cursor: Cursor = { column: 0, row: 0 };
function draw(at: const Cursor, value: byte): void {
  grid.cells[word(at.row) * 40 + word(at.column)] = value;
}
function setup(): void {
  cursor = { column: 3, row: 2 };
}
function main(): void {
  asm_sei();
  setup();
  draw(cursor, 1);
}`;

/** The same record value delivered by a callee through the caller's object. */
const DELIVERED = LITERAL.replace(
  "function setup(): void {",
  "function make(): Cursor { return { column: 3, row: 2 }; }\nfunction setup(): void {",
).replace("cursor = { column: 3, row: 2 };", "cursor = make();");

/** Lower real source through the final-layout path whose stores keep construction labels. */
function placed(source: string): MachineProgram {
  return effectFixture(source, "size", false).reference.shared.layout.program;
}

/** The grid store's closed envelope, if the whole joint proof closes. */
function range(program: MachineProgram) {
  const store = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find((i) => i.opcode === "sta" && i.storeLabel?.place?.path.some((p) => p.kind === "index"));
  expect(store).toBeDefined();
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((block) => [block.label, block] as const),
    ),
  );
  let work = 0;
  return guardedLoopWrites(program, blocks, (n) => (work += n) <= 2_000_000)?.writes.get(store!);
}

/** Rewrite every instruction in every body, keeping other source records. */
function change(
  program: MachineProgram,
  edit: (instruction: MachineInstruction) => MachineInstruction,
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({ ...block, instructions: block.instructions.map(edit) })),
    })),
  };
}

describe("aggregate construction coverage", () => {
  it("should cover a literal assignment byte by byte through its construction stores", () => {
    expect(range(placed(LITERAL))).toMatchObject({ start: 0x4001, length: 84 });
  });

  it("should refuse construction stores whose byte labels do not match their addresses", () => {
    const program = placed(LITERAL);
    let swapped = 0;
    const altered = change(program, (i) => {
      const label = i.storeLabel;
      if (label?.kind !== "aggregate" || label.place?.path.length !== 0) return i;
      swapped++;
      return { ...i, storeLabel: { ...label, byte: 1 - label.byte } };
    });
    expect(swapped).toBe(2);
    expect(range(altered)).toBeUndefined();
  });

  it("should refuse construction stores labelled with another construction's span", () => {
    const program = placed(LITERAL);
    let moved = 0;
    const altered = change(program, (i) => {
      const label = i.storeLabel;
      if (label?.kind !== "aggregate" || label.place?.path.length !== 0) return i;
      moved++;
      // Same object and bytes, but the stores claim to build a different literal.
      return {
        ...i,
        storeLabel: { ...label, span: { ...label.span, start: label.span.start + 1 } },
      };
    });
    expect(moved).toBe(2);
    expect(range(altered)).toBeUndefined();
  });

  it("should never treat a literal field read from input as a constant", () => {
    const input = LITERAL.replace("row: 2 };\n}", "row: peek($C100) };\n}");
    expect(input).not.toBe(LITERAL);
    expect(range(placed(input))).toBeUndefined();
  });
});

describe("result delivery coverage", () => {
  it("should cover a record a callee delivers straight into the stored place", () => {
    expect(range(placed(DELIVERED))).toMatchObject({ start: 0x4001, length: 84 });
  });

  it("should never treat a delivered field read from input as a constant", () => {
    const input = DELIVERED.replace("row: 2 }; }", "row: peek($C100) }; }");
    expect(input).not.toBe(DELIVERED);
    expect(range(placed(input))).toBeUndefined();
  });
});

describe("result delivery evidence", () => {
  /** The delivered program, its writer inventory, the result stores and the record's address. */
  function delivery() {
    const program = placed(DELIVERED);
    const writers = storedWriters(program, () => true)!;
    const results = writers
      .map(({ instruction }) => instruction)
      .filter((i) => i.storeLabel?.result !== undefined);
    expect(results.length).toBeGreaterThan(0);
    const cursor = program.cycleSource!.semantic.globals.find((g) => g.name === "cursor")!;
    const address = program.cycleData!.find(([id]) => id === bindingLabel("global", cursor.id))![1];
    /** Whether a byte is covered given one envelope for every result store. */
    const covered = (
      envelope: { start: number; length: number } | undefined,
      byte: number,
      altered = program,
    ) =>
      storedSourceCovered(
        altered,
        writers,
        new Map(),
        new Map(envelope === undefined ? [] : results.map((i) => [i, envelope] as const)),
        () => true,
        byte,
      );
    return { program, address, covered };
  }

  it("should cover both bytes when every result store's envelope reaches them", () => {
    const { address, covered } = delivery();
    expect(covered({ start: address, length: 2 }, address)).toBe(true);
    expect(covered({ start: address, length: 2 }, address + 1)).toBe(true);
  });

  it("should refuse a result store without an authenticated envelope for the byte", () => {
    const { address, covered } = delivery();
    expect(covered(undefined, address)).toBe(false);
    expect(covered({ start: address, length: 1 }, address + 1)).toBe(false);
  });

  it("should refuse an arm whose destination is a temporary instead of the place", () => {
    const { program, address, covered } = delivery();
    const storage = program.cycleStorage!;
    const temporary: MachineProgram = {
      ...program,
      cycleStorage: {
        ...storage,
        resultBackings: storage.resultBackings!.map((arm) => ({
          ...arm,
          destination: { kind: "temporary", requestId: arm.pointerRequestId },
        })),
      },
    };
    expect(covered({ start: address, length: 2 }, address, temporary)).toBe(false);
  });

  it("should refuse result stores made by a different callee", () => {
    const { program, address, covered } = delivery();
    const storage = program.cycleStorage!;
    const callee = bindingIdentityKey(storage.resultBackings![0]!.callee.function);
    const main = program.cycleSource!.semantic.functions.find(
      (f) => bindingIdentityKey(f.id) !== callee,
    )!;
    const elsewhere: MachineProgram = {
      ...program,
      cycleStorage: {
        ...storage,
        resultBackings: storage.resultBackings!.map((arm) => ({
          ...arm,
          callee: { ...arm.callee, function: main.id },
        })),
      },
    };
    expect(covered({ start: address, length: 2 }, address, elsewhere)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";

/** Two local records built from constants are lent to the same callee. */
const LOCALS = `module Game;
struct Cursor { column: byte; row: byte; }
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
function draw(at: const Cursor, value: byte): void {
  grid.cells[word(at.row) * 40 + word(at.column)] = value;
}
function main(): void {
  asm_sei();
  let first: Cursor = { column: 3, row: 2 };
  let second: Cursor = { column: 7, row: 4 };
  draw(first, 1);
  draw(second, 2);
}`;

/** Two masked global records are lent directly; their storage is adjacent. */
const GLOBALS = `module Game;
struct Cursor { column: byte; row: byte; }
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
let cursor: Cursor = { column: 0, row: 0 };
let other: Cursor = { column: 0, row: 0 };
function draw(at: const Cursor, value: byte): void {
  grid.cells[word(at.row) * 40 + word(at.column)] = value;
}
function main(): void {
  asm_sei();
  cursor.column = peek($C100) & 7;
  cursor.row = peek($C101) & 3;
  draw(cursor, 1);
  other.column = peek($C102) & 7;
  other.row = peek($C103) & 3;
  draw(other, 3);
}`;

/** `a`'s only writer follows a read of `b`, and `b` is derived from `a`. */
const CHAIN = `module Game;
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
let a: byte = 0;
let b: byte = 0;
let sink: byte = 0;
function settle(): void { sink = b; a = 0; }
function derive(): void { b = a + 1; }
function draw(): void { grid.cells[word(a) + word(b) * 40] = 9; }
function main(): void { asm_sei(); settle(); derive(); draw(); }`;

/** Lower real source through the ordinary final-layout path. */
function placed(source: string): MachineProgram {
  return effectFixture(source, "none", false).reference.shared.layout.program;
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

/** Rewrite instructions of one body, keeping every source record. */
function change(
  program: MachineProgram,
  name: string,
  edit: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[],
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) =>
      fn.sourceName !== `Game.${name}`
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: edit(block.instructions),
            })),
          },
    ),
  };
}

/** Whether an instruction loads one exact immediate constant. */
function loads(instruction: MachineInstruction, value: number): boolean {
  return (
    instruction.opcode === "lda" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value
  );
}

describe("lent object values at callee entry", () => {
  it("should use the constants each caller stored before lending its local records", () => {
    // Rows 2 and 4 with columns 3 and 7 reach at most cell 167; no floor is claimed.
    expect(range(placed(LOCALS))).toMatchObject({ start: 0x4001, length: 168 });
  });

  it("should use the changed constant when an emitted row store changes", () => {
    const program = placed(LOCALS);
    let changed = 0;
    const altered = change(program, "main", (instructions) =>
      instructions.map((i) => {
        if (!loads(i, 4)) return i;
        changed++;
        return { ...i, operand: { kind: "immediate", value: 9 } };
      }),
    );
    expect(changed).toBe(1);
    // Row 9 reaches cell 367, past the 200-cell array.
    expect(range(altered)).toBeUndefined();
  });

  it("should forget lent values after an unknown write in the callee", () => {
    const program = placed(LOCALS);
    const altered = change(program, "draw", (instructions) => {
      const read = instructions.findIndex((i) => i.mode === "indirect-indexed-y");
      if (read < 0) return instructions;
      const pointer = instructions[read]!;
      // A store through a pointer the proof never set may have replaced any byte.
      return [
        ...instructions.slice(0, read),
        { ...pointer, opcode: "sta", operand: { kind: "absolute", value: 0xfb }, memory: [] },
        ...instructions.slice(read),
      ];
    });
    expect(range(altered)).toBeUndefined();
  });

  it("should forget a lent global's entry value after an unpinned write in the callee", () => {
    // The callee reads the lent global directly. At entry the row is masked, but
    // a later writer leaves it unbounded, so only the entry value can bound it.
    const direct = GLOBALS.replace(
      "grid.cells[word(at.row) * 40 + word(at.column)] = value;",
      "grid.cells[word(cursor.row) * 40 + 5] = value;",
    ).replace("  draw(other, 3);", "  cursor.row = peek($C105);");
    const program = placed(direct);
    expect(range(program)).toBeDefined();
    const altered = change(program, "draw", (instructions) => {
      const template = instructions.find((i) => i.opcode === "sta" && i.mode === "absolute");
      if (!template) return instructions;
      // An indexed grid store with an unknown Y has a bounded footprint but no
      // single emitted destination, so the walk cannot keep its entry facts.
      const unpinned: MachineInstruction = {
        ...template,
        mode: "absolute-y",
        operand: { kind: "absolute", value: 0x4000 },
        memory: [],
      };
      return [unpinned, ...instructions];
    });
    expect(range(altered)).toBeUndefined();
  });

  it("should not use caller entry values when the callee branches back to its entry", () => {
    // The callee reads the lent global directly and later increments it, so a
    // second pass through the entry block sees a value no caller stored.
    const direct = GLOBALS.replace(
      "grid.cells[word(at.row) * 40 + word(at.column)] = value;",
      "grid.cells[word(cursor.row) * 40 + 5] = value;",
    ).replace("  draw(other, 3);", "");
    const program = placed(direct);
    const draw = program.functions.find((fn) => fn.sourceName === "Game.draw")!;
    expect(draw.blocks).toHaveLength(1);
    const entry = draw.blocks[0]!;
    const read = entry.instructions.find((i) => i.opcode === "lda" && i.mode === "absolute")!;
    const bump: MachineInstruction = { ...read, opcode: "inc", memory: [] };
    const once = change(program, "draw", (instructions) => [...instructions, bump]);
    // Run once, the increment follows the read and the entry values still decide.
    expect(range(once)).toBeDefined();
    const looping: MachineProgram = {
      ...once,
      functions: once.functions.map((fn) =>
        fn.sourceName !== "Game.draw"
          ? fn
          : {
              ...fn,
              blocks: fn.blocks.map((block) => ({
                ...block,
                terminator: {
                  kind: "jump",
                  opcode: "jmp",
                  target: entry.label,
                  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                },
              })),
            },
      ),
    };
    expect(range(looping)).toBeUndefined();
  });

  it("should forget a lent byte that a call inside the callee overwrites", () => {
    // The caller masks the row before lending, but the callee's own helper call
    // replaces it before the read, so the caller's value no longer holds there.
    const inner = GLOBALS.replace(
      "function draw(at: const Cursor, value: byte): void {\n  grid.cells[word(at.row) * 40 + word(at.column)] = value;",
      "function scramble(): void { cursor.row = peek($C105); }\nfunction draw(at: const Cursor, value: byte): void {\n  scramble();\n  grid.cells[word(cursor.row) * 40 + word(at.column)] = value;",
    ).replace("  draw(other, 3);", "");
    expect(inner).not.toBe(GLOBALS);
    expect(range(placed(inner))).toBeUndefined();
    // Without the helper's write the caller's masked value bounds the index.
    expect(range(placed(inner.replace("cursor.row = peek($C105);", "")))).toBeDefined();
  });

  it("should forget a lent field that a reached callee overwrites", () => {
    const scrambled = GLOBALS.replace(
      "function main(): void {",
      "function scramble(): void { other.row = peek($C104); }\nfunction main(): void {",
    ).replace("  draw(other, 3);", "  scramble();\n  draw(other, 3);");
    expect(range(placed(scrambled))).toBeUndefined();
  });

  it("should forget a lent value that a reached callee may overwrite", () => {
    const clobber = LOCALS.replace(
      "function main(): void {",
      "function scribble(): void { poke(peekw($C110), 9); }\nfunction main(): void {",
    ).replace("  draw(second, 2);", "  scribble();\n  draw(second, 2);");
    expect(range(placed(clobber))).toBeUndefined();
  });

  it("should evaluate each lent global separately instead of joining their pointers", () => {
    expect(range(placed(GLOBALS))).toMatchObject({ start: 0x4001, length: 128 });
    const unbounded = GLOBALS.replace("other.row = peek($C103) & 3;", "other.row = peek($C103);");
    expect(range(placed(unbounded))).toBeUndefined();
  });
});

describe("provisional unknowns in recursive stored-value queries", () => {
  it("should retry a value whose cycle cut belonged to another query", () => {
    // a is always 0, so b is 0 or 1 and the index is at most 40.
    expect(range(placed(CHAIN))).toMatchObject({ start: 0x4001, length: 41 });
  });

  it("should keep a self-dependent value unknown", () => {
    expect(range(placed(CHAIN.replace("b = a + 1;", "b = b + 1;")))).toBeUndefined();
  });
});

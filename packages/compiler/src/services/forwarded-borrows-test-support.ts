/**
 * Shared source and inspection helpers for the forwarded-borrow tests. Kept free of
 * vitest and fixture imports so it compiles with the package.
 */
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { loopBorrows } from "./entry-loop-borrows.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";

/** A relay passes its borrowed record on unchanged; every field write is masked. */
export const RELAY_SOURCE = `module Game;
struct Cursor { column: byte; row: byte; }
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
let cursor: Cursor = { column: 0, row: 0 };
let other: Cursor = { column: 0, row: 0 };
function draw(at: const Cursor, value: byte): void {
  grid.cells[word(at.row) * 40 + word(at.column)] = value;
}
function relay(at: const Cursor, value: byte): void {
  draw(at, value);
}
function main(): void {
  asm_sei();
  cursor.column = peek($C100) & 7;
  cursor.row = peek($C101) & 3;
  relay(cursor, 1);
  other.column = peek($C102) & 7;
  other.row = peek($C103) & 3;
  relay(other, 3);
}`;

/** The emitted body of one source function. */
export function body(program: MachineProgram, name: string): MachineFunction {
  const found = program.functions.find((fn) => fn.sourceName === `Game.${name}`);
  if (!found) throw new Error(`Missing body ${name}`);
  return found;
}

/** Incoming borrows proved for one body. */
export function borrows(program: MachineProgram, name: string) {
  return loopBorrows(program, body(program, name), program.cycleSource!, () => true);
}

/** The grid store's closed envelope, if the whole joint proof closes. */
export function range(program: MachineProgram) {
  const store = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find((i) => i.opcode === "sta" && i.storeLabel?.place?.path.some((p) => p.kind === "index"));
  if (!store) throw new Error("Expected the indexed grid store");
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((block) => [block.label, block] as const),
    ),
  );
  let work = 0;
  return guardedLoopWrites(program, blocks, (n) => (work += n) <= 2_000_000)?.writes.get(store);
}

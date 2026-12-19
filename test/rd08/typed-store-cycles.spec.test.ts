import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const PATH = "program.entry-to-return";
const MODES = ["none", "size", "balanced", "speed"] as const;

/**
 * A routine fills a field array of a struct it receives by borrow, and a
 * function returns a fixed record that the caller keeps in a local before
 * copying it into placed storage between two guard fields. Every index is the
 * loop counter below the field's own extent, so each store provably stays
 * inside its object.
 * Keep this source identical to the serial runtime witness.
 */
const RECORD_SOURCE = `module Game;
struct Board { before: byte; cells: byte[600]; after: byte; }
struct Record { x: byte; y: byte; z: byte; }
struct Kept { before: byte; record: Record; after: byte; }
place(at: $4000) let board: Board;
place(at: $4300) let kept: Kept;
function fill(target: Board, value: byte): void {
  for (let i: word = 0; i < 600; i += 1) {
    target.cells[i] = value;
  }
}
function make(seed: byte): Record {
  return { x: seed, y: seed + 1, z: seed + 2 };
}
function main(): void {
  asm_sei();
  board.before = $A5;
  board.after = $5A;
  kept.before = $A5;
  kept.after = $5A;
  fill(board, 7);
  let record: Record = make(20);
  kept.record = record;
}
`;

/**
 * Bitmap-shaped writes at `base + band * 320 + line` through a borrowed
 * 8,000-byte buffer: four 8-byte columns (base 288 to 312), 25 bands of 320
 * bytes and eight lines each. The largest offset is 39 * 8 + 24 * 320 + 7 =
 * 7,999, the buffer's last byte, so the counted loops alone prove every store
 * inside the buffer.
 * Keep this source identical to the serial runtime witness.
 */
const BITMAP_SOURCE = `module Game;
struct Bitmap { before: byte; cells: byte[8000]; after: byte; }
place(at: $4000) let bitmap: Bitmap;
function plot(cells: byte[8000], value: byte): void {
  for (let column: word = 36; column < 40; column += 1) {
    let base: word = column * 8;
    for (let band: word = 0; band < 25; band += 1) {
      for (let line: word = 0; line < 8; line += 1) {
        cells[base + band * 320 + line] = value;
      }
    }
  }
}
function main(): void {
  asm_sei();
  bitmap.before = $A5;
  bitmap.after = $5A;
  plot(bitmap.cells, 7);
}
`;

/**
 * The same band walk with `base` read from memory the program never writes.
 * Any word may arrive there, so no range proof exists for the index even
 * though every trip count is still known.
 * Keep this source identical to the serial runtime witness.
 */
const SHIFTED_SOURCE = `module Game;
struct Bitmap { before: byte; cells: byte[8000]; after: byte; }
place(at: $4000) let bitmap: Bitmap;
function plot(cells: byte[8000], value: byte, base: word): void {
  for (let band: word = 0; band < 25; band += 1) {
    for (let line: word = 0; line < 8; line += 1) {
      cells[base + band * 320 + line] = value;
    }
  }
}
function main(): void {
  asm_sei();
  bitmap.before = $A5;
  bitmap.after = $5A;
  let base: word = peekw($C100);
  plot(bitmap.cells, 7, base);
}
`;

/**
 * Every element of a word array is written once by a word counter. The
 * counter never reaches 256, so each two-byte store stays inside the array.
 * Keep this source identical to the serial runtime witness.
 */
const TABLE_SOURCE = `module Game;
struct Table { before: byte; values: word[256]; after: byte; }
place(at: $4000) let table: Table;
function main(): void {
  asm_sei();
  table.before = $A5;
  table.after = $5A;
  for (let i: word = 0; i < 256; i += 1) {
    table.values[i] = $1234 + i;
  }
}
`;

const PROVED = [
  ["borrowed struct field fill with a returned record", RECORD_SOURCE],
  ["borrowed bitmap band walk", BITMAP_SOURCE],
  ["word array store", TABLE_SOURCE],
] as const;

type Mode = (typeof MODES)[number];

/** Reconcile the final semantic path with the selected program's cost vector. */
async function entryCycles(source: string, optimization: Mode) {
  return withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    // Unchecked indexing is the default; the claim must not rest on a check.
    const inputs = profileRecord(artifacts.build.semanticInputs);
    expect(profileRecord(inputs.options).boundsCheck).toBe(false);
    expect(profileRecord(artifacts.costs.totals).programBytes).toBe(artifacts.prg.length - 2);
    const entries = profileRecords(artifacts.costs.entries).filter(
      (entry) => entry.kind === "cycles" && entry.pathId === PATH,
    );
    expect(entries).toHaveLength(1);
    const cycles = profileRecord(entries[0]!.cycles);
    expect(profileRecord(artifacts.costs.totals).pathCycles).toEqual([{ pathId: PATH, cycles }]);
    return cycles;
  });
}

/** Known endpoints must be positive integral processor-clock counts. */
function clocks(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    throw new TypeError("Expected a positive integral clock count");
  return value;
}

/** Require an ordered pair of positive endpoints from an exact or range claim. */
function expectOrderedBound(cycles: Record<string, unknown>): void {
  expect(cycles.kind).toMatch(/^(exact|range)$/u);
  const minimum = clocks(cycles.kind === "exact" ? cycles.value : cycles.minimum);
  const maximum = clocks(cycles.kind === "exact" ? cycles.value : cycles.maximum);
  expect(maximum).toBeGreaterThanOrEqual(minimum);
}

describe.each(PROVED)("%s", (_name, source) => {
  it.each(MODES)(
    "should publish known entry-to-return cycles in %s",
    async (mode) => {
      const cycles = await entryCycles(source, mode);
      expect(cycles.kind, `${mode}: every store is proved inside its object`).toMatch(
        /^(exact|range)$/u,
      );
      expectOrderedBound(cycles);
    },
    60_000,
  );
});

describe("bitmap walk with an unprovable offset", () => {
  it.each(MODES)(
    "should publish no cycle claim beyond an honest bound in %s",
    async (mode) => {
      const cycles = await entryCycles(SHIFTED_SOURCE, mode);
      // Unknown is permitted, not required. Any published bound must also
      // contain actual execution; the serial runtime witness checks that.
      if (cycles.kind === "unknown") return;
      expectOrderedBound(cycles);
    },
    60_000,
  );
});

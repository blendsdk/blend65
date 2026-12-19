import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { libraryStartup, withLibraryVice } from "../rd05/source-library-fixture.js";
import {
  calibrateClock,
  CALIBRATION_CLOCKS,
  clock,
  prepareClock,
  settleVideo,
} from "./calibrated-clock.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const PATH = "program.entry-to-return";
const MODES = ["none", "size", "balanced", "speed"] as const;
/** Every placed object in these programs starts here. */
const PLACED_BASE = 0x4000;
/** The placed record holder in the returned-record program. */
const KEPT_BASE = 0x4300;
/** Memory the unprovable-offset program reads as `base` but never writes. */
const BASE_INPUT = 0xc100;
/** In-range base supplied to the unprovable-offset program. */
const INPUT_BASE = 16;
/** Pre-run filler; it differs from every byte any program stores. */
const SENTINEL = 0x11;
const GUARD_BEFORE = 0xa5;
const GUARD_AFTER = 0x5a;

/**
 * A routine fills a field array of a struct it receives by borrow, and a
 * function returns a fixed record that the caller keeps in a local before
 * copying it into placed storage between two guard fields. Every index is the
 * loop counter below the field's own extent, so each store provably stays
 * inside its object.
 * Keep this source identical to the host witness.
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
 * Keep this source identical to the host witness.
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
 * Keep this source identical to the host witness.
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
 * Keep this source identical to the host witness.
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

/** Guarded object contents with every interior byte still holding the filler. */
function guardedFiller(interior: number): Uint8Array {
  const bytes = new Uint8Array(interior + 2).fill(SENTINEL);
  bytes[0] = GUARD_BEFORE;
  bytes[interior + 1] = GUARD_AFTER;
  return bytes;
}

/** Bands of 320 bytes, eight lines each, at every listed base inside the buffer. */
function bitmapExpectation(bases: readonly number[]): Uint8Array {
  const bytes = guardedFiller(8000);
  for (const base of bases)
    for (let band = 0; band < 25; band += 1)
      for (let line = 0; line < 8; line += 1) bytes[1 + base + band * 320 + line] = 7;
  return bytes;
}

/** Columns 36 to 39 of the counted walk, eight bytes apart. */
const COLUMN_BASES = [36, 37, 38, 39].map((column) => column * 8);

/** Word elements are stored low byte first, wrapping in sixteen bits. */
function tableExpectation(): Uint8Array {
  const bytes = guardedFiller(512);
  for (let index = 0; index < 256; index += 1) {
    const value = (0x1234 + index) & 0xffff;
    bytes[1 + index * 2] = value & 0xff;
    bytes[2 + index * 2] = value >> 8;
  }
  return bytes;
}

/** One witness program and the placed bytes its source semantics determine. */
interface Program {
  readonly source: string;
  /** Whether every store is provably inside its object. */
  readonly proved: boolean;
  /** Placed regions read back after return, with their expected contents. */
  readonly regions: readonly { readonly start: number; readonly expected: Uint8Array }[];
  /** Input bytes written before timing begins. */
  readonly inputs: readonly { readonly start: number; readonly bytes: Uint8Array }[];
}

const recordBoard = guardedFiller(600).fill(7, 1, 601);
const PROGRAMS = {
  record: {
    source: RECORD_SOURCE,
    proved: true,
    regions: [
      { start: PLACED_BASE, expected: recordBoard },
      {
        start: KEPT_BASE,
        expected: Uint8Array.of(GUARD_BEFORE, 20, 21, 22, GUARD_AFTER),
      },
    ],
    inputs: [],
  },
  bitmap: {
    source: BITMAP_SOURCE,
    proved: true,
    regions: [{ start: PLACED_BASE, expected: bitmapExpectation(COLUMN_BASES) }],
    inputs: [],
  },
  table: {
    source: TABLE_SOURCE,
    proved: true,
    regions: [{ start: PLACED_BASE, expected: tableExpectation() }],
    inputs: [],
  },
  shifted: {
    source: SHIFTED_SOURCE,
    proved: false,
    regions: [{ start: PLACED_BASE, expected: bitmapExpectation([INPUT_BASE]) }],
    inputs: [{ start: BASE_INPUT, bytes: Uint8Array.of(INPUT_BASE & 0xff, INPUT_BASE >> 8) }],
  },
} as const satisfies Record<string, Program>;

type ProgramName = keyof typeof PROGRAMS;
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
type Mode = (typeof MODES)[number];

/** One complete entry-to-return measurement and the placed bytes after return. */
interface Observation {
  readonly artifacts: Artifacts;
  readonly measured: number;
  readonly entryStack: number;
  readonly returnedStack: number;
  readonly regions: readonly Uint8Array[];
}
const observations = new Map<string, Observation>();
let calibrationMeasured: number | undefined;

// All emulator launches are serial; each assertion reuses a complete observation.
beforeAll(async () => {
  for (const mode of MODES) {
    for (const [name, program] of Object.entries(PROGRAMS) as [ProgramName, Program][]) {
      await withProfileProject(program.source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await prepareClock(monitor);
          const entryAddress = libraryStartup(artifacts, "startup.entry");
          await settleVideo(monitor, stopAt, entryAddress);
          if (mode === "none" && name === "record")
            calibrationMeasured = await calibrateClock(monitor, stopAt, entryAddress);
          const entry = await monitor.readCpuRegisters();
          const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
          const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
          const low = await monitor.readMemory(lowAddress, lowAddress);
          const high = await monitor.readMemory(highAddress, highAddress);
          const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
          // Filler shows every unwritten byte; the guards are source writes.
          for (const region of program.regions)
            await monitor.writeMemory(
              region.start,
              new Uint8Array(region.expected.length).fill(SENTINEL),
            );
          for (const input of program.inputs) await monitor.writeMemory(input.start, input.bytes);
          const before = await clock(monitor);
          await stopAt(returnedTo);
          const measured = (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
          const regions: Uint8Array[] = [];
          for (const region of program.regions)
            regions.push(
              await monitor.readMemory(region.start, region.start + region.expected.length - 1),
            );
          observations.set(`${name}:${mode}`, {
            artifacts,
            measured,
            entryStack: entry.sp,
            returnedStack: (await monitor.readCpuRegisters()).sp,
            regions,
          });
        });
      });
    }
  }
}, 600_000);

/** Refuse to use missing measurements or an uncalibrated timer. */
function observation(name: ProgramName, mode: Mode): Observation {
  expect(calibrationMeasured, "independent clock calibration must pass").toBe(CALIBRATION_CLOCKS);
  const result = observations.get(`${name}:${mode}`);
  if (result === undefined) throw new Error(`Missing ${name}/${mode} observation`);
  expect(result.measured).toBeGreaterThan(0);
  return result;
}

/** Reconcile the final entry-to-return record with the selected cost vector. */
function cycles(result: Observation): Record<string, unknown> {
  const entries = profileRecords(result.artifacts.costs.entries).filter(
    (entry) => entry.kind === "cycles" && entry.pathId === PATH,
  );
  expect(entries).toHaveLength(1);
  const value = profileRecord(entries[0]!.cycles);
  expect(profileRecord(result.artifacts.costs.totals).pathCycles).toEqual([
    { pathId: PATH, cycles: value },
  ]);
  return value;
}

const PROVED_NAMES = (Object.keys(PROGRAMS) as ProgramName[]).filter(
  (name) => PROGRAMS[name].proved,
);
const ALL_NAMES = Object.keys(PROGRAMS) as ProgramName[];

it("should calibrate the uninterrupted clock across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CLOCKS);
});

it.each(MODES.flatMap((mode) => PROVED_NAMES.map((name) => [name, mode] as const)))(
  "should match both %s bound endpoints to calibrated VICE in %s",
  (name, mode) => {
    const result = observation(name, mode);
    const value = cycles(result);
    expect(value.kind, `${name}/${mode}: calibrated entry-to-return=${result.measured}`).toMatch(
      /^(exact|range)$/u,
    );
    const minimum = value.kind === "exact" ? value.value : value.minimum;
    const maximum = value.kind === "exact" ? value.value : value.maximum;
    expect(minimum).toBe(result.measured);
    expect(maximum).toBe(result.measured);
  },
);

it.each(MODES.flatMap((mode) => ALL_NAMES.map((name) => [name, mode] as const)))(
  "should write every %s object and keep its guards in %s",
  (name, mode) => {
    const result = observation(name, mode);
    PROGRAMS[name].regions.forEach((region, index) => {
      expect(
        result.regions[index],
        `${name}/${mode}: region at $${region.start.toString(16)}`,
      ).toEqual(region.expected);
    });
    expect(result.returnedStack).toBe((result.entryStack + 2) & 0xff);
  },
);

it.each(MODES)(
  "should contain unprovable-offset execution whenever its cycles are known in %s",
  (mode) => {
    const result = observation("shifted", mode);
    const value = cycles(result);
    // The offset has no proved range, so no claim is required. A published
    // bound must still cover the run measured with an in-range offset.
    if (value.kind === "unknown") return;
    expect(value.kind).toMatch(/^(exact|range)$/u);
    const minimum = value.kind === "exact" ? value.value : value.minimum;
    const maximum = value.kind === "exact" ? value.value : value.maximum;
    expect(Number.isSafeInteger(minimum)).toBe(true);
    expect(Number.isSafeInteger(maximum)).toBe(true);
    expect(minimum).toBeGreaterThan(0);
    expect(minimum).toBeLessThanOrEqual(result.measured);
    expect(maximum).toBeGreaterThanOrEqual(result.measured);
  },
);

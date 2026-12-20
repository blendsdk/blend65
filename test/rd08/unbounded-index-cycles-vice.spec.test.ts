import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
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
/** The placed guarded grid: one guard, 200 cells, one guard. */
const GRID_BASE = 0x4000;
const GRID_BYTES = 202;
/** The placed byte that records what the program reads back after the store. */
const WITNESS = 0x4100;
/** Memory the program reads as its row (a word) and column (a byte) but never writes. */
const SELECTION_INPUT = 0xc100;
/** Memory the raw variant reads as its store address but never writes. */
const ADDRESS_INPUT = 0xc110;
/** Pre-run filler; it differs from every byte the program stores. */
const SENTINEL = 0x11;
const GUARD_BEFORE = 0xa5;
const GUARD_AFTER = 0x5a;
const ROW_STRIDE = 40;
const EARLY_CELL = 40;
const EARLY_VALUE = 5;
const STORED_VALUE = 9;

/** How the program chooses the byte it stores 9 into. */
type Variant = "index" | "raw" | "masked";

/** The single source line that performs the store under test. */
const STORE_LINE: Record<Variant, string> = {
  index: "grid.cells[index] = 9;",
  raw: "poke(peekw($C110), 9);",
  masked: "grid.cells[index] = 9;",
};

/**
 * A row and a column arrive in memory the program never writes, like game
 * state or an input device, and select one element of a 200-byte array.
 * Without the masks, `row * 40 + column` wraps through every sixteen-bit
 * value, so the unchecked store may address any byte of memory; the compiler
 * must neither drop it nor treat it as in bounds. With the masks, the same
 * arithmetic stays at or below 127 and is provably inside the array. The raw variant instead writes through an address read from memory
 * the program never writes. The earlier fixed store and the later read pin
 * the store's order.
 * Keep this source identical to the host witness.
 */
function source(variant: Variant): string {
  const selection =
    variant === "raw"
      ? ""
      : `  let row: word = peekw($C100)${variant === "masked" ? " & 3" : ""};
  let column: byte = peek($C102)${variant === "masked" ? " & 7" : ""};
  let index: word = row * 40 + word(column);
`;
  return `module Game;
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
place(at: $4100) let witness: byte;
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  grid.cells[40] = 5;
${selection}  ${STORE_LINE[variant]}
  witness = grid.cells[40];
}
`;
}

/**
 * Runs and their injected inputs:
 * - `inside`: row 1, column 0 selects cell 40, the cell written just before,
 *   so the later read sees the new value only if the store keeps its place.
 * - `outside`: row 5, column 0 selects ordinal 200, one past the last cell.
 *   The unchecked-index rule forms base + 200, which is the grid's trailing
 *   guard, a declared object byte; the store must land exactly there. It is
 *   not timed: no cycle claim is required to cover a store outside the array.
 * - `raw`: the raw write's address input names cell 40 directly.
 * - `control`: row 7 masks to 3 and column 9 masks to 1, selecting cell 121.
 */
const RUNS = {
  inside: { variant: "index", row: 1, column: 0, timed: true },
  outside: { variant: "index", row: 5, column: 0, timed: false },
  raw: { variant: "raw", address: GRID_BASE + 1 + EARLY_CELL, timed: true },
  control: { variant: "masked", row: 7, column: 9, timed: true },
} as const;
type RunName = keyof typeof RUNS;

/** Bytes injected into memory the program reads but never writes. */
function runInputs(run: RunName): { start: number; bytes: Uint8Array } {
  const chosen = RUNS[run];
  return "address" in chosen
    ? {
        start: ADDRESS_INPUT,
        bytes: Uint8Array.of(chosen.address & 0xff, chosen.address >> 8),
      }
    : {
        start: SELECTION_INPUT,
        bytes: Uint8Array.of(chosen.row & 0xff, chosen.row >> 8, chosen.column),
      };
}

/** Effective address the source semantics give the store under test. */
function targetOf(run: RunName): number {
  const chosen = RUNS[run];
  if ("address" in chosen) return chosen.address;
  const masked = chosen.variant === "masked";
  const row = masked ? chosen.row & 3 : chosen.row;
  const column = masked ? chosen.column & 7 : chosen.column;
  // The first cell plus the ordinal, wrapping in sixteen bits with no clamp.
  return (GRID_BASE + 1 + ((row * ROW_STRIDE + column) & 0xffff)) & 0xffff;
}

/** Grid bytes and the read-back value the source assignments determine. */
function expectation(run: RunName): { grid: Uint8Array; witness: number } {
  const grid = new Uint8Array(GRID_BYTES).fill(SENTINEL);
  grid[0] = GUARD_BEFORE;
  grid[GRID_BYTES - 1] = GUARD_AFTER;
  grid[1 + EARLY_CELL] = EARLY_VALUE;
  grid[targetOf(run) - GRID_BASE] = STORED_VALUE;
  return { grid, witness: grid[1 + EARLY_CELL]! };
}

/** Label for every grid byte that no source assignment names. */
const ELSEWHERE = "elsewhere";

/**
 * Named bytes whose stores are traced one by one. The store under test's
 * effective address is labelled `target` even when it coincides with the
 * early cell or the trailing guard, so a second store there is attributed
 * to it.
 */
function watchedBytes(run: RunName): Map<number, string> {
  return new Map([
    [GRID_BASE, "before"],
    [GRID_BASE + 1 + EARLY_CELL, "early"],
    [GRID_BASE + GRID_BYTES - 1, "after"],
    [targetOf(run), "target"],
    [WITNESS, "witness"],
  ]);
}

/**
 * Store counts the source assignments determine: each assignment executes
 * once, so a byte written by two of them is stored twice, and no other grid
 * byte is stored at all.
 */
function expectedStoreCounts(run: RunName): Record<string, number> {
  const watched = watchedBytes(run);
  const counts: Record<string, number> = { [ELSEWHERE]: 0 };
  for (const label of watched.values()) counts[label] = 0;
  const assigned = [
    GRID_BASE,
    GRID_BASE + GRID_BYTES - 1,
    GRID_BASE + 1 + EARLY_CELL,
    targetOf(run),
    WITNESS,
  ];
  for (const address of assigned) counts[watched.get(address)!]! += 1;
  return counts;
}

/** Arm non-stopping store tracepoints over the whole grid and the witness. */
async function traceStores(monitor: ViceMonitor, run: RunName): Promise<Map<number, string>> {
  const labels = new Map<number, string>();
  const watched = watchedBytes(run);
  for (const [address, label] of watched)
    labels.set(await monitor.setAccessTracepoint(address, "store"), label);
  let start = GRID_BASE;
  const last = GRID_BASE + GRID_BYTES - 1;
  for (const address of [...watched.keys()].filter((key) => key <= last).sort((a, b) => a - b)) {
    if (address > start)
      labels.set(await monitor.setAccessTracepointRange(start, address - 1, "store"), ELSEWHERE);
    start = address + 1;
  }
  if (start <= last)
    labels.set(await monitor.setAccessTracepointRange(start, last, "store"), ELSEWHERE);
  return labels;
}

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
type Mode = (typeof MODES)[number];

/** One complete entry-to-return measurement and the placed bytes after return. */
interface Observation {
  readonly artifacts: Artifacts;
  /** Calibrated entry-to-return clocks; absent for an untimed run. */
  readonly measured: number | undefined;
  readonly entryStack: number;
  readonly returnedStack: number;
  readonly grid: Uint8Array;
  readonly witness: number;
  /** Labels of traced stores in execution order. */
  readonly stores: readonly string[];
}
const observations = new Map<string, Observation>();
let calibrationMeasured: number | undefined;

// All emulator launches are serial; each assertion reuses a complete observation.
beforeAll(async () => {
  for (const mode of MODES) {
    for (const [name, run] of Object.entries(RUNS) as [RunName, (typeof RUNS)[RunName]][]) {
      await withProfileProject(source(run.variant), PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await prepareClock(monitor);
          const entryAddress = libraryStartup(artifacts, "startup.entry");
          await settleVideo(monitor, stopAt, entryAddress);
          if (mode === "none" && name === "inside")
            calibrationMeasured = await calibrateClock(monitor, stopAt, entryAddress);
          const entry = await monitor.readCpuRegisters();
          const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
          const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
          const low = await monitor.readMemory(lowAddress, lowAddress);
          const high = await monitor.readMemory(highAddress, highAddress);
          const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
          await monitor.writeMemory(GRID_BASE, new Uint8Array(GRID_BYTES).fill(SENTINEL));
          await monitor.writeMemory(WITNESS, Uint8Array.of(SENTINEL));
          const input = runInputs(name);
          await monitor.writeMemory(input.start, input.bytes);
          // Tracepoints report hits without stopping the emulated CPU, so the
          // timed run is unchanged. Earlier setup hits are discarded first.
          const traced = await traceStores(monitor, name);
          monitor.takeCheckpointHits();
          const before = run.timed ? await clock(monitor) : undefined;
          await stopAt(returnedTo);
          const measured =
            before === undefined
              ? undefined
              : (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
          const stores = monitor
            .takeCheckpointHits()
            .flatMap((hit) => (traced.has(hit) ? [traced.get(hit)!] : []));
          for (const id of traced.keys()) await monitor.deleteCheckpoint(id);
          observations.set(`${name}:${mode}`, {
            artifacts,
            measured,
            entryStack: entry.sp,
            returnedStack: (await monitor.readCpuRegisters()).sp,
            grid: await monitor.readMemory(GRID_BASE, GRID_BASE + GRID_BYTES - 1),
            witness: (await monitor.readMemory(WITNESS, WITNESS))[0]!,
            stores,
          });
        });
      });
    }
  }
}, 360_000);

/** Refuse to use a missing observation. */
function observation(name: RunName, mode: Mode): Observation {
  const result = observations.get(`${name}:${mode}`);
  if (result === undefined) throw new Error(`Missing ${name}/${mode} observation`);
  return result;
}

/** Refuse to use a missing measurement or an uncalibrated timer. */
function timed(name: RunName, mode: Mode): { result: Observation; measured: number } {
  expect(calibrationMeasured, "independent clock calibration must pass").toBe(CALIBRATION_CLOCKS);
  const result = observation(name, mode);
  const measured = result.measured;
  if (measured === undefined) throw new Error(`${name}/${mode} was not timed`);
  expect(measured).toBeGreaterThan(0);
  return { result, measured };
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

/** A known claim whose endpoints enclose the calibrated measurement. */
function expectContains(value: Record<string, unknown>, measured: number, label: string): void {
  expect(value.kind, `${label}: calibrated entry-to-return=${measured}`).toMatch(
    /^(exact|range)$/u,
  );
  const minimum = value.kind === "exact" ? value.value : value.minimum;
  const maximum = value.kind === "exact" ? value.value : value.maximum;
  expect(Number.isSafeInteger(minimum)).toBe(true);
  expect(Number.isSafeInteger(maximum)).toBe(true);
  expect(minimum).toBeGreaterThan(0);
  expect(minimum).toBeLessThanOrEqual(measured);
  expect(maximum).toBeGreaterThanOrEqual(measured);
}

it("should calibrate the uninterrupted clock across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CLOCKS);
});

it.each(MODES.flatMap((mode) => (["inside", "raw"] as const).map((name) => [name, mode] as const)))(
  "should enclose the in-range %s run in the published bound in %s",
  (name, mode) => {
    const { result, measured } = timed(name, mode);
    expectContains(cycles(result), measured, `${name}/${mode}`);
  },
);

it.each(MODES)("should enclose the in-range control run in a known bound in %s", (mode) => {
  const { result, measured } = timed("control", mode);
  expectContains(cycles(result), measured, `masked control/${mode}`);
});

it.each(
  MODES.flatMap((mode) => (Object.keys(RUNS) as RunName[]).map((name) => [name, mode] as const)),
)("should keep the %s store, its exact address and its order in %s", (name, mode) => {
  const result = observation(name, mode);
  const expected = expectation(name);
  expect(result.grid, `${name}/${mode}: guarded grid`).toEqual(expected.grid);
  expect(result.witness, `${name}/${mode}: read after the store`).toBe(expected.witness);
  expect(result.returnedStack).toBe((result.entryStack + 2) & 0xff);
});

it.each(
  MODES.flatMap((mode) => (Object.keys(RUNS) as RunName[]).map((name) => [name, mode] as const)),
)("should perform the %s store exactly once and nowhere else in %s", (name, mode) => {
  const { stores } = observation(name, mode);
  const counts: Record<string, number> = {};
  for (const label of stores) counts[label] = (counts[label] ?? 0) + 1;
  expect(
    { [ELSEWHERE]: 0, ...counts },
    `${name}/${mode}: traced stores ${stores.join(",")}`,
  ).toEqual(expectedStoreCounts(name));
});

it.each(
  MODES.flatMap((mode) =>
    (["inside", "outside", "raw"] as const).map((name) => [name, mode] as const),
  ),
)("should order the unproved-target %s store after every grid store in %s", (name, mode) => {
  // The store may reach any grid byte, so it stays after every earlier grid
  // store and before the witness store that follows the read of cell 40.
  // The in-range control's store is disjoint from the guards and is free to
  // move relative to them, so it is not ordered here.
  const { stores } = observation(name, mode);
  expect(stores.slice(-2), `${name}/${mode}: traced stores ${stores.join(",")}`).toEqual([
    "target",
    "witness",
  ]);
});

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
const ENTRY_TO_RETURN = "program.entry-to-return";
/** `none` is a reference build; `balanced` and `speed` are the modes under test. */
const MODES = ["none", "balanced", "speed"] as const;
/** First of the input bytes the programs read but never write. */
const INPUT = 0xc100;
/** The placed guarded grid: one guard, 200 cells, one guard. */
const GRID_BASE = 0x4000;
const GRID_BYTES = 202;
const CELLS = GRID_BASE + 1;
/** Pre-run filler; it differs from every byte any program stores. */
const SENTINEL = 0x11;
const GUARD_BEFORE = 0xa5;
const GUARD_AFTER = 0x5a;
/** Label for every grid byte that no source store targets. */
const ELSEWHERE = "elsewhere";

const GRID = `struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
`;
/** Store under test: the callee indexes the grid from the borrowed record's fields. */
const STORE = "grid.cells[word(at.row) * 40 + word(at.column)] = value;";

/**
 * Two local records are built from constant literals and lent to `draw`,
 * whose index is therefore 2 * 40 + 3 = 83 and 4 * 40 + 7 = 167, both inside
 * the 200-cell array. In the control, the first record's row comes from a
 * volatile read, so its index is unbounded.
 * Keep this source identical to the host witness.
 */
function source(control: boolean): string {
  return `module Game;
struct Cursor { column: byte; row: byte; }
${GRID}function draw(at: const Cursor, value: byte): void {
  ${STORE}
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  let first: Cursor = { column: 3, row: ${control ? "peek($C100)" : "2"} };
  let second: Cursor = { column: 7, row: 4 };
  draw(first, 1);
  draw(second, 2);
}
`;
}

/** The constant program needs no input; the control reads the first record's row. */
const RUNS = {
  "constant records": { source: source(false), inputs: [[]] },
  "record with an input field": { source: source(true), inputs: [[0x02], [0x00]] },
} as const;

/** Cell ordinals and values the source stores, in source order. */
function stores(name: keyof typeof RUNS, inputs: readonly number[]): [number, number][] {
  const row = name === "constant records" ? 2 : inputs[0]!;
  return [
    [row * 40 + 3, 1],
    [4 * 40 + 7, 2],
  ];
}

type ProgramName = keyof typeof RUNS;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
const NAMES = Object.keys(RUNS) as ProgramName[];

/** Grid bytes the source assignments determine for one input. */
function expectedGrid(name: ProgramName, inputs: readonly number[]): Uint8Array {
  const grid = new Uint8Array(GRID_BYTES).fill(SENTINEL);
  grid[0] = GUARD_BEFORE;
  grid[GRID_BYTES - 1] = GUARD_AFTER;
  for (const [ordinal, value] of stores(name, inputs)) {
    expect(ordinal, "witness inputs keep every store inside the array").toBeLessThan(200);
    grid[1 + ordinal] = value;
  }
  return grid;
}

/**
 * Store counts the source determines: each guard and each named cell once and
 * no other grid byte. Witness inputs select distinct cells, so no two source
 * stores share a cell and disjoint stores may run in any order.
 */
function expectedCounts(name: ProgramName, inputs: readonly number[]): Record<string, number> {
  const ordinals = stores(name, inputs).map(([ordinal]) => ordinal);
  expect(new Set(ordinals).size, "witness inputs select distinct cells").toBe(ordinals.length);
  const counts: Record<string, number> = { before: 1, after: 1, [ELSEWHERE]: 0 };
  ordinals.forEach((_, step) => (counts[`cell${step}`] = 1));
  return counts;
}

/** Arm non-stopping store tracepoints on every named grid byte and on each gap between them. */
async function traceStores(
  monitor: ViceMonitor,
  name: ProgramName,
  inputs: readonly number[],
): Promise<Map<number, string>> {
  const watched = new Map<number, string>([
    [GRID_BASE, "before"],
    [GRID_BASE + GRID_BYTES - 1, "after"],
  ]);
  stores(name, inputs).forEach(([ordinal], step) => watched.set(CELLS + ordinal, `cell${step}`));
  const labels = new Map<number, string>();
  for (const [address, label] of watched)
    labels.set(await monitor.setAccessTracepoint(address, "store"), label);
  let start = GRID_BASE;
  const last = GRID_BASE + GRID_BYTES - 1;
  for (const address of [...watched.keys()].sort((a, b) => a - b)) {
    if (address > start)
      labels.set(await monitor.setAccessTracepointRange(start, address - 1, "store"), ELSEWHERE);
    start = address + 1;
  }
  if (start <= last)
    labels.set(await monitor.setAccessTracepointRange(start, last, "store"), ELSEWHERE);
  return labels;
}

/** One serial run of one built program on one input. */
interface Observation {
  readonly artifacts: Artifacts;
  readonly measured: number;
  readonly grid: Uint8Array;
  /** Labels of traced grid stores in execution order. */
  readonly stores: readonly string[];
  readonly entryStack: number;
  readonly returnedStack: number;
}
const observations = new Map<string, Observation>();
let calibrationMeasured: number | undefined;

/** Stable key of one program, mode and input. */
function key(name: ProgramName, mode: Mode, inputs: readonly number[]): string {
  return `${name}:${mode}:${inputs.join(",")}`;
}

// Each program is built once per mode and that one PRG is launched once per
// input. All launches are serial and later assertions reuse their observations.
beforeAll(async () => {
  for (const name of NAMES) {
    for (const mode of MODES) {
      await withProfileProject(RUNS[name].source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        for (const inputs of RUNS[name].inputs) {
          await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
            await prepareClock(monitor);
            const entryAddress = libraryStartup(artifacts, "startup.entry");
            await settleVideo(monitor, stopAt, entryAddress);
            if (calibrationMeasured === undefined)
              calibrationMeasured = await calibrateClock(monitor, stopAt, entryAddress);
            const entry = await monitor.readCpuRegisters();
            const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
            const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
            const low = await monitor.readMemory(lowAddress, lowAddress);
            const high = await monitor.readMemory(highAddress, highAddress);
            const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
            await monitor.writeMemory(GRID_BASE, new Uint8Array(GRID_BYTES).fill(SENTINEL));
            if (inputs.length > 0) await monitor.writeMemory(INPUT, Uint8Array.from(inputs));
            // Tracepoints report hits without stopping the emulated CPU, so the
            // timed run is unchanged. Earlier setup hits are discarded first.
            const traced = await traceStores(monitor, name, inputs);
            monitor.takeCheckpointHits();
            const before = await clock(monitor);
            await stopAt(returnedTo);
            const measured = (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
            const hits = monitor
              .takeCheckpointHits()
              .flatMap((hit) => (traced.has(hit) ? [traced.get(hit)!] : []));
            for (const id of traced.keys()) await monitor.deleteCheckpoint(id);
            observations.set(key(name, mode, inputs), {
              artifacts,
              measured,
              grid: await monitor.readMemory(GRID_BASE, GRID_BASE + GRID_BYTES - 1),
              stores: hits,
              entryStack: entry.sp,
              returnedStack: (await monitor.readCpuRegisters()).sp,
            });
          });
        }
      });
    }
  }
}, 900_000);

/** Refuse to use a missing observation. */
function observation(name: ProgramName, mode: Mode, inputs: readonly number[]): Observation {
  const result = observations.get(key(name, mode, inputs));
  if (result === undefined) throw new Error(`Missing ${key(name, mode, inputs)} observation`);
  return result;
}

/** The published entry-to-return bound, or null when it is unknown. */
function bound(artifacts: Artifacts): readonly [number, number] | null {
  const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles).filter(
    (path) => path.pathId === ENTRY_TO_RETURN,
  );
  expect(paths).toHaveLength(1);
  const cycles = profileRecord(paths[0]!.cycles);
  if (cycles.kind === "unknown") return null;
  expect(cycles.kind).toMatch(/^(exact|range)$/u);
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  if (typeof minimum !== "number" || typeof maximum !== "number")
    throw new TypeError("Known bounds need numeric endpoints");
  return [minimum, maximum];
}

const CASES = NAMES.flatMap((name) =>
  MODES.flatMap((mode) => RUNS[name].inputs.map((inputs) => [name, mode, inputs] as const)),
);

it("should calibrate the uninterrupted clock across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CLOCKS);
});

it.each(CASES)("should write exactly the %s memory in %s for inputs %j", (name, mode, inputs) => {
  const result = observation(name, mode, inputs);
  expect(result.grid, "grid and guards").toEqual(expectedGrid(name, inputs));
  expect(result.returnedStack, "return stack").toBe((result.entryStack + 2) & 0xff);
});

it.each(CASES)(
  "should store each named %s grid byte exactly once and nothing else in %s for inputs %j",
  (name, mode, inputs) => {
    const { stores: traced } = observation(name, mode, inputs);
    const counts: Record<string, number> = { [ELSEWHERE]: 0 };
    for (const label of traced) counts[label] = (counts[label] ?? 0) + 1;
    expect(counts, `traced stores ${traced.join(",")}`).toEqual(expectedCounts(name, inputs));
  },
);

it.each(CASES)(
  "should contain the %s measurement in any known %s bound for inputs %j",
  (name, mode, inputs) => {
    expect(calibrationMeasured, "independent clock calibration must pass").toBe(CALIBRATION_CLOCKS);
    const result = observation(name, mode, inputs);
    expect(result.measured).toBeGreaterThan(0);
    const known = bound(result.artifacts);
    console.info(
      `${name}/${mode} inputs ${inputs.join(",")}: measured=${result.measured} bound=${JSON.stringify(known)}`,
    );
    if (known === null) return;
    expect(known[0]).toBeLessThanOrEqual(result.measured);
    expect(known[1]).toBeGreaterThanOrEqual(result.measured);
  },
);

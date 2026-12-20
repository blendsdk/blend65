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
/** Store under test: the local offset is reloaded after a call and indexes the grid. */
const STORE = "grid.cells[word(offset) + 3] = value;";
/** The declaration whose home is time-shared with another function's variable. */
const OFFSET_DECLARATION = "let offset: byte";

/**
 * `stamp` stores a local offset, calls `tally`, then reloads the offset to
 * index the grid. `prepare` runs first; its parameter and locals hold
 * unmasked input bytes, and a compiler may give the offset the same home as
 * one of them at a different time. Only `stamp`'s own write reaches the
 * reload, because `prepare` has returned. In the bounded program the offset
 * is (a & 7) * 8, at most 56, so the index is at most 59 whatever the earlier
 * occupant held. In the control the offset is a * 8, which wraps up to 248
 * and can leave the 200-cell array.
 * Keep this source identical to the host witness.
 */
function source(control: boolean): string {
  return `module Game;
${GRID}place(at: $4300) let scratch: byte[16];
let total: byte = 0;
function prepare(seed: byte): void {
  let a1: byte = peek($C102);
  let a2: byte = peek($C103);
  let a3: byte = peek($C104);
  scratch[0] = a1 ^ seed;
  scratch[1] = a2 ^ seed;
  scratch[2] = a3 ^ seed;
}
function tally(): void {
  total = total + scratch[0];
}
function stamp(a: byte, value: byte): void {
  ${OFFSET_DECLARATION} = ${control ? "a * 8" : "(a & 7) * 8"};
  tally();
  ${STORE}
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  prepare(peek($C101));
  stamp(peek($C100), 1);
}
`;
}

/** Placed scratch written by `prepare`. */
const SCRATCH = 0x4300;
const SCRATCH_BYTES = 16;

/** Inputs: the offset source, the seed for `prepare`, then its three unmasked bytes. */
const RUNS = {
  "bounded offset": {
    source: source(false),
    inputs: [
      [0xf3, 0x10, 0xaa, 0x55, 0xff],
      [0x07, 0xfe, 0x01, 0x02, 0x80],
    ],
  },
  "unbounded offset": {
    source: source(true),
    inputs: [
      [0x03, 0x10, 0xaa, 0x55, 0xff],
      [0x18, 0xfe, 0x01, 0x02, 0x80],
    ],
  },
} as const;

/** Cell ordinals and values the source stores, in source order. */
function stores(name: keyof typeof RUNS, inputs: readonly number[]): [number, number][] {
  const offset = name === "bounded offset" ? (inputs[0]! & 7) * 8 : (inputs[0]! * 8) & 0xff;
  return [[offset + 3, 1]];
}

/** The scratch bytes `prepare` writes: each input byte exclusive-ored with the seed. */
function extraRegions(
  _name: keyof typeof RUNS,
  inputs: readonly number[],
): readonly { readonly start: number; readonly expected: Uint8Array }[] {
  const seed = inputs[1]!;
  const expected = new Uint8Array(SCRATCH_BYTES).fill(SENTINEL);
  expected.set([inputs[2]! ^ seed, inputs[3]! ^ seed, inputs[4]! ^ seed]);
  return [{ start: SCRATCH, expected }];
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
  readonly extra: readonly Uint8Array[];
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
            for (const region of extraRegions(name, inputs))
              await monitor.writeMemory(
                region.start,
                new Uint8Array(region.expected.length).fill(SENTINEL),
              );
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
            const extra: Uint8Array[] = [];
            for (const region of extraRegions(name, inputs))
              extra.push(
                await monitor.readMemory(region.start, region.start + region.expected.length - 1),
              );
            observations.set(key(name, mode, inputs), {
              artifacts,
              measured,
              grid: await monitor.readMemory(GRID_BASE, GRID_BASE + GRID_BYTES - 1),
              extra,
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
  extraRegions(name, inputs).forEach((region, index) => {
    expect(result.extra[index], `region at $${region.start.toString(16)}`).toEqual(region.expected);
  });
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

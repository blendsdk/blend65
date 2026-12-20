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
const ROW_STRIDE = 40;
const STEPS = 4;
/** Label for every grid byte that no source store targets. */
const ELSEWHERE = "elsewhere";

/** The store under test in every cursor program: the index comes from record fields. */
const CURSOR_STORE = "grid.cells[word(at.row) * 40 + word(at.column)] = value;";
/** The store under test in the returned-value program. */
const LANE_STORE = "grid.cells[word(currentLane()) * 40 + word(step)] = step + 1;";

/**
 * A cursor record lives in compiler-placed storage. Every write to its
 * fields stores a masked or constant value, and a routine receives the record
 * by borrow and forms the grid index from its fields. Each variant changes
 * only how the row field is written:
 * - `record`: masked to 0..3, so every index is at most 3 * 40 + 7 = 127,
 *   inside the 200-cell array.
 * - `unbounded`: an extra path stores an unmasked input byte into the row.
 * - `io`: the row is written from the raster register, whose value the
 *   hardware chooses.
 * - `outside`: masked to 0..7, so the index can reach 7 * 40 + 7 = 287, past
 *   the whole grid object.
 * Keep this source identical to the host witness.
 */
function cursorSource(variant: "record" | "unbounded" | "io" | "outside"): string {
  const row = {
    record: "peek($C101) & 3",
    unbounded: "peek($C101) & 3",
    io: "peek(VIC_RASTER)",
    outside: "peek($C101) & 7",
  }[variant];
  const constants = variant === "io" ? "const VIC_RASTER: word = $D012;\n" : "";
  const extra =
    variant === "unbounded"
      ? "  if (peek($C102) != 0) {\n    cursor.row = peek($C103);\n  }\n"
      : "";
  return `module Game;
${constants}struct Cursor { column: byte; row: byte; }
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
let cursor: Cursor = { column: 0, row: 0 };
function plot(at: const Cursor, value: byte): void {
  ${CURSOR_STORE}
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  cursor.column = peek($C100) & 7;
  cursor.row = ${row};
${extra}  for (let step: byte = 0; step < 4; step += 1) {
    plot(cursor, step + 1);
    cursor.column = (cursor.column + 1) & 7;
  }
}
`;
}

/**
 * A global lane is written only with values masked to 0..3 and is read back
 * through a call, so the index is at most 3 * 40 + 3 = 123.
 * Keep this source identical to the host witness.
 */
const RETURNED_SOURCE = `module Game;
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
let lane: byte = 0;
function currentLane(): byte {
  return lane;
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  lane = peek($C100) & 3;
  for (let step: byte = 0; step < 4; step += 1) {
    ${LANE_STORE}
    lane = (lane + 1) & 3;
  }
}
`;

/** Cell ordinals the cursor source stores into, in execution order. */
function cursorOrdinals(inputs: readonly number[], rowMask: number): number[] {
  let column = inputs[0]! & 7;
  let row = inputs[1]! & rowMask;
  // The unbounded variant's extra path runs only when the third input is nonzero.
  if (inputs[2] !== undefined && inputs[2] !== 0) row = inputs[3]!;
  const ordinals: number[] = [];
  for (let step = 0; step < STEPS; step += 1) {
    ordinals.push(row * ROW_STRIDE + column);
    column = (column + 1) & 7;
  }
  return ordinals;
}

/** Cell ordinals the returned-lane source stores into, in execution order. */
function laneOrdinals(inputs: readonly number[]): number[] {
  let lane = inputs[0]! & 3;
  const ordinals: number[] = [];
  for (let step = 0; step < STEPS; step += 1) {
    ordinals.push(lane * ROW_STRIDE + step);
    lane = (lane + 1) & 3;
  }
  return ordinals;
}

/**
 * Programs run on the emulator, with input bytes chosen so every store lands
 * inside the array. The raster-register variant is host-only: its row comes
 * from hardware timing and could send the store anywhere.
 */
const PROGRAMS = {
  record: {
    source: cursorSource("record"),
    inputs: [
      [0xf5, 0xe2],
      [0x00, 0x00],
    ],
    ordinals: (inputs: readonly number[]) => cursorOrdinals(inputs, 3),
  },
  returned: {
    source: RETURNED_SOURCE,
    inputs: [[0xf2], [0x00]],
    ordinals: laneOrdinals,
  },
  unbounded: {
    source: cursorSource("unbounded"),
    inputs: [
      [0xf5, 0xe2, 0x00, 0xff],
      [0x06, 0x01, 0x01, 0x03],
    ],
    ordinals: (inputs: readonly number[]) => cursorOrdinals(inputs, 3),
  },
  outside: {
    source: cursorSource("outside"),
    inputs: [
      [0x03, 0xf1],
      [0x04, 0x04],
    ],
    ordinals: (inputs: readonly number[]) => cursorOrdinals(inputs, 7),
  },
} as const;
type ProgramName = keyof typeof PROGRAMS;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
const NAMES = Object.keys(PROGRAMS) as ProgramName[];

/** Grid bytes the source assignments determine for one input. */
function expectedGrid(name: ProgramName, inputs: readonly number[]): Uint8Array {
  const grid = new Uint8Array(GRID_BYTES).fill(SENTINEL);
  grid[0] = GUARD_BEFORE;
  grid[GRID_BYTES - 1] = GUARD_AFTER;
  PROGRAMS[name].ordinals(inputs).forEach((ordinal, step) => {
    expect(ordinal, "witness inputs keep every store inside the array").toBeLessThan(200);
    grid[1 + ordinal] = step + 1;
  });
  return grid;
}

/**
 * Store counts the source determines: each named grid byte once and no other
 * grid byte at all. Every witness input selects four distinct cells, so no two
 * source stores share a cell and no relative order is required among them:
 * stores to distinct plain-RAM bytes may be reordered.
 */
function expectedCounts(name: ProgramName, inputs: readonly number[]): Record<string, number> {
  const counts: Record<string, number> = { before: 1, after: 1, [ELSEWHERE]: 0 };
  const ordinals = PROGRAMS[name].ordinals(inputs);
  expect(new Set(ordinals).size, "witness inputs select distinct cells").toBe(ordinals.length);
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
  PROGRAMS[name]
    .ordinals(inputs)
    .forEach((ordinal, step) => watched.set(CELLS + ordinal, `cell${step}`));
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
      await withProfileProject(PROGRAMS[name].source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        for (const inputs of PROGRAMS[name].inputs) {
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
            await monitor.writeMemory(INPUT, Uint8Array.from(inputs));
            // Tracepoints report hits without stopping the emulated CPU, so the
            // timed run is unchanged. Earlier setup hits are discarded first.
            const traced = await traceStores(monitor, name, inputs);
            monitor.takeCheckpointHits();
            const before = await clock(monitor);
            await stopAt(returnedTo);
            const measured = (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
            const stores = monitor
              .takeCheckpointHits()
              .flatMap((hit) => (traced.has(hit) ? [traced.get(hit)!] : []));
            for (const id of traced.keys()) await monitor.deleteCheckpoint(id);
            observations.set(key(name, mode, inputs), {
              artifacts,
              measured,
              grid: await monitor.readMemory(GRID_BASE, GRID_BASE + GRID_BYTES - 1),
              stores,
              entryStack: entry.sp,
              returnedStack: (await monitor.readCpuRegisters()).sp,
            });
          });
        }
      });
    }
  }
}, 600_000);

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
  MODES.flatMap((mode) => PROGRAMS[name].inputs.map((inputs) => [name, mode, inputs] as const)),
);

it("should calibrate the uninterrupted clock across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CLOCKS);
});

it.each(CASES)(
  "should write exactly the %s grid bytes in %s for inputs %j",
  (name, mode, inputs) => {
    const result = observation(name, mode, inputs);
    expect(result.grid).toEqual(expectedGrid(name, inputs));
    expect(result.returnedStack, "return stack").toBe((result.entryStack + 2) & 0xff);
  },
);

it.each(CASES)(
  "should store each named %s grid byte exactly once and nothing else in %s for inputs %j",
  (name, mode, inputs) => {
    const { stores } = observation(name, mode, inputs);
    const counts: Record<string, number> = { [ELSEWHERE]: 0 };
    for (const label of stores) counts[label] = (counts[label] ?? 0) + 1;
    expect(counts, `traced stores ${stores.join(",")}`).toEqual(expectedCounts(name, inputs));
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

import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import {
  profileRecord,
  profileRecords,
  profileSpan,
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
/** `none` and `balanced` are compared; `size` and `speed` are timed as reference builds. */
const MODES = ["none", "balanced", "size", "speed"] as const;
/** Optimized builds that can show the control's route trade. */
const REFERENCE_MODES = ["size", "speed"] as const;
/** Memory every program reads as its input byte but never writes. */
const INPUT = 0xc100;
/** Byte the endless loop copies from, and where it copies to. */
const COPY_SOURCE = 0xc300;
const COPY_TARGET = 0xc280;
const COPIED_VALUE = 0x6d;
/** Pre-run filler; it differs from every byte any program stores. */
const SENTINEL = 0x11;
const GUARD_BEFORE = 0xa5;
const GUARD_AFTER = 0x5a;

/**
 * A fixed counted fill, then a branch on an input byte into a sixteen-store
 * loop or a single store. Both arms return, so every input has its own
 * entry-to-return time.
 * Keep this source identical to the host witness.
 */
const ARMS_SOURCE = `module Game;
struct Guarded { before: byte; cells: byte[200]; after: byte; }
struct Trail { before: byte; cells: byte[16]; after: byte; }
place(at: $4000) let grid: Guarded;
place(at: $4100) let trail: Trail;
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  trail.before = $A5;
  trail.after = $5A;
  for (let i: word = 0; i < 200; i += 1) { grid.cells[i] = 7; }
  if (peek($C100) != 0) {
    for (let k: byte = 0; k < 16; k += 1) { trail.cells[k] = k; }
  } else {
    trail.cells[0] = $EE;
  }
}
`;

/**
 * The loop's trip count is the low nibble of an input byte, so the same
 * program runs zero to fifteen trips.
 * Keep this source identical to the host witness.
 */
const TRIPS_SOURCE = `module Game;
struct Row { before: byte; cells: byte[16]; after: byte; }
place(at: $4100) let row: Row;
function main(): void {
  asm_sei();
  row.before = $A5;
  row.after = $5A;
  let n: byte = peek($C100) & 15;
  for (let i: byte = 0; i < n; i += 1) { row.cells[i] = i + 1; }
}
`;

/** The endless routine that the startup program enters after its setup. */
const RUN = `function run(): void {
  while (true) {
    for (let i: word = 0; i < 64; i += 1) { grid.cells[i] = 7; }
    poke($C280, peek($C300));
  }
}`;

/**
 * Setup depends on an input byte, then the program enters a routine that
 * never returns. Startup ends at the first arrival in the endless loop body.
 * Keep this source identical to the host witness.
 */
const STARTUP_SOURCE = `module Game;
struct Guarded { before: byte; cells: byte[64]; after: byte; }
place(at: $4000) let grid: Guarded;
place(at: $4100) let mark: byte;
${RUN}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  if (peek($C100) != 0) {
    for (let k: word = 0; k < 64; k += 1) { grid.cells[k] = 3; }
    mark = 1;
  } else {
    mark = 2;
  }
  run();
}
`;

/**
 * The only optimizable code is one loop whose trip count is the low three
 * bits of an input byte. A loop form with less work per trip but more setup
 * is faster on seven trips and slower on none, so a build can win on one
 * input route and lose on another: a selection must not make that trade.
 * Keep this source identical to the host witness.
 */
const CONTROL_SOURCE = `module Game;
struct Line { before: byte; cells: byte[8]; after: byte; }
place(at: $4000) let line: Line;
function main(): void {
  asm_sei();
  line.before = $A5;
  line.after = $5A;
  let n: byte = peek($C100) & 7;
  for (let i: byte = 0; i < n; i += 1) { line.cells[i] = i + 1; }
}
`;

/** Guarded object bytes: guards around an interior filled from `cell`. */
function guarded(interior: number, cell: (index: number) => number): Uint8Array {
  const bytes = new Uint8Array(interior + 2);
  bytes[0] = GUARD_BEFORE;
  for (let index = 0; index < interior; index += 1) bytes[1 + index] = cell(index);
  bytes[interior + 1] = GUARD_AFTER;
  return bytes;
}

/** One placed region read back after return or after startup. */
interface Region {
  readonly start: number;
  readonly length: number;
  readonly expected: (input: number) => Uint8Array;
}

/**
 * Each program, the input bytes injected before the same built program runs,
 * and the placed bytes its source semantics determine for that input.
 * - arms: zero takes the single-store arm, one takes the loop arm.
 * - trips: $30, $41 and $FF give 0, 1 and 15 trips through the mask.
 * - startup: zero and one select the two setup arms.
 * - control: $58, $69, $7A, $8B, $9C, $AD, $BE and $F7 give every trip count
 *   from 0 to 7 through the mask, so each of its eight routes is measured.
 */
const PROGRAMS = {
  arms: {
    source: ARMS_SOURCE,
    returning: true,
    inputs: [0x00, 0x01],
    regions: [
      { start: 0x4000, length: 202, expected: () => guarded(200, () => 7) },
      {
        start: 0x4100,
        length: 18,
        expected: (input: number) =>
          guarded(16, (index) => (input !== 0 ? index : index === 0 ? 0xee : SENTINEL)),
      },
    ],
  },
  trips: {
    source: TRIPS_SOURCE,
    returning: true,
    inputs: [0x30, 0x41, 0xff],
    regions: [
      {
        start: 0x4100,
        length: 18,
        expected: (input: number) =>
          guarded(16, (index) => (index < (input & 15) ? index + 1 : SENTINEL)),
      },
    ],
  },
  startup: {
    source: STARTUP_SOURCE,
    returning: false,
    inputs: [0x00, 0x01],
    regions: [
      { start: 0x4100, length: 1, expected: (input: number) => Uint8Array.of(input !== 0 ? 1 : 2) },
      {
        start: 0x4000,
        length: 66,
        expected: (input: number) => guarded(64, () => (input !== 0 ? 3 : SENTINEL)),
      },
    ],
  },
  control: {
    source: CONTROL_SOURCE,
    returning: true,
    inputs: [0x58, 0x69, 0x7a, 0x8b, 0x9c, 0xad, 0xbe, 0xf7],
    regions: [
      {
        start: 0x4000,
        length: 10,
        expected: (input: number) =>
          guarded(8, (index) => (index < (input & 7) ? index + 1 : SENTINEL)),
      },
    ],
  },
} as const satisfies Record<
  string,
  {
    source: string;
    returning: boolean;
    inputs: readonly number[];
    regions: readonly Region[];
  }
>;
type ProgramName = keyof typeof PROGRAMS;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
const NAMES = Object.keys(PROGRAMS) as ProgramName[];

/** One serial run of one built program on one input. */
interface Observation {
  readonly artifacts: Artifacts;
  /** Entry to return, or entry to the first loop-body arrival for the startup program. */
  readonly measured: number;
  /** One loop iteration of the startup program; absent for returning programs. */
  readonly iteration: number | undefined;
  readonly regions: readonly Uint8Array[];
  /** Startup program only: the grid after one iteration and the copied byte. */
  readonly iterated: { readonly grid: Uint8Array; readonly copied: number } | undefined;
  readonly entryStack: number;
  readonly returnedStack: number | undefined;
}
const observations = new Map<string, Observation>();
/** PRG bytes of each build, so every input is shown to time the same program. */
const programs = new Map<string, Buffer>();
let calibrationMeasured: number | undefined;

/** The endless routine's loop-body anchor, resolved through assembled labels. */
function loopAnchor(artifacts: Artifacts): { id: string; address: number } {
  const span = profileSpan(STARTUP_SOURCE, RUN);
  const prefix = `function:src/game.blend:${span.start}:${span.end}:`;
  const anchors = [...artifacts.labels.matchAll(/^\s*(\S+)\s*=\s*\$([0-9a-f]+)/gimu)].flatMap(
    (match) => {
      const suffix = /_block_\d+_([0-9a-f]+)$/u.exec(match[1]!);
      if (suffix === null) return [];
      const id = Buffer.from(suffix[1]!, "hex").toString("utf8");
      return id.startsWith(prefix) && /^b\d+:while-body$/u.test(id.slice(prefix.length))
        ? [{ id, address: Number.parseInt(match[2]!, 16) }]
        : [];
    },
  );
  expect(anchors, "the endless routine's loop body has one assembled anchor").toHaveLength(1);
  return anchors[0]!;
}

/** Take one stopped-to-stopped interval; monitor operations add no CPU clocks. */
async function measureTo(
  monitor: ViceMonitor,
  stopAt: (address: number) => Promise<void>,
  address: number,
): Promise<number> {
  const before = await clock(monitor);
  await stopAt(address);
  return (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
}

// Each program is built once per mode; that one PRG is launched once per input.
// All launches are serial and later assertions reuse their observations.
beforeAll(async () => {
  for (const name of NAMES) {
    const program = PROGRAMS[name];
    for (const mode of MODES) {
      await withProfileProject(program.source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        programs.set(`${name}:${mode}`, Buffer.from(artifacts.prg));
        const anchor = program.returning ? undefined : loopAnchor(artifacts);
        for (const input of program.inputs) {
          await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
            await prepareClock(monitor);
            const entryAddress = libraryStartup(artifacts, "startup.entry");
            await settleVideo(monitor, stopAt, entryAddress);
            if (calibrationMeasured === undefined)
              calibrationMeasured = await calibrateClock(monitor, stopAt, entryAddress);
            const entry = await monitor.readCpuRegisters();
            for (const region of program.regions)
              await monitor.writeMemory(region.start, new Uint8Array(region.length).fill(SENTINEL));
            await monitor.writeMemory(INPUT, Uint8Array.of(input));
            if (anchor === undefined) {
              const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
              const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
              const low = await monitor.readMemory(lowAddress, lowAddress);
              const high = await monitor.readMemory(highAddress, highAddress);
              const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
              const measured = await measureTo(monitor, stopAt, returnedTo);
              const regions: Uint8Array[] = [];
              for (const region of program.regions)
                regions.push(
                  await monitor.readMemory(region.start, region.start + region.length - 1),
                );
              observations.set(`${name}:${mode}:${input}`, {
                artifacts,
                measured,
                iteration: undefined,
                regions,
                iterated: undefined,
                entryStack: entry.sp,
                returnedStack: (await monitor.readCpuRegisters()).sp,
              });
              return;
            }
            await monitor.writeMemory(COPY_SOURCE, Uint8Array.of(COPIED_VALUE));
            await monitor.writeMemory(COPY_TARGET, Uint8Array.of(0));
            const measured = await measureTo(monitor, stopAt, anchor.address);
            const regions: Uint8Array[] = [];
            for (const region of program.regions)
              regions.push(
                await monitor.readMemory(region.start, region.start + region.length - 1),
              );
            const iteration = await measureTo(monitor, stopAt, anchor.address);
            observations.set(`${name}:${mode}:${input}`, {
              artifacts,
              measured,
              iteration,
              regions,
              iterated: {
                grid: await monitor.readMemory(0x4000, 0x4000 + 65),
                copied: (await monitor.readMemory(COPY_TARGET, COPY_TARGET))[0]!,
              },
              entryStack: entry.sp,
              returnedStack: undefined,
            });
          });
        }
      });
    }
  }
}, 900_000);

/** Refuse to use a missing observation. */
function observation(name: ProgramName, mode: Mode, input: number): Observation {
  const result = observations.get(`${name}:${mode}:${input}`);
  if (result === undefined) throw new Error(`Missing ${name}/${mode}/input ${input} observation`);
  return result;
}

/** Refuse timing results from an uncalibrated clock or an empty measurement. */
function timed(name: ProgramName, mode: Mode, input: number): Observation {
  expect(calibrationMeasured, "independent clock calibration must pass").toBe(CALIBRATION_CLOCKS);
  const result = observation(name, mode, input);
  expect(result.measured).toBeGreaterThan(0);
  return result;
}

/** The published bound of one path class, or null when it is unknown. */
function bound(artifacts: Artifacts, pathId: string): readonly [number, number] | null {
  const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles).filter(
    (path) => path.pathId === pathId,
  );
  expect(paths, pathId).toHaveLength(1);
  const cycles = profileRecord(paths[0]!.cycles);
  if (cycles.kind === "unknown") return null;
  expect(cycles.kind).toMatch(/^(exact|range)$/u);
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  if (typeof minimum !== "number" || typeof maximum !== "number")
    throw new TypeError("Known bounds need numeric endpoints");
  return [minimum, maximum];
}

/** Path ids of the startup program's two regions, from its assembled anchor. */
function steadyState(artifacts: Artifacts): { entry: string; iteration: string } {
  const { id } = loopAnchor(artifacts);
  return { entry: `steady-state.entry:${id}`, iteration: `steady-state.iteration:${id}` };
}

/** Every (program, input) pair, with the timed `none` and `balanced` runs. */
const CASES = NAMES.flatMap((name) => PROGRAMS[name].inputs.map((input) => [name, input] as const));
const MODE_CASES = CASES.flatMap(([name, input]) =>
  MODES.map((mode) => [name, input, mode] as const),
);

it("should calibrate the uninterrupted clock across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CLOCKS);
});

it("should keep the control a real route trade for some optimized build", () => {
  // Precondition for the control: unless an optimized build is slower than
  // none on one input and faster on another, the control would not test that
  // balanced refuses a route trade.
  const inputs = PROGRAMS.control.inputs;
  const trades = REFERENCE_MODES.filter((mode) => {
    const deltas = inputs.map(
      (input) => timed("control", mode, input).measured - timed("control", "none", input).measured,
    );
    console.info(`control ${mode} minus none per input: ${deltas.join(", ")}`);
    return deltas.some((delta) => delta > 0) && deltas.some((delta) => delta < 0);
  });
  expect(trades, "some optimized build trades one control route for another").not.toEqual([]);
});

it.each(NAMES)("should time one built program per mode across every input of %s", (name) => {
  for (const mode of MODES) {
    const bytes = programs.get(`${name}:${mode}`);
    expect(bytes, `${name}/${mode} build`).toBeDefined();
    for (const input of PROGRAMS[name].inputs)
      expect(
        Buffer.compare(Buffer.from(observation(name, mode, input).artifacts.prg), bytes!),
      ).toBe(0);
  }
  const differs =
    Buffer.compare(programs.get(`${name}:balanced`)!, programs.get(`${name}:none`)!) !== 0;
  console.info(
    `${name}: balanced ${differs ? "selects a different build" : "keeps the none build"}`,
  );
});

it.each(CASES)("should never make balanced slower than none on %s with input %i", (name, input) => {
  const none = timed(name, "none", input);
  const balanced = timed(name, "balanced", input);
  const size = timed(name, "size", input);
  const speed = timed(name, "speed", input);
  const label = `${name} input $${input.toString(16)}`;
  console.info(
    `${label}: none=${none.measured} balanced=${balanced.measured} size=${size.measured} speed=${speed.measured}` +
      (none.iteration === undefined
        ? ""
        : ` iteration none=${none.iteration} balanced=${balanced.iteration} size=${size.iteration} speed=${speed.iteration}`),
  );
  expect(balanced.measured, `${label}: balanced against none`).toBeLessThanOrEqual(none.measured);
  if (none.iteration !== undefined)
    expect(balanced.iteration!, `${label}: balanced iteration against none`).toBeLessThanOrEqual(
      none.iteration,
    );
});

it.each(MODE_CASES)(
  "should contain the %s input %i measurement in any known %s bound",
  (name, input, mode) => {
    const result = timed(name, mode, input);
    const label = `${name}/${mode} input $${input.toString(16)}`;
    const checks: [string | undefined, number | undefined][] = PROGRAMS[name].returning
      ? [[ENTRY_TO_RETURN, result.measured]]
      : [
          [steadyState(result.artifacts).entry, result.measured],
          [steadyState(result.artifacts).iteration, result.iteration],
        ];
    for (const [pathId, measured] of checks) {
      const known = bound(result.artifacts, pathId!);
      console.info(`${label}: ${pathId} bound=${JSON.stringify(known)} measured=${measured}`);
      if (known === null) continue;
      expect(known[0], `${label}: ${pathId} minimum`).toBeLessThanOrEqual(measured!);
      expect(known[1], `${label}: ${pathId} maximum`).toBeGreaterThanOrEqual(measured!);
    }
  },
);

it.each(MODES)("should publish a known startup bound for the startup program in %s", (mode) => {
  const result = observation("startup", mode, PROGRAMS.startup.inputs[0]);
  // Both setup arms and the routine entry are finite, so their time is bounded.
  expect(bound(result.artifacts, steadyState(result.artifacts).entry)).not.toBeNull();
});

it.each(MODE_CASES)(
  "should leave the %s input %i objects and guards as the source writes them in %s",
  (name, input, mode) => {
    const result = observation(name, mode, input);
    const label = `${name}/${mode} input $${input.toString(16)}`;
    PROGRAMS[name].regions.forEach((region: Region, index) => {
      expect(result.regions[index], `${label}: region at $${region.start.toString(16)}`).toEqual(
        region.expected(input),
      );
    });
    if (result.returnedStack !== undefined)
      expect(result.returnedStack, `${label}: return stack`).toBe((result.entryStack + 2) & 0xff);
    if (result.iterated !== undefined) {
      expect(result.iterated.grid, `${label}: grid after one iteration`).toEqual(
        guarded(64, () => 7),
      );
      expect(result.iterated.copied, `${label}: copied byte`).toBe(COPIED_VALUE);
    }
  },
);

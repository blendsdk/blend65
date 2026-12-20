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
const ENTRY_TO_RETURN = "program.entry-to-return";
/** `none` and `balanced` are compared; `size` and `speed` show the trade. */
const MODES = ["none", "balanced", "size", "speed"] as const;
const OPTIMIZED = ["size", "speed"] as const;
/** Memory the program reads as its input byte but never writes. */
const INPUT = 0xc100;
/** The two placed records: one guard, sixteen cells, one guard each. */
const LEFT_BASE = 0x4200;
const RIGHT_BASE = 0x4300;
const PAD_BYTES = 18;
/** Pre-run filler; it differs from every byte the program stores. */
const SENTINEL = 0x11;
/** Zero takes the store arm; both nonzero inputs take the fill arm. */
const STORE_INPUT = 0x00;
const FILL_INPUTS = [0x01, 0x80] as const;
const INPUTS = [STORE_INPUT, ...FILL_INPUTS] as const;

/**
 * An input byte chooses one of two arms that both do real work: a sixteen-trip
 * fill of one record, or four constant stores into another. A faster loop form
 * for the fill needs extra machine state that every route pays for, so the
 * fill arm becomes much faster while the store arm, whose own code is
 * unchanged, becomes slightly slower. The summed or average saving looks
 * favourable even though one route is slower than the unoptimized build.
 * Keep this source identical to the host witness.
 */
const ARMS_SOURCE = `module Game;
struct Pad { before: byte; cells: byte[16]; after: byte; }
place(at: $4200) let left: Pad;
place(at: $4300) let right: Pad;
function main(): void {
  asm_sei();
  if (peek($C100) != 0) {
    for (let i: byte = 0; i < 16; i += 1) { left.cells[i] = 7; }
  } else {
    right.cells[0] = 9; right.cells[1] = 8; right.cells[2] = 7; right.cells[3] = 6;
  }
}
`;

type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/** One serial run of one built program on one input. */
interface Observation {
  readonly artifacts: Artifacts;
  readonly measured: number;
  readonly left: Uint8Array;
  readonly right: Uint8Array;
  readonly entryStack: number;
  readonly returnedStack: number;
}
const observations = new Map<string, Observation>();
/** PRG bytes of each build, so every input is shown to time the same program. */
const programs = new Map<Mode, Buffer>();
let calibrationMeasured: number | undefined;

/** Record bytes the source assignments determine for one input; guards are never written. */
function expectedRecords(input: number): { left: Uint8Array; right: Uint8Array } {
  const left = new Uint8Array(PAD_BYTES).fill(SENTINEL);
  const right = new Uint8Array(PAD_BYTES).fill(SENTINEL);
  if (input !== 0) left.fill(7, 1, 17);
  else right.set([9, 8, 7, 6], 1);
  return { left, right };
}

// Each mode is built once and that one PRG is launched once per input. All
// launches are serial and later assertions reuse their observations.
beforeAll(async () => {
  for (const mode of MODES) {
    await withProfileProject(ARMS_SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      programs.set(mode, Buffer.from(artifacts.prg));
      for (const input of INPUTS) {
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
          await monitor.writeMemory(LEFT_BASE, new Uint8Array(PAD_BYTES).fill(SENTINEL));
          await monitor.writeMemory(RIGHT_BASE, new Uint8Array(PAD_BYTES).fill(SENTINEL));
          await monitor.writeMemory(INPUT, Uint8Array.of(input));
          const before = await clock(monitor);
          await stopAt(returnedTo);
          const measured = (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
          observations.set(`${mode}:${input}`, {
            artifacts,
            measured,
            left: await monitor.readMemory(LEFT_BASE, LEFT_BASE + PAD_BYTES - 1),
            right: await monitor.readMemory(RIGHT_BASE, RIGHT_BASE + PAD_BYTES - 1),
            entryStack: entry.sp,
            returnedStack: (await monitor.readCpuRegisters()).sp,
          });
        });
      }
    });
  }
}, 900_000);

/** Refuse to use a missing observation. */
function observation(mode: Mode, input: number): Observation {
  const result = observations.get(`${mode}:${input}`);
  if (result === undefined) throw new Error(`Missing ${mode}/input ${input} observation`);
  return result;
}

/** Refuse timing results from an uncalibrated clock or an empty measurement. */
function timed(mode: Mode, input: number): number {
  expect(calibrationMeasured, "independent clock calibration must pass").toBe(CALIBRATION_CLOCKS);
  const { measured } = observation(mode, input);
  expect(measured).toBeGreaterThan(0);
  return measured;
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

const MODE_CASES = INPUTS.flatMap((input) => MODES.map((mode) => [mode, input] as const));

it("should calibrate the uninterrupted clock across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CLOCKS);
});

it("should time one built program per mode across every input", () => {
  for (const mode of MODES) {
    const bytes = programs.get(mode);
    expect(bytes, `${mode} build`).toBeDefined();
    for (const input of INPUTS)
      expect(Buffer.compare(Buffer.from(observation(mode, input).artifacts.prg), bytes!)).toBe(0);
  }
});

it("should keep the witness a real trade between arms for some optimized build", () => {
  // Precondition: one optimized build must regress one source arm while still
  // saving time summed over both arms. Only then would a comparator that sums
  // or averages the arms choose it, so keeping none proves the per-route rule.
  // Each arm counts once: the fill arm by its worst measured input, the store
  // arm by its single input.
  const trades = OPTIMIZED.filter((mode) => {
    const delta = (input: number) => timed(mode, input) - timed("none", input);
    const fill = Math.max(...FILL_INPUTS.map(delta));
    const store = delta(STORE_INPUT);
    console.info(`${mode} minus none: fill arm (worst) ${fill}, store arm ${store}`);
    return (fill > 0 || store > 0) && fill + store < 0;
  });
  expect(trades, "one optimized build regresses an arm yet saves in total").not.toEqual([]);
});

it.each(INPUTS)("should never make balanced slower than none for input %i", (input) => {
  const none = timed("none", input);
  const balanced = timed("balanced", input);
  console.info(
    `input $${input.toString(16)}: none=${none} balanced=${balanced} size=${timed("size", input)} speed=${timed("speed", input)}`,
  );
  expect(balanced, `input $${input.toString(16)}: balanced against none`).toBeLessThanOrEqual(none);
});

it.each(MODE_CASES)(
  "should leave the records as the source writes them in %s for input %i",
  (mode, input) => {
    const result = observation(mode, input);
    const expected = expectedRecords(input);
    expect(result.left, "fill record").toEqual(expected.left);
    expect(result.right, "store record").toEqual(expected.right);
    expect(result.returnedStack, "return stack").toBe((result.entryStack + 2) & 0xff);
  },
);

it.each(MODE_CASES)(
  "should contain the %s measurement for input %i in any known bound",
  (mode, input) => {
    const measured = timed(mode, input);
    const known = bound(observation(mode, input).artifacts);
    if (known === null) return;
    expect(known[0]).toBeLessThanOrEqual(measured);
    expect(known[1]).toBeGreaterThanOrEqual(measured);
  },
);

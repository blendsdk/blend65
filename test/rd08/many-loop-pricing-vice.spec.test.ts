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
const MODES = ["none", "balanced"] as const;
/** Pre-run filler; the expectations below overwrite every byte the program stores. */
const SENTINEL = 0x11;
/** Placed arrays and their sizes in bytes. */
const REGIONS = {
  big: { start: 0x4000, bytes: 600 },
  small: { start: 0x4300, bytes: 32 },
  words: { start: 0x4400, bytes: 32 },
  lane: { start: 0x4500, bytes: 200 },
} as const;
type RegionName = keyof typeof REGIONS;

/**
 * Twelve counted loops with constant bounds, so every trip count and the whole
 * entry-to-return route are fixed: byte and word counters, unit and larger
 * steps, a count-down, fills through placed arrays and, in a called routine,
 * two fills through a borrowed array.
 * Keep this source identical to the host witness.
 */
const SOURCE = `module Game;
place(at: $4000) let big: byte[600];
place(at: $4300) let small: byte[32];
place(at: $4400) let words: word[16];
place(at: $4500) let lane: byte[200];
function fillBorrowed(cells: byte[200], value: byte): void {
  for (let i: byte = 0; i < 200; i += 1) { cells[i] = value; }
  for (let j: word = 0; j < 200; j += 2) { cells[j] = value + 1; }
}
function main(): void {
  asm_sei();
  for (let a: byte = 0; a < 32; a += 1) { small[a] = a; }
  for (let b: word = 0; b < 600; b += 1) { big[b] = 7; }
  for (let c: byte = 0; c < 16; c += 1) { words[c] = word(c) * 3; }
  for (let d: word = 0; d < 600; d += 3) { big[d] = 1; }
  for (let e: byte = 31; e > 0; e -= 1) { small[e] = small[e - 1]; }
  for (let f: byte = 0; f < 8; f += 1) { lane[f] = f + 1; }
  for (let g: word = 0; g < 512; g += 64) { big[g] = 2; }
  for (let h: byte = 0; h < 16; h += 2) { small[h] = 9; }
  for (let k: byte = 0; k < 10; k += 1) { lane[k + 100] = k; }
  for (let m: word = 100; m < 300; m += 1) { big[m] = 5; }
  fillBorrowed(lane, 3);
}
`;

/** Final array bytes, from running the twelve loops' source semantics in order. */
function expectedRegions(): Record<RegionName, Uint8Array> {
  const big = new Uint8Array(600);
  const small = new Uint8Array(32);
  const words = new Uint16Array(16);
  const lane = new Uint8Array(200);
  for (let a = 0; a < 32; a += 1) small[a] = a;
  big.fill(7);
  for (let c = 0; c < 16; c += 1) words[c] = c * 3;
  for (let d = 0; d < 600; d += 3) big[d] = 1;
  for (let e = 31; e > 0; e -= 1) small[e] = small[e - 1]!;
  for (let f = 0; f < 8; f += 1) lane[f] = f + 1;
  for (let g = 0; g < 512; g += 64) big[g] = 2;
  for (let h = 0; h < 16; h += 2) small[h] = 9;
  for (let k = 0; k < 10; k += 1) lane[k + 100] = k;
  for (let m = 100; m < 300; m += 1) big[m] = 5;
  lane.fill(3);
  for (let j = 0; j < 200; j += 2) lane[j] = 4;
  // Word elements are stored low byte first.
  const wordBytes = new Uint8Array(32);
  words.forEach((value, index) => wordBytes.set([value & 0xff, value >> 8], index * 2));
  return { big, small, words: wordBytes, lane };
}

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
/** One complete entry-to-return run of one mode's build. */
interface Observation {
  readonly artifacts: Artifacts;
  readonly measured: number;
  readonly regions: ReadonlyMap<RegionName, Uint8Array>;
  readonly entryStack: number;
  readonly returnedStack: number;
}
const observations = new Map<string, Observation>();
let calibrationMeasured: number | undefined;

// All emulator launches are serial; each assertion reuses a complete observation.
beforeAll(async () => {
  for (const mode of MODES) {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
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
        for (const { start, bytes } of Object.values(REGIONS))
          await monitor.writeMemory(start, new Uint8Array(bytes).fill(SENTINEL));
        const before = await clock(monitor);
        await stopAt(returnedTo);
        const measured = (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
        const regions = new Map<RegionName, Uint8Array>();
        for (const [name, { start, bytes }] of Object.entries(REGIONS) as [
          RegionName,
          (typeof REGIONS)[RegionName],
        ][])
          regions.set(name, await monitor.readMemory(start, start + bytes - 1));
        observations.set(mode, {
          artifacts,
          measured,
          regions,
          entryStack: entry.sp,
          returnedStack: (await monitor.readCpuRegisters()).sp,
        });
      });
    });
  }
}, 300_000);

/** Refuse to use a missing observation. */
function observation(mode: (typeof MODES)[number]): Observation {
  const result = observations.get(mode);
  if (result === undefined) throw new Error(`Missing ${mode} observation`);
  return result;
}

it("should calibrate the uninterrupted clock across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CLOCKS);
});

it.each(MODES)("should leave every array as the twelve loops write it in %s", (mode) => {
  const result = observation(mode);
  const expected = expectedRegions();
  for (const name of Object.keys(REGIONS) as RegionName[])
    expect(result.regions.get(name), name).toEqual(expected[name]);
  expect(result.returnedStack, "return stack").toBe((result.entryStack + 2) & 0xff);
});

it.each(MODES)("should measure the run inside the published known bound in %s", (mode) => {
  expect(calibrationMeasured, "independent clock calibration must pass").toBe(CALIBRATION_CLOCKS);
  const result = observation(mode);
  expect(result.measured).toBeGreaterThan(0);
  const paths = profileRecords(profileRecord(result.artifacts.costs.totals).pathCycles).filter(
    (path) => path.pathId === ENTRY_TO_RETURN,
  );
  expect(paths).toHaveLength(1);
  const cycles = profileRecord(paths[0]!.cycles);
  console.info(`${mode}: measured=${result.measured} bound=${JSON.stringify(cycles)}`);
  expect(cycles.kind, `${mode}: calibrated entry-to-return=${result.measured}`).toMatch(
    /^(exact|range)$/u,
  );
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  expect(minimum as number).toBeLessThanOrEqual(result.measured);
  expect(maximum as number).toBeGreaterThanOrEqual(result.measured);
});

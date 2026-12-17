import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import {
  libraryGlobalAddress,
  libraryStartup,
  withLibraryVice,
} from "../rd05/source-library-fixture.js";
import {
  CALIBRATION_CLOCKS,
  calibrateClock,
  clock,
  prepareClock,
  settleVideo,
} from "./calibrated-clock.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "balanced"] as const;
// Keep the source identical to the host frontier witness.
const SOURCE = `module Game;
let rows: byte[8] = [;0];
function work(): void {
  for (let i: word = 0; i < 8; i += 1) { rows[i] = 7; }
}
function main(): void { work(); }
`;
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
/** One complete run, timed only after independent calibration and video settling. */
interface Observation {
  readonly artifacts: Artifacts;
  readonly calibration: number;
  readonly measured: number;
  readonly rows: Uint8Array;
  readonly entryStack: number;
  readonly returnedStack: number;
}
const observations = new Map<string, Observation>();

// All emulator launches are sequential. No emulator is started by the host file.
beforeAll(async () => {
  for (const optimization of MODES) {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      const rows = libraryGlobalAddress(
        artifacts,
        SOURCE,
        "let rows: byte[8] = [;0];",
        8,
        "src/game.blend",
      );
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await prepareClock(monitor);
        const entry = libraryStartup(artifacts, "startup.entry");
        await settleVideo(monitor, stopAt, entry);
        const calibration = await calibrateClock(monitor, stopAt, entry);
        expect(calibration, "independent timer calibration must pass before measurement").toBe(
          CALIBRATION_CLOCKS,
        );
        const registers = await monitor.readCpuRegisters();
        const lowAddress = 0x100 + ((registers.sp + 1) & 0xff);
        const highAddress = 0x100 + ((registers.sp + 2) & 0xff);
        const low = await monitor.readMemory(lowAddress, lowAddress);
        const high = await monitor.readMemory(highAddress, highAddress);
        const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
        // Poison only the declared array, never adjacent compiler-owned storage.
        await monitor.writeMemory(rows, new Uint8Array(8).fill(0xa5));
        const before = await clock(monitor);
        await stopAt(returnedTo);
        observations.set(optimization, {
          artifacts,
          calibration,
          measured: (before - (await clock(monitor)) + 0x100000000) % 0x100000000,
          rows: await monitor.readMemory(rows, rows + 7),
          entryStack: registers.sp,
          returnedStack: (await monitor.readCpuRegisters()).sp,
        });
      });
    });
  }
}, 180_000);

/** Missing execution evidence fails closed rather than becoming a skipped runtime claim. */
function observation(mode: string): Observation {
  const result = observations.get(mode);
  if (result === undefined) throw new Error(`Missing ${mode} runtime observation`);
  expect(result.calibration).toBe(CALIBRATION_CLOCKS);
  return result;
}

it.each(MODES)("should fill exactly the declared eight rows with seven and return in %s", (mode) => {
  const result = observation(mode);
  // This expected memory comes from the source loop, not from another compiler mode.
  expect(result.rows).toEqual(new Uint8Array(8).fill(7));
  expect(result.returnedStack).toBe((result.entryStack + 2) & 0xff);
});

it.each(MODES)(
  "should contain calibrated entry-to-return clocks in the published bound in %s",
  (mode) => {
    const result = observation(mode);
    const paths = profileRecords(profileRecord(result.artifacts.costs.totals).pathCycles);
    expect(paths).toHaveLength(1);
    expect(paths[0]!.pathId).toBe("program.entry-to-return");
    const cycles = profileRecord(paths[0]!.cycles);
    expect(cycles.kind).toMatch(/^(exact|range)$/u);
    const low = cycles.kind === "exact" ? cycles.value : cycles.minimum;
    const high = cycles.kind === "exact" ? cycles.value : cycles.maximum;
    expect(typeof low).toBe("number");
    expect(typeof high).toBe("number");
    expect(low).toBeLessThanOrEqual(result.measured);
    expect(high).toBeGreaterThanOrEqual(result.measured);
  },
);

it("should replace none's program without increasing measured processor clocks", () => {
  const baseline = observation("none");
  const selected = observation("balanced");
  expect(selected.measured).toBeGreaterThan(0);
  expect(selected.measured).toBeLessThanOrEqual(baseline.measured);
  expect(selected.artifacts.prg).not.toEqual(baseline.artifacts.prg);
});

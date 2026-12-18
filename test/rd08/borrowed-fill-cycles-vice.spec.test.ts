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

/**
 * The two fills borrow arrays in placed and caller-local storage without copying.
 * Packed structs make each pair of guards adjacent to the borrowed array.
 * The control's second borrow has only one element; unchecked indexing writes
 * into its enclosing object's tail, which is physically disjoint from the counter.
 * Keep this source identical to the host witness.
 */
function source(control: boolean): string {
  return `module Game;
struct Guarded { before: byte; cells: byte[2000]; after: byte; }
place(at: $4000) let placed: Guarded;
${
  control
    ? `struct Small { before: byte; cells: byte[1]; tail: byte[1999]; after: byte; }
place(at: $6000) let unrelated: Small;`
    : ""
}
function fill(cells: byte[2000], value: byte${control ? ", other: byte[1]" : ""}): void {
  for (let i: word = 0; i < 2000; i += 1) {
    cells[i] = value;
    ${control ? "other[i] = 11;" : ""}
  }
}
function main(): void {
  asm_sei();
  let local: Guarded;
  placed.before = $A5;
  placed.after = $5A;
  local.before = $A5;
  local.after = $5A;
  ${control ? "unrelated.before = $A5; unrelated.after = $5A;" : ""}
  fill(placed.cells, 7${control ? ", unrelated.cells" : ""});
  fill(local.cells, 9${control ? ", unrelated.cells" : ""});
}
`;
}

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
type Mode = (typeof MODES)[number];

/** One complete entry-to-return measurement and independent memory observations. */
interface Observation {
  readonly artifacts: Artifacts;
  readonly measured: number;
  readonly entryStack: number;
  readonly returnedStack: number;
  readonly placed: Uint8Array;
  readonly local: Uint8Array;
  readonly unrelated?: Uint8Array;
}
const observations = new Map<string, Observation>();
let calibrationMeasured: number | undefined;

/** Resolve the caller's whole local object from source provenance and public availability. */
function localAddress(artifacts: Artifacts, text: string): number {
  const start = Buffer.byteLength(text.slice(0, text.indexOf("let local: Guarded;") + 4));
  const symbols = profileRecords(artifacts.debug.symbols);
  const sources = profileRecords(artifacts.debug.sources);
  const matches = symbols.flatMap((symbol, index) => {
    if (symbol.kind !== "local") return [];
    const origin = profileRecord(symbol.origin);
    if (origin.kind !== "source") return [];
    const span = profileRecord(origin.span);
    if (typeof span.sourceIndex !== "number") throw new TypeError("Missing source index");
    return sources[span.sourceIndex]?.path === "src/game.blend" &&
      typeof span.startByte === "number" &&
      typeof span.endByte === "number" &&
      span.startByte <= start &&
      span.endByte >= start + "local".length
      ? [index]
      : [];
  });
  expect(matches, "the caller-local guarded array must have source evidence").toHaveLength(1);
  expect(symbols[matches[0]!]!.byteWidth).toBe(2002);
  const addresses = new Set<number>();
  for (const location of profileRecords(artifacts.debug.locations)) {
    if (location.symbolIndex !== matches[0]) continue;
    const availability = profileRecord(location.availability);
    if (availability.kind !== "available" && availability.kind !== "split") continue;
    for (const piece of profileRecords(availability.pieces)) {
      if (piece.kind !== "memory") continue;
      const machine = profileRecord(piece.machine);
      if (typeof machine.start !== "number" || typeof machine.end !== "number")
        throw new TypeError("Local memory needs physical endpoints");
      for (let address = machine.start; address < machine.end; address += 1)
        addresses.add(address);
    }
  }
  const ordered = [...addresses].sort((a, b) => a - b);
  expect(ordered).toHaveLength(2002);
  expect(ordered).toEqual(Array.from({ length: 2002 }, (_, index) => ordered[0]! + index));
  return ordered[0]!;
}

// All emulator launches are serial; each assertion reuses a complete observation.
beforeAll(async () => {
  for (const mode of MODES) {
    for (const control of [false, true]) {
      const text = source(control);
      await withProfileProject(text, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        const local = localAddress(artifacts, text);
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await prepareClock(monitor);
          const entryAddress = libraryStartup(artifacts, "startup.entry");
          await settleVideo(monitor, stopAt, entryAddress);
          if (mode === "none" && !control)
            calibrationMeasured = await calibrateClock(monitor, stopAt, entryAddress);
          const entry = await monitor.readCpuRegisters();
          const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
          const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
          const low = await monitor.readMemory(lowAddress, lowAddress);
          const high = await monitor.readMemory(highAddress, highAddress);
          const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
          const before = await clock(monitor);
          await stopAt(returnedTo);
          const measured = (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
          observations.set(`${control}:${mode}`, {
            artifacts,
            measured,
            entryStack: entry.sp,
            returnedStack: (await monitor.readCpuRegisters()).sp,
            placed: await monitor.readMemory(0x4000, 0x47d1),
            local: await monitor.readMemory(local, local + 2001),
            ...(control ? { unrelated: await monitor.readMemory(0x6000, 0x67d1) } : {}),
          });
        });
      });
    }
  }
}, 240_000);

/** Refuse to use missing measurements or an uncalibrated timer. */
function observation(control: boolean, mode: Mode): Observation {
  expect(calibrationMeasured, "independent clock calibration must pass").toBe(CALIBRATION_CLOCKS);
  const result = observations.get(`${control}:${mode}`);
  if (result === undefined) throw new Error(`Missing control=${control}/${mode} observation`);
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

/** Expected contents come from the source assignments, not another compiler mode. */
function guarded(value: number): Uint8Array {
  const bytes = new Uint8Array(2002).fill(value);
  bytes[0] = 0xa5;
  bytes[2001] = 0x5a;
  return bytes;
}

it("should calibrate the uninterrupted clock across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CLOCKS);
});

it.each(MODES)("should match both borrowed-fill bound endpoints to calibrated VICE in %s", (mode) => {
  const result = observation(false, mode);
  const value = cycles(result);
  expect(value.kind, `${mode}: calibrated entry-to-return=${result.measured}`).toMatch(
    /^(exact|range)$/u,
  );
  const minimum = value.kind === "exact" ? value.value : value.minimum;
  const maximum = value.kind === "exact" ? value.value : value.maximum;
  expect(minimum).toBe(result.measured);
  expect(maximum).toBe(result.measured);
});

it.each(MODES)("should fill both caller arrays without touching their guards in %s", (mode) => {
  for (const control of [false, true]) {
    const result = observation(control, mode);
    expect(result.placed, `control=${control}: placed array and guards`).toEqual(guarded(7));
    expect(result.local, `control=${control}: local array and guards`).toEqual(guarded(9));
    expect(result.returnedStack).toBe((result.entryStack + 2) & 0xff);
    if (control) expect(result.unrelated).toEqual(guarded(11));
  }
});

it.each(MODES)("should contain control execution whenever its cycles are known in %s", (mode) => {
  const result = observation(true, mode);
  const value = cycles(result);
  // A sound analyser may prove the wider enclosing object and publish a bound.
  // It must not infer safety solely from the first borrowed store in the loop.
  if (value.kind === "unknown") return;
  expect(value.kind).toMatch(/^(exact|range)$/u);
  const minimum = value.kind === "exact" ? value.value : value.minimum;
  const maximum = value.kind === "exact" ? value.value : value.maximum;
  expect(Number.isSafeInteger(minimum)).toBe(true);
  expect(Number.isSafeInteger(maximum)).toBe(true);
  expect(minimum).toBeGreaterThan(0);
  expect(minimum).toBeLessThanOrEqual(result.measured);
  expect(maximum).toBeGreaterThanOrEqual(result.measured);
});

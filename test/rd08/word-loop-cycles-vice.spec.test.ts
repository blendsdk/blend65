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

const PROFILE = "c64-pal-prg-kernal-8580";
const PATH = "program.entry-to-return";
const MODES = ["none", "size", "balanced", "speed"] as const;
const CIA1_INTERRUPT_CONTROL = 0xdc0d;
const CIA2_INTERRUPT_CONTROL = 0xdd0d;
const CIA2_TIMER_A_LO = 0xdd04;
const CIA2_TIMER_A_HI = 0xdd05;
const CIA2_TIMER_B_LO = 0xdd06;
const CIA2_TIMER_B_HI = 0xdd07;
const CIA2_CONTROL_A = 0xdd0e;
const CIA2_CONTROL_B = 0xdd0f;
const VIC_CONTROL_1 = 0xd011;
const VIC_SPRITE_ENABLE = 0xd015;
const VIC_INTERRUPT_ENABLE = 0xd01a;
const WARMUP = 0xc200;
const CALIBRATION = 0xc400;
const CALIBRATION_STORE = 0xc300;
const INPUT = 0xc000;
// Keep all three source fixtures identical to the host evidence witnesses.
const SOURCE = `module Game;
place(at: $4000) let cells: byte[8000];
let value: byte;
function work(): void {
  for (let i: word = 0; i < 8000; i += 1) {
    value = 0;
    cells[i] = value;
  }
  for (let row: word = 0; row < 8000; row += 320) { cells[row] = 7; }
}
function main(): void { asm_sei(); work(); }
`;
const CONTROL = `module Game;
place(at: $4000) let cells: byte[8000];
function main(): void {
  asm_sei();
  let bound: word = peekw($C000);
  for (let i: word = 0; i < bound; i += 1) { cells[i] = 0; }
}
`;
const WRAPPING_CONTROL = `module Game;
place(at: $C100) let last: word;
function main(): void {
  let trips: word = 0;
  for (let w: word = 0; w < 65535; w += 320) {
    last = w;
    if (peek($C000) != 0) { return; }
    trips += 1;
    if (trips == 206) { return; }
  }
}
`;
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
type Mode = (typeof MODES)[number];
type StopAt = (address: number) => Promise<void>;
/** One calibrated, complete entry-to-return observation. */
interface Observation {
  readonly artifacts: Artifacts;
  readonly measured: number;
  readonly entryStack: number;
  readonly returnedStack: number;
  readonly memory: Uint8Array;
}
const observations = new Map<string, Observation>();
let calibrationMeasured: number | undefined;

/** Read the stopped, free-running 32-bit down-counter; monitor reads add no emulated clocks. */
async function clock(monitor: ViceMonitor): Promise<number> {
  const bytes = await monitor.readIo(CIA2_TIMER_A_LO, CIA2_TIMER_B_HI);
  return bytes[0]! + bytes[1]! * 0x100 + bytes[2]! * 0x10000 + bytes[3]! * 0x1000000;
}
/** Configure once, before warmup; never reload or restart at a measurement endpoint. */
async function prepareClock(monitor: ViceMonitor): Promise<void> {
  // Bit 7 clear selects mask clearing; bits 0..4 clear all five CIA interrupt enables.
  await monitor.writeIo(CIA1_INTERRUPT_CONTROL, Uint8Array.of(0x1f));
  await monitor.writeIo(CIA2_INTERRUPT_CONTROL, Uint8Array.of(0x1f));
  await monitor.writeIo(VIC_INTERRUPT_ENABLE, Uint8Array.of(0)); // Disable every VIC interrupt.
  // DEN=0, bitmap/extended modes=0, 25-row select=1, Y-scroll=3, raster IRQ high bit=0.
  await monitor.writeIo(VIC_CONTROL_1, Uint8Array.of(0x0b));
  await monitor.writeIo(VIC_SPRITE_ENABLE, Uint8Array.of(0)); // All eight sprite-enable bits clear.
  await monitor.writeIo(CIA2_CONTROL_A, Uint8Array.of(0)); // Stop A; all mode bits clear.
  await monitor.writeIo(CIA2_CONTROL_B, Uint8Array.of(0)); // Stop B; all mode bits clear.
  for (const register of [CIA2_TIMER_A_LO, CIA2_TIMER_A_HI, CIA2_TIMER_B_LO, CIA2_TIMER_B_HI])
    await monitor.writeIo(register, Uint8Array.of(0xff)); // Full 16-bit reload value for each timer.
  // B: bits 6:5=10 count A underflows; bit 4 force-loads; bit 0 starts; continuous mode.
  await monitor.writeIo(CIA2_CONTROL_B, Uint8Array.of(0x51));
  // A: bit 5=0 selects PHI2; bit 4 force-loads; bit 0 starts; continuous mode.
  await monitor.writeIo(CIA2_CONTROL_A, Uint8Array.of(0x11));
}
/**
 * Wait for raster bit 8 to be low, then high, then low again. On PAL this
 * reaches a frame boundary after line 256, not merely either low-byte zero
 * at lines 0 and 256. DMA is disabled and timer pipelines settle before entry.
 * The trampoline preserves real CPU flags/registers and is outside measurement.
 */
async function settle(monitor: ViceMonitor, stopAt: StopAt, entry: number): Promise<void> {
  const registers = await monitor.readCpuRegisters();
  const original = await monitor.readMemory(entry, entry + 2);
  const code = Uint8Array.from(
    [
      [0x08, 0x48, 0x8a, 0x48, 0x98, 0x48], // PHP/PHA/TXA/PHA/TYA/PHA.
      [0xad, VIC_CONTROL_1 & 0xff, VIC_CONTROL_1 >> 8, 0x30, 0xfb], // LDA; BMI: wait low.
      [0xad, VIC_CONTROL_1 & 0xff, VIC_CONTROL_1 >> 8, 0x10, 0xfb], // LDA; BPL: wait high.
      [0xad, VIC_CONTROL_1 & 0xff, VIC_CONTROL_1 >> 8, 0x30, 0xfb], // LDA; BMI: wait low.
      [0x68, 0xa8, 0x68, 0xaa, 0x68, 0x28, 0x4c, entry & 0xff, entry >> 8],
    ].flat(),
  );
  const scratch = await monitor.readMemory(WARMUP, WARMUP + code.length - 1);
  try {
    await monitor.writeMemory(WARMUP, code);
    await monitor.writeMemory(entry, Uint8Array.of(0x4c, WARMUP & 0xff, WARMUP >> 8));
    await stopAt(WARMUP + 21); // Before restoring saved P, A, X and Y.
    await monitor.writeMemory(entry, original);
    await stopAt(entry);
    const restored = await monitor.readCpuRegisters();
    // Bits 4 and 5 describe pushed status, not persistent processor flags.
    expect({ ...restored, p: restored.p & 0xcf }).toEqual({ ...registers, p: registers.p & 0xcf });
  } finally {
    await monitor.writeMemory(entry, original);
    await monitor.writeMemory(WARMUP, scratch);
  }
}
/**
 * NMOS timing: save PHP/PHA/TXA/PHA/TYA/PHA = 16; LDX = 2.
 * Each of 256 outer trips: LDY=2; 256*(NOP=2,LDA #=2,STA abs=4,DEY=2)
 * plus 255 taken BNEs at 3 and one at 2; DEX=2. Outer BNEs cost 255*3+2.
 * Restore PLA/TAY/PLA/TAX/PLA/PLP/JMP = 23. Both branches stay in page $C4.
 * Total = 16+2+256*(2+256*10+255*3+2+2)+(255*3+2)+23 = 853544.
 * This crosses at least thirteen 65536-clock timer-A rollovers without a correction constant.
 */
const CALIBRATION_CYCLES = 853_544;
/** Execute independently hand-counted code, preserving its scratch bytes and the program entry. */
async function calibrate(monitor: ViceMonitor, stopAt: StopAt, entry: number): Promise<number> {
  const code = Uint8Array.from(
    [
      [0x08, 0x48, 0x8a, 0x48, 0x98, 0x48, 0xa2, 0x00, 0xa0, 0x00],
      [0xea, 0xa9, 0x5a, 0x8d, CALIBRATION_STORE & 0xff, CALIBRATION_STORE >> 8],
      [0x88, 0xd0, 0xf7, 0xca, 0xd0, 0xf2],
      [0x68, 0xa8, 0x68, 0xaa, 0x68, 0x28, 0x4c, entry & 0xff, entry >> 8],
    ].flat(),
  );
  const original = await monitor.readMemory(entry, entry + 2);
  const scratch = await monitor.readMemory(CALIBRATION, CALIBRATION + code.length - 1);
  const stored = await monitor.readMemory(CALIBRATION_STORE, CALIBRATION_STORE);
  try {
    await monitor.writeMemory(CALIBRATION, code);
    await monitor.writeMemory(entry, Uint8Array.of(0x4c, CALIBRATION & 0xff, CALIBRATION >> 8));
    await stopAt(CALIBRATION); // Exclude the redirecting JMP from the timing.
    await monitor.writeMemory(entry, original);
    const before = await clock(monitor);
    await stopAt(entry);
    return (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
  } finally {
    await monitor.writeMemory(entry, original);
    await monitor.writeMemory(CALIBRATION, scratch);
    await monitor.writeMemory(CALIBRATION_STORE, stored);
  }
}
// All emulator launches belong to this one serial setup; assertions reuse observations.
beforeAll(async () => {
  for (const mode of MODES) {
    for (const [kind, source] of [
      ["counted", SOURCE],
      ["runtime", CONTROL],
      ["wrapping", WRAPPING_CONTROL],
    ] as const) {
      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await prepareClock(monitor);
          const entryAddress = libraryStartup(artifacts, "startup.entry");
          await settle(monitor, stopAt, entryAddress);
          if (kind === "counted" && mode === "none")
            calibrationMeasured = await calibrate(monitor, stopAt, entryAddress);
          const entry = await monitor.readCpuRegisters();
          const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
          const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
          const low = await monitor.readMemory(lowAddress, lowAddress);
          const high = await monitor.readMemory(highAddress, highAddress);
          const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
          await monitor.writeMemory(
            INPUT,
            kind === "runtime" ? Uint8Array.of(1, 2) : Uint8Array.of(0, 0),
          );
          const start = kind === "wrapping" ? 0xc0ff : 0x3fff;
          const size = kind === "wrapping" ? 4 : 8002;
          await monitor.writeMemory(start, new Uint8Array(size).fill(0xa5));
          const before = await clock(monitor);
          await stopAt(returnedTo);
          observations.set(`${kind}:${mode}`, {
            artifacts,
            measured: (before - (await clock(monitor)) + 0x100000000) % 0x100000000,
            entryStack: entry.sp,
            returnedStack: (await monitor.readCpuRegisters()).sp,
            memory: await monitor.readMemory(start, start + size - 1),
          });
        });
      });
    }
  }
}, 180_000);
/** Fail closed on missing measurements or an uncalibrated timer. */
function observation(kind: string, mode: Mode): Observation {
  expect(calibrationMeasured, "independent timer calibration must pass first").toBe(
    CALIBRATION_CYCLES,
  );
  const result = observations.get(`${kind}:${mode}`);
  if (result === undefined) throw new Error(`Missing ${kind}:${mode} observation`);
  return result;
}
/** Reconcile the public final entry with its cost vector. */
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
it("should calibrate free-running chained CIA timers across timer-A rollovers", () => {
  expect(calibrationMeasured).toBe(CALIBRATION_CYCLES);
  console.info(`calibration: measured=${calibrationMeasured}, expected=${CALIBRATION_CYCLES}`);
});
it.each(MODES)(
  "should report exact counted-program clocks equal to calibrated VICE in %s",
  (mode) => {
    const result = observation("counted", mode);
    const value = cycles(result);
    expect(
      value.kind,
      `${mode}: deterministic ${PATH} must be exact; calibrated VICE measured ${result.measured} cycles`,
    ).toBe("exact");
    expect(value.value).toBe(result.measured);
  },
);
it.each(MODES)("should preserve the array, guards and return stack in %s", (mode) => {
  const result = observation("counted", mode);
  const expected = new Uint8Array(8002);
  expected[0] = expected[8001] = 0xa5;
  for (let row = 0; row < 8000; row += 320) expected[row + 1] = 7;
  expect(result.memory).toEqual(expected);
  expect(result.returnedStack).toBe((result.entryStack + 2) & 0xff);
});
it.each(MODES)("should keep runtime and wrapping control bounds sound in %s", (mode) => {
  for (const kind of ["runtime", "wrapping"]) {
    const result = observation(kind, mode);
    const value = cycles(result);
    if (value.kind !== "unknown") {
      expect(value.kind).toMatch(/^(exact|range)$/u);
      expect(value.kind === "exact" ? value.value : value.minimum).toBeLessThanOrEqual(
        result.measured,
      );
      expect(value.kind === "exact" ? value.value : value.maximum).toBeGreaterThanOrEqual(
        result.measured,
      );
    }
    const expected =
      kind === "wrapping" ? Uint8Array.of(0xa5, 64, 0, 0xa5) : new Uint8Array(8002).fill(0xa5);
    if (kind === "runtime") expected.fill(0, 1, 514); // Injected bound 513 clears exactly indices 0..512.
    expect(result.memory).toEqual(expected);
    expect(result.returnedStack).toBe((result.entryStack + 2) & 0xff);
  }
});
it("should not regress speed or balanced measured clocks, or balanced bytes/resources", () => {
  const original = observation("counted", "none");
  const balanced = observation("counted", "balanced");
  expect(observation("counted", "speed").measured).toBeLessThanOrEqual(original.measured);
  expect(balanced.measured).toBeLessThanOrEqual(original.measured);
  expect(balanced.artifacts.prg.length).toBeLessThanOrEqual(original.artifacts.prg.length);
  const baseline = profileRecords(profileRecord(original.artifacts.costs.totals).resources);
  const selected = profileRecords(profileRecord(balanced.artifacts.costs.totals).resources);
  for (const resource of baseline) {
    if (typeof resource.value !== "number" || !Number.isSafeInteger(resource.value))
      throw new TypeError("Invalid baseline scarce-resource value");
    const matches = selected.filter((row) => row.kind === resource.kind && row.id === resource.id);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.value).toBeLessThanOrEqual(resource.value);
  }
});

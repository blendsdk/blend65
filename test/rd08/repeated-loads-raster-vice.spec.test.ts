import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * Integration evidence on the emulated machine, not the timing limit: the
 * exact per-phase write times are checked on the 6502 model by a host
 * test. Each program here waits for raster line 249 and marks it, then
 * waits for line 251 and writes four colours with two repeated constants.
 * Built for `size` or `speed`, the colours must be written in the source's
 * order with its values, and no colour write may come later after the read
 * that ends the second wait than it does in the `none` build.
 *
 * Both lines lie in the lower border, below the last line on which the
 * VIC-II steals cycles for character data, and no sprite is shown, so the
 * time from the read to each write depends only on the code.
 *
 * Time is read from CIA 1 timer A, which the KERNAL keeps counting down
 * once per clock for its interrupt. The machine is stopped after the read
 * of $D012 and after each colour write, and the timer is read while the
 * machine stands still; the difference counts the clocks between the ends
 * of the two instructions. Measuring starts only after the program has
 * reached `main`, because the KERNAL's reset writes the same VIC
 * registers. A sample in which the timer was reloaded, or which took far
 * longer than the code can, contains a KERNAL interrupt and is left out;
 * the smallest of three clean samples counts. Only a few frames and
 * alignments are sampled, so this is a comparison, not a full sweep.
 *
 * A second test runs a decimal addition whose result is tested for zero
 * right after it. On the 6510 the zero flag after a decimal addition
 * follows the binary sum, so the test must not reuse it. The 6502 model
 * used by host tests refuses decimal arithmetic, so this check runs here.
 */

const PROFILE = "c64-pal-prg-kernal-6581";

const MARKER = 0xd022;
const RASTER = 0xd012;
const TIMER = 0xdc04;
const COLOURS = [
  [0xd020, 6],
  [0xd027, 1],
  [0xd021, 6],
  [0xd028, 1],
] as const;

/** Clocks a clean sample may take from the read to the last write; an interrupt takes far more. */
const LONGEST_CLEAN_SAMPLE = 500;
const CLEAN_SAMPLES = 3;

const COLOUR_WRITES = COLOURS.map(
  ([address, value]) => `    poke($${address.toString(16).toUpperCase()}, ${value});`,
).join("\n");

const SHORT_WAIT = {
  name: "a wait with the read in the loop",
  source: `module Game;
function main(): void {
  while (true) {
    while (peek($D012) != 249) {}
    poke($D022, 0);
    while (peek($D012) != 251) {}
${COLOUR_WRITES}
  }
}`,
};

const SEPARATED_WAIT = {
  name: "a wait with the read in a function that returns the line",
  source: `module Game;
function rasterLine(): byte {
  return peek($D012);
}
function main(): void {
  while (true) {
    while (rasterLine() != 249) {}
    poke($D022, 0);
    while (rasterLine() != 251) {}
${COLOUR_WRITES}
  }
}`,
};

type Mode = "none" | "size" | "speed";

/** The entry address of `main`, from the published debug symbols. */
function mainEntry(debug: Record<string, unknown>): number {
  const locations = profileRecords(debug.locations);
  for (const symbol of profileRecords(debug.symbols)) {
    if (symbol.kind !== "function" || symbol.qualifiedName !== "src/game.blend::Game.main")
      continue;
    const indexes: unknown = symbol.locationIndexes;
    if (!Array.isArray(indexes) || indexes.length !== 1) break;
    const location = locations[Number(indexes[0])];
    if (location === undefined) break;
    const availability = profileRecord(location.availability);
    const bytes = availability.bytesHex;
    if (availability.kind !== "constant" || typeof bytes !== "string") break;
    if (!/^[0-9a-f]{4}$/u.test(bytes)) break;
    return Number.parseInt(bytes.slice(0, 2), 16) | (Number.parseInt(bytes.slice(2), 16) << 8);
  }
  throw new TypeError("main has no constant entry address");
}

/**
 * Build in `mode`, check the build's machine, run it in VICE and stop when
 * `main` starts, before handing the stopped machine to `inspect`.
 */
async function runBuild(
  source: string,
  mode: Mode,
  inspect: (monitor: ViceMonitor) => Promise<void>,
): Promise<void> {
  await withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const { memory, debug } = await readProfileArtifacts(built);
    expect(memory.profileId, `the ${mode} build is for ${PROFILE}`).toBe(PROFILE);
    const entry = mainEntry(debug);
    const started = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
    );
    if ("kind" in started) throw new Error(started.reason);
    try {
      const monitor = started.monitor;
      const start = await monitor.setExecuteCheckpoint(entry);
      try {
        expect(await nextStop(monitor), `the ${mode} build reaches main`).toContain(start);
      } finally {
        await monitor.deleteCheckpoint(start);
      }
      await inspect(monitor);
    } finally {
      await stopVice(started);
    }
  });
}

/** Resume and wait for the next stop; return the checkpoints it hit. */
async function nextStop(monitor: ViceMonitor): Promise<readonly number[]> {
  monitor.takeCheckpointHits();
  const stopped = monitor.waitForStop();
  await monitor.resume();
  await stopped;
  return monitor.takeCheckpointHits();
}

async function readTimer(monitor: ViceMonitor): Promise<number> {
  const [low = 0, high = 0] = await monitor.readIo(TIMER, TIMER + 1);
  return low | (high << 8);
}

/**
 * Clocks from the read that ends the wait to each colour write, in write
 * order, for one frame; `undefined` when the frame contained an interrupt.
 */
async function sampleFrame(monitor: ViceMonitor): Promise<number[] | undefined> {
  const marker = await monitor.setStoreCheckpoint(MARKER);
  try {
    let hits: readonly number[] = [];
    for (let stop = 0; stop < 16 && !hits.includes(marker); stop += 1)
      hits = await nextStop(monitor);
    expect(hits, "the program marks line 249").toContain(marker);
  } finally {
    await monitor.deleteCheckpoint(marker);
  }

  const raster = await monitor.setLoadCheckpoint(RASTER);
  const writes: number[] = [];
  try {
    for (const [address] of COLOURS) writes.push(await monitor.setStoreCheckpoint(address));
    let lastRead: number | undefined;
    const written: { address: number; value: number; timer: number }[] = [];
    for (let stop = 0; written.length < COLOURS.length; stop += 1) {
      // One frame holds about 2,200 reads of a short wait loop; allow several frames.
      if (stop >= 20_000) throw new Error("the colour writes did not follow the wait");
      const hits = await nextStop(monitor);
      const timer = await readTimer(monitor);
      if (hits.includes(raster) && written.length === 0) lastRead = timer;
      const index = writes.findIndex((checkpoint) => hits.includes(checkpoint));
      const colour = COLOURS[index];
      if (colour === undefined) continue;
      const [value = 0] = await monitor.readIo(colour[0], colour[0]);
      written.push({ address: colour[0], value: value & 0x0f, timer });
    }
    expect(
      written.map(({ address, value }) => `$${address.toString(16)}=${value}`),
      "the colour writes keep the source's order and values",
    ).toEqual(COLOURS.map(([address, value]) => `$${address.toString(16)}=${value}`));
    if (lastRead === undefined) throw new Error("no read of $D012 came before the colour writes");
    const start = lastRead;
    // The timer counts down; a later value above an earlier one means it was reloaded.
    if (written.some(({ timer }) => timer > start)) return undefined;
    const clocks = written.map(({ timer }) => start - timer);
    if ((clocks.at(-1) ?? 0) > LONGEST_CLEAN_SAMPLE) return undefined;
    return clocks;
  } finally {
    await monitor.deleteCheckpoint(raster);
    for (const checkpoint of writes) await monitor.deleteCheckpoint(checkpoint);
  }
}

/** The smallest clocks per write over three clean frames. */
async function measure(source: string, mode: Mode): Promise<number[]> {
  const samples: number[][] = [];
  await runBuild(source, mode, async (monitor) => {
    for (let frame = 0; frame < 12 && samples.length < CLEAN_SAMPLES; frame += 1) {
      const sample = await sampleFrame(monitor);
      if (sample !== undefined) samples.push(sample);
    }
  });
  expect(samples.length, `${mode}: clean frames`).toBe(CLEAN_SAMPLES);
  const clocks = COLOURS.map((_, index) =>
    Math.min(...samples.map((sample) => sample[index] ?? Infinity)),
  );
  // Every write takes clocks after the read and after the write before it, so a
  // timer that stands still cannot pass.
  clocks.forEach((value, index) =>
    expect(value, `${mode}: write ${index + 1} comes after the one before it`).toBeGreaterThan(
      index === 0 ? 0 : (clocks[index - 1] ?? 0),
    ),
  );
  return clocks;
}

describe.sequential("repeated loads after a raster wait on a PAL C64 in VICE", () => {
  for (const program of [SHORT_WAIT, SEPARATED_WAIT])
    it(`should write no colour later after ${program.name} than the none build`, async () => {
      const none = await measure(program.source, "none");
      for (const mode of ["size", "speed"] as const) {
        const optimized = await measure(program.source, mode);
        expect(
          optimized.map((clocks, index) => Math.max(0, clocks - (none[index] ?? 0))),
          `${program.name} in ${mode}: clocks later than none per write (none ${none.join(", ")}; ${mode} ${optimized.join(", ")})`,
        ).toEqual(COLOURS.map(() => 0));
      }
    }, 600_000);

  it.each(["size", "speed"] as const)(
    "should test a decimal sum for zero by its value, not by the flag of the addition, in %s",
    async (mode) => {
      const source = `module Game;
function main(): void {
  let first: byte = bcd_add(peek($C010), 1);
  if (first == 0) {
    poke($C001, 1);
  } else {
    poke($C001, 2);
  }
  let second: byte = bcd_add(peek($C011), 1);
  if (second == 0) {
    poke($C003, 1);
  } else {
    poke($C003, 2);
  }
  poke($C000, first);
  poke($C002, second);
  poke($C004, 1);
  while (true) {}
}`;
      await runBuild(source, mode, async (monitor) => {
        // $99 + 1 is $00 in decimal although the binary sum $9A is not zero; $41 + 1 is $42.
        await monitor.writeMemory(0xc000, Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0xff));
        await monitor.writeMemory(0xc010, Uint8Array.of(0x99, 0x41));
        const done = await monitor.setStoreCheckpoint(0xc004);
        try {
          let hits: readonly number[] = [];
          for (let stop = 0; stop < 16 && !hits.includes(done); stop += 1)
            hits = await nextStop(monitor);
          expect(hits, `${mode}: the program finished`).toContain(done);
          expect(await monitor.readMemory(0xc000, 0xc003), `${mode}: sums and branches`).toEqual(
            Uint8Array.of(0x00, 1, 0x42, 2),
          );
        } finally {
          await monitor.deleteCheckpoint(done);
        }
      });
    },
    180_000,
  );
});

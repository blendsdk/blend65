import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runPrg } from "../../packages/compiler/test-support/mos6502-model.js";
import { cachedBuildProject } from "../build-cache.js";

/**
 * A game gets slower when its work between two waits for the raster beam grows. The compiler does
 * not know how long such a wait takes, so its own cost comparison cannot notice that. This test
 * builds two games, runs them in a 6502 model and adds up the clocks between the waits.
 *
 * The numbers below are upper limits: a faster build passes, and then they can be lowered. They
 * are the CPU's own clocks, without the KERNAL interrupt and without clocks taken by the VIC-II.
 */

/** The start-up code follows the BASIC `SYS 2061` line of every C64 program. */
const ENTRY = 0x080d;
const LINE = 63;
const LINES = 312;
/** Nothing pressed, each direction, fire, and fire with left or right; pressed is 0. */
const JOYSTICK = [0x7f, 0x7e, 0x7d, 0x7b, 0x77, 0x6f, 0x6b, 0x67] as const;

/** Lend a copy of one example, so that nothing is written beside the original. */
async function withProject<Result>(game: string, use: (project: string) => Promise<Result>) {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "frame-work-"));
  try {
    const example = new URL(`../../examples/${game}/`, import.meta.url);
    for (const part of game === "boing-ball" ? ["src", "assets"] : ["src"])
      await cp(new URL(part, example), join(root, part), { recursive: true });
    await cp(new URL("blend65.json", example), join(root, "blend65.json"));
    return await use(join(root, "blend65.json"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Build one example, or take the same build from the shared cache. */
function build(game: string, optimization: "size" | "speed"): Promise<Uint8Array> {
  return withProject(game, async (project) => {
    const built = await cachedBuildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return readFile(join(built.generation.directory, built.generation.primaryArtifact));
  });
}

/** Clocks from the raster read that ends one wait to the first raster read of the next. */
function frameWork(prg: Uint8Array, videoFrames: number): number[] {
  const work: number[] = [];
  let input = 1;
  let previous = 0;
  const read = (address: number, clock: number) => {
    const line = Math.floor(clock / LINE) % LINES;
    if (address === 0xdc00) {
      input = (input * 75) % 65537;
      return JOYSTICK[input % JOYSTICK.length];
    }
    if (address === 0xd011) return 0x1b | ((line >> 8) << 7);
    if (address !== 0xd012) return undefined;
    // Inside a wait the next read follows within a few instructions.
    if (previous > 0 && clock - previous > 100) work.push(clock - previous);
    previous = clock;
    return line & 0xff;
  };
  runPrg(prg, ENTRY, {}, Infinity, { until: videoFrames * LINE * LINES, read });
  return work;
}

describe("the work of a game between two waits for the raster beam", () => {
  // Per game: video frames per update, clocks of the longest update, clocks of 270 updates.
  it.each([
    ["ledge-room", "size", 4, 378, 86_558],
    ["ledge-room", "speed", 4, 378, 86_558],
    ["boing-ball", "size", 1, 468, 93_853],
    ["boing-ball", "speed", 1, 468, 93_853],
  ] as const)(
    "%s in %s stays within its limits",
    async (game, optimization, videoFrames, longest, total) => {
      const work = frameWork(await build(game, optimization), videoFrames * 275).slice(0, 270);
      expect(work).toHaveLength(270);
      // Both count: many frames can get slower while the longest one stays the same.
      const sum = work.reduce((clocks, frame) => clocks + frame, 0);
      expect.soft(Math.max(...work), "clocks of the longest frame").toBeLessThanOrEqual(longest);
      expect.soft(sum, "clocks of all frames").toBeLessThanOrEqual(total);
    },
    180_000,
  );
});

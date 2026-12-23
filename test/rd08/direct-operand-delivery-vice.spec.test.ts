import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

/**
 * Values delivered to callees when arguments are built from plain variables,
 * constants and volatile reads. Arguments are evaluated left to right, so a
 * later argument whose call changes an earlier argument's source must not
 * change the value already computed for that earlier argument, even when
 * that later call enters the same function. A shift whose count is a
 * volatile read uses the count read once.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;

/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;

/** Each call in `main` publishes its arguments through a callee that logs them. */
const DELIVERY = `module Game;
place(at: $C120) let log: word[10];
place(at: $C140) let count: byte = 0;
let left: word = peekw($C000);
let right: word = peekw($C002);
let small: byte = peek($C004);
function sink(value: word): void { log[count] = value; count += 1; }
function pair(first: word, second: word): void {
  log[count] = first;
  log[count + 1] = second;
  count += 2;
}
function bump(): word { left += 1; return left + 5; }
function main(): void {
  sink(left + right);
  sink(left + 1000);
  sink(left + small);
  pair(left + right, right + 7);
  sink(peekw($C006) + peekw($C008));
  sink(word(peek($D012)) + left);
  pair(left + right, bump());
}`;

/**
 * A later argument that calls the same function, directly, through another
 * function, or nested three deep. Each call has its own parameter values: the
 * first argument of an outer call is already computed when the inner call
 * runs, and that inner call must not replace it.
 */
const SAME_CALLEE = `module Game;
place(at: $C150) let results: word[3];
let x: word = peekw($C000);
let y: word = peekw($C002);
let a: word = peekw($C004);
let b: word = peekw($C006);
let c: word = peekw($C008);
let d: word = peekw($C00A);
function add(first: word, second: word): word { return first + second; }
function viaAdd(value: word): word { return add(value, 100); }
function main(): void {
  results[0] = add(x + y, add(1, 2));
  results[1] = add(x + y, viaAdd(3));
  results[2] = add(a, add(b, add(c, d)));
}`;

/** A shift whose count is a volatile read, between two other volatile copies. */
const SHIFT = `module Game;
let value: byte = peek($C000);
function main(): void {
  poke($C100, peek($C102));
  poke($C10A, value << peek($C101));
  poke($C103, peek($C104));
}`;

/**
 * Inputs written before startup. Each low-byte sum carries into its high
 * byte, so a lost or misplaced carry changes the logged value.
 */
const LEFT = 0x1234;
const RIGHT = 0x0ff0;
const SMALL = 0xe0;
const FIRST_VOLATILE = 0x80f0;
const SECOND_VOLATILE = 0x0320;

/**
 * Same-callee inputs. Every operand sets bits no other operand sets, so an
 * outer first argument replaced by any inner argument changes the result:
 * with `x + y` lost to the inner `1`, the first sum would be 1 + 3 = 4.
 */
const A = 0x4000;
const B = 0x0300;
const C = 0x0050;
const D = 0x0007;

/** Write a little-endian word as two bytes. */
function word(value: number): number[] {
  return [value & 0xff, value >>> 8];
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const stopped = monitor.waitForStop(30_000);
    await monitor.resume();
    expect(await stopped).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/**
 * Build one program, run it to its return to BASIC after writing `inputs`
 * at its first instruction, and hand the stopped machine to `inspect`.
 */
async function run(
  source: string,
  mode: (typeof MODES)[number],
  inputs: readonly (readonly [number, readonly number[]])[],
  inspect: (
    monitor: ViceMonitor,
    artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>,
  ) => Promise<void>,
): Promise<void> {
  await withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    const { monitor } = runtime;
    try {
      await stopAt(monitor, PROGRAM_ENTRY);
      for (const [address, bytes] of inputs)
        await monitor.writeMemory(address, Uint8Array.from(bytes));
      await stopAt(monitor, BASIC_SYS_RETURN);
      await inspect(monitor, artifacts);
    } finally {
      await stopVice(runtime);
    }
  });
}

/** Read a little-endian word from the stopped machine. */
async function readWord(monitor: ViceMonitor, address: number): Promise<number> {
  const bytes = await monitor.readMemory(address, address + 1);
  return bytes[0]! | (bytes[1]! << 8);
}

describe.sequential("direct operand values in PAL 6581 VICE", () => {
  it.each(MODES)("should deliver every argument value in %s", async (mode) => {
    await run(
      DELIVERY,
      mode,
      [
        [0xc000, [...word(LEFT), ...word(RIGHT), SMALL, 0, ...word(FIRST_VOLATILE)]],
        [0xc008, word(SECOND_VOLATILE)],
      ],
      async (monitor, artifacts) => {
        expect([...(await monitor.readMemory(0xc140, 0xc140))], "calls logged").toEqual([9]);
        const logged: number[] = [];
        for (let index = 0; index < 9; index += 1)
          logged.push(await readWord(monitor, 0xc120 + index * 2));
        const raster = logged[6]! - LEFT;
        expect(raster, "a raster line byte plus left").toBeGreaterThanOrEqual(0);
        expect(raster, "a raster line byte plus left").toBeLessThanOrEqual(0xff);
        expect(logged.map((value, index) => (index === 6 ? "raster" : value))).toEqual([
          (LEFT + RIGHT) & 0xffff,
          (LEFT + 1000) & 0xffff,
          (LEFT + SMALL) & 0xffff,
          (LEFT + RIGHT) & 0xffff,
          (RIGHT + 7) & 0xffff,
          (FIRST_VOLATILE + SECOND_VOLATILE) & 0xffff,
          "raster",
          // The first argument is computed before bump() changes left.
          (LEFT + RIGHT) & 0xffff,
          (LEFT + 1 + 5) & 0xffff,
        ]);
        expect(
          await readWord(
            monitor,
            libraryGlobalAddress(
              artifacts,
              DELIVERY,
              "let left: word = peekw($C000);",
              2,
              "src/game.blend",
            ),
          ),
        ).toBe(LEFT + 1);
      },
    );
  });

  it.each(MODES)(
    "should keep each call's own arguments when a later one calls the same function in %s",
    async (mode) => {
      await run(
        SAME_CALLEE,
        mode,
        [
          [0xc000, [...word(LEFT), ...word(RIGHT), ...word(A), ...word(B), ...word(C), ...word(D)]],
          [0xc150, [0xee, 0xee, 0xee, 0xee, 0xee, 0xee]],
        ],
        async (monitor) => {
          const results: number[] = [];
          for (let index = 0; index < 3; index += 1)
            results.push(await readWord(monitor, 0xc150 + index * 2));
          expect(results).toEqual([
            (LEFT + RIGHT + 1 + 2) & 0xffff,
            (LEFT + RIGHT + 3 + 100) & 0xffff,
            (A + B + C + D) & 0xffff,
          ]);
        },
      );
    },
  );

  describe.each([
    [0, 0x0b],
    [3, 0x58],
    [9, 0x00],
  ])("a volatile shift count of %s", (count, expected) => {
    it.each(MODES)("should shift by the count read once in %s", async (mode) => {
      await run(
        SHIFT,
        mode,
        [
          [0xc000, [0x0b]],
          [0xc100, [0, count, 0x5a, 0, 0xa5]],
          [0xc10a, [0xee]],
        ],
        async (monitor) => {
          expect([...(await monitor.readMemory(0xc100, 0xc104))]).toEqual([
            0x5a,
            count,
            0x5a,
            0xa5,
            0xa5,
          ]);
          expect([...(await monitor.readMemory(0xc10a, 0xc10a))]).toEqual([expected]);
        },
      );
    });
  });
});

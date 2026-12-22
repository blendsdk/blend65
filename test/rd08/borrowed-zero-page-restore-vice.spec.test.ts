import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { libraryEntry } from "../rd05/source-library-fixture.js";

/**
 * A program that returns to BASIC may borrow BASIC's zero page for its own
 * variables. It must see the initial values it declared, and when `main`
 * returns, every borrowed byte must again hold what the caller had there.
 * The sizes cover a small array, the sizes around 128 bytes where an 8-bit
 * index changes sign, and the largest array the profile allows at `$03`
 * (`$03`-`$8F`, which ends at the last address of the profile's
 * `$02`-`$8F` zero-page range).
 *
 * Two ordinary programs read the array. One publishes what it read with
 * `poke`; the other stores it into a placed result array. The compiler may
 * start and end each program differently, and each way must keep the same
 * promise.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
const SIZES = [7, 128, 129, 130, 141] as const;

/** How a program publishes the values it read from the borrowed array. */
type Program = "poked results" | "placed results";

/** Each program with the array sizes it is run with. */
const CASES: readonly { program: Program; sizes: readonly number[] }[] = [
  { program: "poked results", sizes: SIZES },
  { program: "placed results", sizes: [7, 141] },
];

/** The array starts here; `$02` sits just below it. */
const BASE = 0x03;
/** The source places its published results in ordinary RAM above the program. */
const RESULT = 0xc100;
/** Values the host writes just outside the array before the program starts. */
const BELOW_MARK = 0x5c;
const ABOVE_MARK = 0xc5;
/** Registers BASIC's SYS loads from `$030C`-`$030F` before entering the program. */
const INCOMING = { a: 0x43, x: 0x87, y: 0xa5, p: 0x20 } as const;

/** BASIC's SYS handler jumps into the program from here, after loading the saved registers. */
const BASIC_SYS_LOAD = 0xe136;
/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;

/** Distinct declared values; seven is odd, so no two of up to 256 positions repeat. */
function initialValue(index: number): number {
  return (index * 7 + 0x11) & 0xff;
}

/** Distinct caller bytes that differ from the declared value at every position. */
function callerValue(index: number): number {
  return initialValue(index) ^ 0xa5;
}

/** Positions the programs read: the first, a middle and the last element. */
function positions(size: number): { middle: number; last: number } {
  return { middle: size >> 1, last: size - 1 };
}

/**
 * Values each program leaves in the array just before it returns. The poked
 * program increments element three; the placed one increments the middle
 * element and copies the first element over the last.
 */
function finalValues(program: Program, size: number): number[] {
  const { middle, last } = positions(size);
  const values = Array.from({ length: size }, (_, index) => initialValue(index));
  if (program === "poked results") {
    values[3] = (values[3]! + 1) & 0xff;
  } else {
    values[middle] = (values[middle]! + 1) & 0xff;
    values[last] = values[0]!;
  }
  return values;
}

/** The four bytes each program publishes at `$C100`. */
function publishedValues(program: Program, size: number): number[] {
  const { middle, last } = positions(size);
  const changed = program === "poked results" ? 3 : middle;
  return [
    initialValue(0),
    initialValue(middle),
    initialValue(last),
    (initialValue(changed) + 1) & 0xff,
  ];
}

/** One ordinary module borrowing `size` bytes at `$03` with distinct initial values. */
function source(program: Program, size: number): string {
  const { middle, last } = positions(size);
  const values = Array.from({ length: size }, (_, index) => hex(initialValue(index)));
  const owned = `zeropage { place(at: $03) owned: byte[${size}] = [${values.join(", ")}]; }`;
  if (program === "poked results") {
    return `module Game;
${owned}
function main(): void {
  poke($C100, owned[0]);
  poke($C101, owned[${middle}]);
  poke($C102, owned[${last}]);
  owned[3] = owned[3] + 1;
  poke($C103, owned[3]);
}`;
  }
  return `module Game;
place(at: $C100) let result: byte[4];
${owned}
function main(): void {
  result[0] = owned[0];
  result[1] = owned[${middle}];
  result[2] = owned[${last}];
  owned[${middle}] = owned[${middle}] + 1;
  owned[${last}] = owned[0];
  result[3] = owned[${middle}];
}`;
}

/** Build one program in one mode and keep its artifacts for inspection. */
async function build(
  program: Program,
  size: number,
  mode: (typeof MODES)[number],
  inspect: (
    built: Extract<Awaited<ReturnType<typeof buildProject>>, { kind: "success" }>,
    artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>,
  ) => Promise<void>,
): Promise<void> {
  await withProfileProject(source(program, size), PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    await inspect(built, await readProfileArtifacts(built));
  });
}

/** Format one byte as source and diagnostic text. */
function hex(value: number): string {
  return `$${value.toString(16).padStart(2, "0")}`;
}

/** Name the first wrong byte in a range, or return undefined when every byte matches. */
function firstWrong(actual: Uint8Array, expected: readonly number[], start: number) {
  expect(actual).toHaveLength(expected.length);
  const index = expected.findIndex((value, offset) => actual[offset] !== value);
  if (index < 0) return undefined;
  return `first wrong address ${hex(start + index)}: found ${hex(actual[index]!)}, expected ${hex(expected[index]!)}`;
}

/**
 * The profile lists `$02` as free rather than BASIC-owned, so a program that
 * publishes zero-page storage there may leave it changed. Otherwise the
 * program has no reason to write it, and it must keep the caller's byte.
 */
function claimsAddress(
  artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>,
  address: number,
): boolean {
  return profileRecords(artifacts.memory.intervals).some(
    (interval) =>
      interval.resourceClass === "zeroPage" &&
      typeof interval.start === "number" &&
      typeof interval.end === "number" &&
      interval.start <= address &&
      address < interval.end,
  );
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

describe("borrowed zero-page test values", () => {
  for (const { program, sizes } of CASES) {
    it.each(sizes)(
      `should keep the caller pattern apart from the ${program} program's values for %d bytes`,
      (size) => {
        const finals = finalValues(program, size);
        for (let index = 0; index < size; index += 1) {
          expect(callerValue(index)).not.toBe(initialValue(index));
          expect(callerValue(index)).not.toBe(finals[index]);
        }
        const declared = new Set(Array.from({ length: size }, (_, index) => initialValue(index)));
        const caller = new Set(Array.from({ length: size }, (_, index) => callerValue(index)));
        expect(declared.size).toBe(size);
        expect(caller.size).toBe(size);
      },
    );
  }
});

describe("poked results build size", () => {
  // The size build of this small program must stay far smaller than the
  // unoptimized one, so the emulator cases keep exercising that smaller form
  // instead of quietly falling back to the unoptimized start and end.
  it.each(SIZES)(
    "should publish less than half the unoptimized program bytes in size for %d bytes",
    async (size) => {
      const bytes = new Map<string, number>();
      for (const mode of ["none", "size"] as const) {
        await build("poked results", size, mode, async (_built, artifacts) => {
          bytes.set(mode, artifacts.prg.length - 2);
        });
      }
      expect(bytes.get("size")! * 2).toBeLessThan(bytes.get("none")!);
    },
    180_000,
  );
});

describe.sequential("borrowed zero page across a normal return in PAL 6581 VICE", () => {
  for (const { program, sizes } of CASES) {
    describe(program, () => {
      describe.each(sizes)("%d borrowed bytes", (size) => {
        it.each(MODES)(
          "should start with the declared values and restore the caller's bytes in %s",
          async (mode) => {
            const above = BASE + size;
            await build(program, size, mode, async (built, artifacts) => {
              const mainEntry = libraryEntry(artifacts, "src/game.blend::Game.main");
              const ownsBelow = claimsAddress(artifacts, BASE - 1);

              const runtime = await startVice(
                join(built.generation.directory, built.generation.primaryArtifact),
                100_000_000,
                PROFILE,
                false,
                false,
              );
              if ("kind" in runtime)
                throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
              const { monitor } = runtime;
              try {
                await stopAt(monitor, BASIC_SYS_LOAD);
                await monitor.writeMemory(
                  0x030c,
                  Uint8Array.of(INCOMING.a, INCOMING.x, INCOMING.y, INCOMING.p),
                );
                await stopAt(monitor, PROGRAM_ENTRY);
                const entry = await monitor.readCpuRegisters();
                expect([entry.a, entry.x, entry.y]).toEqual([INCOMING.a, INCOMING.x, INCOMING.y]);
                const ports = await monitor.readMemory(0, 1);
                // SYS itself uses low BASIC bytes, so the caller's pattern is written
                // only once control has reached the program's first instruction.
                await monitor.writeMemory(
                  BASE - 1,
                  Uint8Array.of(
                    BELOW_MARK,
                    ...Array.from({ length: size }, (_, index) => callerValue(index)),
                    ABOVE_MARK,
                  ),
                );
                await monitor.writeMemory(RESULT, Uint8Array.of(0xee, 0xee, 0xee, 0xee));

                await stopAt(monitor, mainEntry);
                const declared = Array.from({ length: size }, (_, index) => initialValue(index));
                expect(
                  firstWrong(await monitor.readMemory(BASE, above - 1), declared, BASE),
                  `declared values when ${mode} main starts`,
                ).toBeUndefined();

                // The program's RTS lands on this first instruction of BASIC's SYS
                // handler. Nothing of BASIC has run yet, so the zero page it owns
                // still holds exactly what the program handed back.
                await stopAt(monitor, BASIC_SYS_RETURN);
                expect([...(await monitor.readMemory(RESULT, RESULT + 3))]).toEqual(
                  publishedValues(program, size),
                );
                expect(
                  firstWrong(
                    await monitor.readMemory(BASE, above - 1),
                    Array.from({ length: size }, (_, index) => callerValue(index)),
                    BASE,
                  ),
                  `caller bytes after ${mode} returns`,
                ).toBeUndefined();
                expect([...(await monitor.readMemory(above, above))], hex(above)).toEqual([
                  ABOVE_MARK,
                ]);
                if (!ownsBelow)
                  expect([...(await monitor.readMemory(BASE - 1, BASE - 1))], "$02").toEqual([
                    BELOW_MARK,
                  ]);
                const returned = await monitor.readCpuRegisters();
                expect(returned.sp).toBe((entry.sp + 2) & 0xff);
                expect([...(await monitor.readMemory(0, 1))]).toEqual([...ports]);
                expect(returned.p & 0xcf).toBe(entry.p & 0xcf);
              } finally {
                await stopVice(runtime);
              }
            });
          },
          180_000,
        );
      });
    });
  }
});

import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { sourceLibraryProfiles } from "../rd05/source-library-fixture.js";
import { instructions, restorations, storesTo } from "./instruction-walk-support.js";
import { MODES, mainEntry, store, trace } from "./walking-loop-support.js";

/**
 * Optimized builds leave out code that can only follow an endless loop, and a
 * program whose `main` never returns carries no code that restores the
 * machine for BASIC.
 *
 * The statements after an endless loop are checked here in `size` and
 * `speed`; `balanced` has a test file of its own.
 *
 * On the cooperative KERNAL profiles a returning `main` must write the
 * captured `$0001` and `$0000` back and execute `RTS`. Even with both copies
 * captured on the stack that is `PLA / STA $01 / PLA / STA $00 / RTS`, 7 bytes.
 * The endless loop that replaces the return costs at most 3 bytes (`JMP` to
 * itself), so a program that never returns must be at least 4 bytes smaller
 * than the same program returning. Capturing the two bytes at entry is also
 * needed only for the return; it is left out of this bound. No store to
 * `$0001` or `$0000` may remain beyond those start-up executes.
 *
 * The restoration cases start straight: `main`, or the one function it calls,
 * writes the border once and then loops. A `main` with only one function and
 * a loop before its endless loop is not covered here.
 */

const OPTIMIZED = ["size", "speed", "balanced"] as const;
const TAIL_MODES = ["size", "speed"] as const;
const SAVED_BY_NOT_RETURNING = 7 - 3;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

const builds = new Map<string, Promise<Artifacts>>();

/** Build once per source, machine and mode, for the requested machine. */
function build(source: string, profile: string, mode: Mode): Promise<Artifacts> {
  const key = [source, profile, mode].join("\n");
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(source, profile, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success")
        throw new Error(`${profile} ${mode}: ${JSON.stringify(built.diagnostics)}`);
      const artifacts = await readProfileArtifacts(built);
      expect(artifacts.memory.profileId).toBe(profile);
      return artifacts;
    });
    builds.set(key, pending);
  }
  return pending;
}

/**
 * The returning program writes the captured `$0001` and `$0000` back on its
 * way to BASIC, so it holds a store to each that start-up does not execute;
 * the program that never returns may hold only start-up's stores to them, and
 * must be at least 4 bytes smaller.
 */
function expectNoReturn(never: Artifacts, back: Artifacts): void {
  for (const port of [0x0001, 0x0000]) {
    const label = `stores to $000${port} outside start-up`;
    expect(restorations(never, port), label).toBe(0);
    expect(restorations(back, port), `${label}, returning`).toBeGreaterThan(0);
    expect(storesTo(never, port), `stores to $000${port}`).toBeLessThan(storesTo(back, port));
  }
  expect(never.prg.length + SAVED_BY_NOT_RETURNING).toBeLessThanOrEqual(back.prg.length);
}

const game = (body: string) => `module Game;\nplace(at: $C100) let out: byte[4];\n${body}`;

/** Border colours 0, 1 and 2, then an endless loop; the statements after it can never run. */
const DEAD_TAIL = game(`function main(): void {
  let n: byte = 0;
  while (true) {
    if (n < 3) { poke($D020, n); n += 1; }
  }
  poke($D021, 5);
  out[0] = n;
}`);
const NO_TAIL = DEAD_TAIL.replace("  poke($D021, 5);\n  out[0] = n;\n", "");

/** The same work in a `main` that never returns, and in one that returns to BASIC. */
const SHAPES = [
  {
    name: "an endless loop in main",
    ntsc: true,
    endless: game("function main(): void {\n  poke($D020, 1);\n  while (true) {}\n}"),
    returning: game("function main(): void {\n  poke($D020, 1);\n}"),
  },
  {
    name: "a called function that never returns",
    ntsc: false,
    endless: game(
      "function run(): void {\n  poke($D020, 1);\n  while (true) {}\n}\nfunction main(): void { run(); }",
    ),
    returning: game(
      "function run(): void {\n  poke($D020, 1);\n}\nfunction main(): void { run(); }",
    ),
  },
];

/** Run from `main` for the fixed clock budget and return the stores to I/O and `out`. */
async function events(source: string, profile: string, mode: Mode) {
  const artifacts = await build(source, profile, mode);
  const run = { label: mode, memory: [], inputs: {}, trace: [] };
  const traced = trace(artifacts.prg, mainEntry(artifacts), [[0xc100, 0xc103]], run);
  expect(traced.returned, "main returned").toBe(false);
  return traced.events;
}

describe.each(sourceLibraryProfiles)("an endless main on %s", (profile) => {
  it.each(TAIL_MODES)(
    "leaves the statements after an endless loop out of the %s image",
    async (mode) => {
      const [tail, none] = await Promise.all([
        build(DEAD_TAIL, profile, mode),
        build(NO_TAIL, profile, mode),
      ]);
      // The image without the dead statements is the yardstick: start-up may
      // store to the same register, so only a store the tail adds is refused.
      expect(storesTo(tail, 0xd021), "stores to $D021").toBe(storesTo(none, 0xd021));
      expect(tail.prg.length).toBeLessThanOrEqual(none.prg.length);
    },
    120_000,
  );

  describe.each(SHAPES)("$name", ({ endless, returning, ntsc }) => {
    // The NTSC profiles of the called form are measured in a separate file.
    if (ntsc || !profile.includes("-ntsc-"))
      it.each(OPTIMIZED)(
        "carries no return to BASIC in %s",
        async (mode) => {
          const [never, back] = await Promise.all([
            build(endless, profile, mode),
            build(returning, profile, mode),
          ]);
          expectNoReturn(never, back);
        },
        120_000,
      );

    it.each(MODES)(
      "still writes the border once in %s",
      async (mode) => {
        expect(await events(endless, profile, mode)).toEqual([store(0xd020, 1)]);
      },
      120_000,
    );
  });

  it.each(MODES)(
    "runs the loop before the dead statements the same way in %s",
    async (mode) => {
      const expected = [0, 1, 2].map((colour) => store(0xd020, colour));
      expect(await events(DEAD_TAIL, profile, mode)).toEqual(expected);
    },
    120_000,
  );
});

/** A code area of the memory map, owned by the program unless stated. */
const area = (start: number, size: number, kind = "program", id = "main") => ({
  addressSpaceId: "cpu16",
  kind: "code",
  start,
  size,
  owner: { kind, id },
});
const STUB = area(0x0801, 12, "compiler", "basic.stub");

it("decodes and counts stores the way the instruction table says", () => {
  // At $C000: LDA #$36 / STA $01 / STA $0000 / STA $D021 / STX $01 / RTS.
  const prg = Uint8Array.of(0x00, 0xc0, 0xa9, 0x36, 0x85, 0x01, 0x8d, 0x00, 0x00);
  const code = Uint8Array.of(...prg, 0x8d, 0x21, 0xd0, 0x86, 0x01, 0x60);
  // The stub lies outside this PRG: it is never decoded, only required.
  const memory = { intervals: [STUB, area(0xc000, 13)] };
  expect(storesTo({ memory, prg: code }, 0x0001)).toBe(2);
  expect(storesTo({ memory, prg: code }, 0x0000)).toBe(1);
  expect(storesTo({ memory, prg: code }, 0xd021)).toBe(1);
  // STA $0000 at $C004 needs three bytes; the area ends after five, the PRG after six.
  for (const [intervals, image, error] of [
    [[STUB, area(0xc000, 1)], Uint8Array.of(0x00, 0xc0, 0x02), /No documented/u],
    [[STUB, area(0xc000, 5)], code, /past its code area/u],
    [[STUB, area(0xc000, 7)], prg.subarray(0, 8), /past the PRG/u],
    [[area(0xc000, 13)], code, /BASIC stub/u],
    [[STUB, STUB, area(0xc000, 13)], code, /BASIC stub/u],
    [[{ ...STUB, start: 0x0900 }, area(0xc000, 13)], code, /BASIC stub/u],
  ] as const)
    expect(() => instructions({ memory: { intervals }, prg: image })).toThrow(error);
});

it("finds a store that start-up does not execute", () => {
  // `10 SYS 2061`, then at $080D: JSR $081C / LDA #$36 / STA $01 / JSR $081D /
  // LDA #$37 / STA $01 / RTS; at $081C the helper RTS; at $081D main:
  // STA $D020 / JMP $0820, to itself.
  const stub = [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00];
  const code = [0x20, 0x1c, 0x08, 0xa9, 0x36, 0x85, 0x01, 0x20, 0x1d, 0x08, 0xa9, 0x37, 0x85];
  code.push(0x01, 0x60, 0x60, 0x8d, 0x20, 0xd0, 0x4c, 0x20, 0x08);
  const memory = { intervals: [STUB, area(0x080d, 22)] };
  const image = (bytes: number[]) => ({
    memory,
    prg: Uint8Array.of(0x01, 0x08, ...stub, ...bytes),
  });
  // Main never returns, so the second STA $01 is not start-up.
  expect(restorations(image(code), 0x0001)).toBe(1);
  // Without it nothing is left: the helper returns, so the first STA $01 is start-up.
  const without = code.map((byte, index) => (index >= 10 && index < 14 ? 0xea : byte));
  expect(restorations(image(without), 0x0001)).toBe(0);
});

import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { afterAll, describe, expect, it } from "vitest";
import { runPrg } from "../../packages/compiler/test-support/mos6502-model.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * A PAL C64 with a 6581 SID and one with an 8580 SID have the same CPU,
 * VIC-II, KERNAL, memory map and raster timing; only the sound chip
 * differs. A program that never touches the SID therefore has no reason to
 * compile differently for the two machines: whatever the optimizer may do
 * depends on facts of the machine, and every fact it could use is the same.
 *
 * - Small programs without SID access build to the same PRG bytes for both
 *   machines in every optimization mode.
 * - The repository's Ledge Room, built from a copy whose only change is
 *   the target, gives the same PRG in `size` and `speed`; Boing Ball does
 *   in `speed`.
 * - A program that writes every SID register builds for both machines, and
 *   each build, run on its own, makes exactly the writes its source asks
 *   for, in order. Nothing more is required of it: a rule about the SID
 *   itself may produce different code for the two chips.
 *
 * Every build must say in its published memory list that it was made for
 * the requested machine, so a build that ignored the target cannot pass.
 * Only the PRG is compared, because the other build outputs may name the
 * selected machine. So that the comparison is not empty, at least three of the
 * small programs must get smaller in `size` than in `none`.
 */

const PAL_6581 = "c64-pal-prg-kernal-6581";
const PAL_8580 = "c64-pal-prg-kernal-8580";
const PROFILES = [PAL_6581, PAL_8580] as const;
type Profile = (typeof PROFILES)[number];
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

// ---------------------------------------------------------------------------
// Programs without SID access

interface Program {
  readonly name: string;
  readonly source: string;
}

const COUNTED_LOOP: Program = {
  name: "a counted loop filling an array",
  source: `module Game;
let row: byte[16];

function main(): void {
  for (let i: byte = 0; i < 16; i += 1) {
    row[i] = i + i;
  }
  poke($C000, row[5]);
  poke($C001, row[15]);
}`,
};

const CALL_RETURNS_BYTE: Program = {
  name: "a function call returning a byte",
  source: `module Game;
function mix(first: byte, second: byte): byte {
  return (first ^ second) + 3;
}

function main(): void {
  poke($C000, mix(peek($C010), peek($C011)));
  poke($C001, mix(1, peek($C012)));
}`,
};

const RASTER_SPRITES: Program = {
  name: "a raster wait followed by sprite writes",
  source: `module Game;
function main(): void {
  while (peek($D012) != 100) {
  }
  poke($D000, 80);
  poke($D001, 120);
  poke($D027, 7);
  poke($D015, 1);
  c64.video.waitNextFrame();
  c64.vic.setSpritePosition(1, 200, 90);
}`,
};

const SCREEN_FILL: Program = {
  name: "a screen and colour fill",
  source: `module Game;
function main(): void {
  let cell: word = 0;
  while (cell < 1000) {
    poke($0400 + cell, 32);
    poke($D800 + cell, 1);
    cell = cell + 1;
  }
}`,
};

const NEVER_RETURNS: Program = {
  name: "a program that never returns",
  source: `module Game;
function main(): void {
  let colour: byte = 0;
  while (true) {
    poke($D020, colour);
    colour = colour + 1;
  }
}`,
};

const PROGRAMS = [COUNTED_LOOP, CALL_RETURNS_BYTE, RASTER_SPRITES, SCREEN_FILL, NEVER_RETURNS];

/**
 * Every SID register from `$D400` to `$D418`, written once each in address
 * order with the value `(7 * i + 1) & 255`. The program then stays in a loop
 * that marks `$C000`, so a run never has to leave `main`.
 */
const SID_FIRST = 0xd400;
const SID_LAST = 0xd418;
const SID_EXPECTED = Array.from(
  { length: SID_LAST - SID_FIRST + 1 },
  (_, index) => `$${(SID_FIRST + index).toString(16)}=${(index * 7 + 1) & 0xff}`,
);
const SID_DONE = 0xc000;
const SID_WRITES: Program = {
  name: "a program writing every SID register",
  source: `module Game;
function main(): void {
${SID_EXPECTED.map((write) => {
  const [address = "", value = ""] = write.split("=");
  return `  poke(${address.toUpperCase()}, ${value});`;
}).join("\n")}
  while (true) {
    poke($C000, 1);
  }
}`,
};

// ---------------------------------------------------------------------------
// Building

const builds = new Map<string, Promise<Artifacts>>();

/** Build a small program once per machine and mode. */
function buildSource(program: Program, profile: Profile, mode: Mode): Promise<Artifacts> {
  const key = `${profile} ${mode}\n${program.source}`;
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(program.source, profile, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success")
        throw new Error(
          `${program.name} for ${profile} in ${mode}: ${JSON.stringify(built.diagnostics)}`,
        );
      const artifacts = await readProfileArtifacts(built);
      expectProfile(artifacts, profile, `${program.name} in ${mode}`);
      return artifacts;
    });
    builds.set(key, pending);
  }
  return pending;
}

const workspaces: string[] = [];

afterAll(async () => {
  for (const workspace of workspaces) await rm(workspace, { recursive: true, force: true });
});

/**
 * Copy an example's project file and source folders into a fresh
 * workspace, change only the target, and build it.
 */
async function buildExample(
  example: string,
  folders: readonly string[],
  profile: Profile,
  mode: Mode,
): Promise<Buffer> {
  const workspace = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? tmpdir(), `sid-models-${example}-`),
  );
  workspaces.push(workspace);
  const directory = join(ROOT, "examples", example);
  for (const folder of folders)
    await cp(join(directory, folder), join(workspace, folder), { recursive: true });
  const settings: unknown = JSON.parse(await readFile(join(directory, "blend65.json"), "utf8"));
  if (settings === null || typeof settings !== "object" || Array.isArray(settings))
    throw new TypeError(`${example} has no project object`);
  expect(Reflect.get(settings, "target"), `${example} is a PAL/6581 project`).toBe(PAL_6581);
  const project = join(workspace, "blend65.json");
  await writeFile(project, JSON.stringify({ ...settings, target: profile }, null, 2));
  const built = await buildProject({ project, optimization: mode });
  if (built.kind !== "success")
    throw new Error(`${example} for ${profile} in ${mode}: ${JSON.stringify(built.diagnostics)}`);
  const artifacts = await readProfileArtifacts(built);
  expectProfile(artifacts, profile, `${example} in ${mode}`);
  return artifacts.prg;
}

/** Require the published memory list to name the machine the build was asked for. */
function expectProfile(artifacts: Artifacts, profile: Profile, build: string): void {
  expect(artifacts.memory.profileId, `${build} for ${profile}`).toBe(profile);
}

/** The first byte where two images differ, for a readable failure. */
function firstDifference(left: Uint8Array, right: Uint8Array): string {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1)
    if (left[index] !== right[index])
      return `lengths ${left.length} and ${right.length}, first difference at file offset ${index}`;
  return "identical";
}

/** The entry address of `main`, from the published debug symbols. */
function mainEntry({ debug }: Artifacts): number {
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
 * Run the published PRG from `main` on a plain 6502 and list its writes to
 * `$D400`-`$D418` in order. The model has no KERNAL ROM, I/O chips or
 * interrupts, so the platform's start-up code cannot run in it; the run
 * therefore starts at `main`, which needs neither, and stops after a fixed
 * clock budget because the program never returns.
 */
function sidWrites(artifacts: Artifacts): { writes: string[]; done: number } {
  return runSid(artifacts.prg, mainEntry(artifacts));
}

/** Run a PRG from `entry` and list its SID writes, as {@link sidWrites} describes. */
function runSid(prg: Uint8Array, entry: number): { writes: string[]; done: number } {
  const writes: string[] = [];
  const run = runPrg(prg, entry, {}, 2_000_000, {
    until: 20_000,
    // Refuse SID reads: on a 6510, INC $D400 also writes the old value back, unseen by the model.
    read: (address) => {
      if (address >= SID_FIRST && address <= SID_LAST)
        throw new Error(`SID register $${address.toString(16)} was read`);
      return undefined;
    },
    write: (address, value) => {
      if (address >= SID_FIRST && address <= SID_LAST)
        writes.push(`$${address.toString(16)}=${value}`);
    },
  });
  return { writes, done: run.memory[SID_DONE] ?? 0 };
}

// ---------------------------------------------------------------------------
// Checks

describe("PAL 6581 and 8580: small programs without SID access", () => {
  for (const program of PROGRAMS)
    describe(program.name, () => {
      it.each(MODES)(
        "should build the same PRG for both machines in %s",
        async (mode) => {
          const first = (await buildSource(program, PAL_6581, mode)).prg;
          const second = (await buildSource(program, PAL_8580, mode)).prg;
          expect(firstDifference(first, second), `${program.name} in ${mode}`).toBe("identical");
        },
        180_000,
      );
    });

  it("should make at least three of the programs smaller in size than in none", async () => {
    const sizes: { name: string; none: number; size: number }[] = [];
    for (const program of PROGRAMS)
      sizes.push({
        name: program.name,
        none: (await buildSource(program, PAL_6581, "none")).prg.length,
        size: (await buildSource(program, PAL_6581, "size")).prg.length,
      });
    const smaller = sizes.filter(({ none, size }) => size < none);
    expect(smaller.length, JSON.stringify(sizes)).toBeGreaterThanOrEqual(3);
  }, 300_000);
});

describe("PAL 6581 and 8580: the repository's examples", () => {
  it.each(["size", "speed"] as const)(
    "should build the same Ledge Room PRG for both machines in %s",
    async (mode) => {
      const first = await buildExample("ledge-room", ["src"], PAL_6581, mode);
      const second = await buildExample("ledge-room", ["src"], PAL_8580, mode);
      expect(firstDifference(first, second), `Ledge Room in ${mode}`).toBe("identical");
    },
    300_000,
  );

  it("should build the same Boing Ball PRG for both machines in speed", async () => {
    const first = await buildExample("boing-ball", ["src", "assets"], PAL_6581, "speed");
    const second = await buildExample("boing-ball", ["src", "assets"], PAL_8580, "speed");
    expect(firstDifference(first, second), "Boing Ball in speed").toBe("identical");
  }, 600_000);
});

describe("PAL 6581 and 8580: a program that writes the SID", () => {
  it("should refuse a read-modify-write of a SID register", () => {
    // Loaded at $C100: INC $D400, RTS.
    const snippet = Uint8Array.of(0x00, 0xc1, 0xee, 0x00, 0xd4, 0x60);
    expect(() => runSid(snippet, 0xc100)).toThrow("SID register $d400 was read");
  });

  for (const profile of PROFILES)
    it.each(MODES)(
      `should make exactly the source's SID writes in order for ${profile} in %s`,
      async (mode) => {
        const { writes, done } = sidWrites(await buildSource(SID_WRITES, profile, mode));
        expect(writes, `SID writes for ${profile} in ${mode}`).toEqual(SID_EXPECTED);
        expect(done, `loop after the SID writes for ${profile} in ${mode}`).toBe(1);
      },
      180_000,
    );
});

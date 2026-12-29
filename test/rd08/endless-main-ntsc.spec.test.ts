import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { sourceLibraryProfiles } from "../rd05/source-library-fixture.js";
import { restorations, storesTo } from "./instruction-walk-support.js";
import { MODES, mainEntry, read, records, store, trace } from "./walking-loop-support.js";

/**
 * On the NTSC profiles, a program whose `main` never returns carries no code
 * that restores the machine for BASIC, and a program whose `main` is its only
 * function and never returns keeps the cost of a shared index.
 *
 * On the cooperative KERNAL profiles a returning `main` must write the
 * captured `$0001` and `$0000` back and execute `RTS`. Even with both copies
 * captured on the stack that is `PLA / STA $01 / PLA / STA $00 / RTS`, 7 bytes.
 * The endless loop that replaces the return costs at most 3 bytes (`JMP` to
 * itself), so a program that never returns must be at least 4 bytes smaller
 * than the same program returning. Capturing the two bytes at entry is also
 * needed only for the return; it is left out of this bound. No store to
 * `$0001` or `$0000` may remain beyond those start-up executes; the walk that
 * finds them is checked on hand-assembled code in the companion test for all
 * profiles.
 *
 * The record array is measured in `speed` on the NTSC 6581 profile, where its
 * `main` is the only function and never returns. One more access at the same
 * index may add no more than the access itself, as on PAL.
 */

const OPTIMIZED = ["size", "speed", "balanced"] as const;
const SAVED_BY_NOT_RETURNING = 7 - 3;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

const builds = new Map<string, Promise<Artifacts>>();

/** Build once per source, machine and mode, without bounds checks, for the requested machine. */
function build(source: string, profile: string, mode: Mode): Promise<Artifacts> {
  const key = [source, profile, mode].join("\n");
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(source, profile, async (project) => {
      const built = await buildProject({ project, optimization: mode, boundsCheck: false });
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
const ENDLESS = game(
  "function run(): void {\n  poke($D020, 1);\n  while (true) {}\n}\nfunction main(): void { run(); }",
);
const RETURNING = game(
  "function run(): void {\n  poke($D020, 1);\n}\nfunction main(): void { run(); }",
);

describe.each(sourceLibraryProfiles.filter((profile) => profile.includes("-ntsc-")))(
  "a called function that never returns on %s",
  (profile) => {
    it.each(OPTIMIZED)(
      "carries no return to BASIC in %s",
      async (mode) => {
        const [never, back] = await Promise.all([
          build(ENDLESS, profile, mode),
          build(RETURNING, profile, mode),
        ]);
        expectNoReturn(never, back);
      },
      120_000,
    );
  },
);

type Run = Parameters<typeof trace>[3];
const RECORD_PROFILE = "c64-ntsc-prg-kernal-6581";

/**
 * Bytes of a build: `program` counts code, helper code, padding and generated
 * data; `launcher` counts the start-up and BASIC stub blocks left out of it.
 */
function byteCounts(memory: Record<string, unknown>) {
  const counts = { program: 0, launcher: 0 };
  for (const block of profileRecords(memory.intervals)) {
    const owner = profileRecord(block.owner);
    const launcher =
      (owner.kind === "platform" && owner.id === "startup") ||
      (owner.kind === "compiler" && owner.id === "basic.stub");
    const counted =
      ["code", "helper", "padding"].includes(String(block.kind)) ||
      (block.kind === "initializedData" && profileRecord(block.origin).kind === "generated");
    if (block.addressSpaceId === "cpu16" && counted)
      counts[launcher ? "launcher" : "program"] += Number(block.size);
  }
  if (!(counts.program > 0)) throw new Error("The build reports no code for the program");
  return counts;
}

/** Build in `speed`, require each trace and that `main` never returned; return the latest clock of a last store. */
async function measure(source: string, runs: readonly Run[]) {
  const artifacts = await build(source, RECORD_PROFILE, "speed");
  const entry = mainEntry(artifacts);
  let clocks = 0;
  for (const run of runs) {
    const traced = trace(artifacts.prg, entry, [[0xc100, 0xc30f]], run);
    expect(traced.events, run.label).toEqual(run.trace);
    expect(traced.returned, `${run.label}: returned`).toBe(false);
    clocks = Math.max(clocks, traced.lastStore);
  }
  return { artifacts, clocks };
}

/** Records of `hp` then `gold` at $C200: record n holds n + 10 and n + 100. */
const COUNT = [...Array(16).keys()];
const CELLS = [
  [
    0xc200,
    records(
      COUNT.map((n) => n + 10),
      COUNT.map((n) => n + 100),
    ),
  ],
] as const;
const RECORDS =
  "module Game;\nstruct Cell { hp: byte; gold: byte; }\nplace(at: $C200) let cells: Cell[16];\n" +
  "place(at: $C100) let out: byte[16];\nfunction main(): void {\n" +
  "  let k: byte = peek($C010) & 7;\n  cells[k + 1].gold = cells[k + 1].hp + cells[k].gold;\n" +
  "  while (true) {}\n}";
const MORE = RECORDS.replace(".gold;", ".gold;\n  cells[k + 1].hp = 9;");
const run = (label: string, k: number, ...trace: string[]): Run => ({
  label,
  inputs: { 0xc010: [k] },
  memory: CELLS,
  trace: [read(0xc010), ...trace],
});

/**
 * The most one more access may add when the shared address is kept as a
 * 16-bit pointer in zero page, as an index sum is evaluated in 16 bits:
 * `LDA #n` (2 bytes, 2 clocks), `LDY #offset` (2 bytes, 2 clocks) and
 * `STA (zp),Y` (2 bytes, 6 clocks). A second calculation of the shared index
 * would cost far more. A store's time does not depend on a page crossing.
 */
const ONE_ACCESS = { bytes: 2 + 2 + 2, clocks: 2 + 2 + 6 };

describe(`a record array read and written with k + 1 on ${RECORD_PROFILE}`, () => {
  it("adds no more than the access itself for one more access at the same index in speed", async () => {
    const before = await measure(RECORDS, [
      run("k 2", 0x0a, store(0xc207, 115)),
      run("k 7", 0x07, store(0xc211, 125)),
    ]);
    const after = await measure(MORE, [
      run("k 2", 0x0a, store(0xc207, 115), store(0xc206, 9)),
      run("k 7", 0x07, store(0xc211, 125), store(0xc210, 9)),
    ]);
    const [mine, theirs] = [
      byteCounts(after.artifacts.memory),
      byteCounts(before.artifacts.memory),
    ];
    expect(mine.launcher, "start-up and BASIC stub bytes").toBe(theirs.launcher);
    expect(mine.program, "program bytes").toBeLessThanOrEqual(theirs.program + ONE_ACCESS.bytes);
    expect(after.clocks, "clocks to the last store").toBeLessThanOrEqual(
      before.clocks + ONE_ACCESS.clocks,
    );
  }, 120_000);
});

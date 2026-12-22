import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { libraryEntry } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "balanced", "speed", "size"] as const;
const SOURCE_PATH = "src/game.blend";
/** Clocks of one `JMP` to itself, the whole body of an empty endless loop. */
const EMPTY_LOOP_CLOCKS = 3;
/** Where the placed endless routine starts in the code-overwrite program. */
const SPIN_ADDRESS = 0x2000;

/**
 * A known cycle bound for an endless loop is only true if the loop's own
 * instruction bytes are still intact when it runs. Each program stores
 * something before entering its loop:
 * - `program-written index`: the program saves an input-derived word, reads
 *   it back and sets a bit at that unchecked index, which can address any
 *   byte, including the loop's own code.
 * - `masked index`: the same with the index masked into the 256-byte array.
 * - `no store`: nothing is written before the loop.
 * - `raw input address`: a raw write to an address read from input.
 * - `loop with work`: the program-written index followed by a loop that
 *   does real work.
 * - `own code overwrite`: a constant write into the first byte of the placed
 *   routine that holds the loop, replacing it with a return.
 */
const PROGRAMS = {
  "program-written index": {
    store: "grid[slot] |= 1;",
    loop: "function main(): void",
    source: `module Game;
place(at: $4000) let grid: byte[256];
place(at: $3000) let slot: word;
function main(): void {
  asm_sei();
  slot = peekw($C100) * 3;
  grid[slot] |= 1;
  while (true) {}
}
`,
  },
  "masked index": {
    store: "grid[slot & 255] |= 1;",
    loop: "function main(): void",
    source: `module Game;
place(at: $4000) let grid: byte[256];
place(at: $3000) let slot: word;
function main(): void {
  asm_sei();
  slot = peekw($C100) * 3;
  grid[slot & 255] |= 1;
  while (true) {}
}
`,
  },
  "no store": {
    store: undefined,
    loop: "function main(): void",
    source: `module Game;
function main(): void {
  asm_sei();
  while (true) {}
}
`,
  },
  "raw input address": {
    store: "poke(peekw($C100), 42);",
    loop: "function main(): void",
    source: `module Game;
function main(): void {
  asm_sei();
  poke(peekw($C100), 42);
  while (true) {}
}
`,
  },
  "loop with work": {
    store: "grid[slot] |= 1;",
    loop: "function main(): void",
    source: `module Game;
place(at: $4000) let grid: byte[256];
place(at: $3000) let slot: word;
place(at: $3002) let tick: byte;
function main(): void {
  asm_sei();
  slot = peekw($C100) * 3;
  grid[slot] |= 1;
  while (true) {
    tick = tick + 1;
  }
}
`,
  },
  "own code overwrite": {
    store: "poke($2000, $60);",
    loop: "place(at: $2000) function spin(): void",
    source: `module Game;
place(at: $2000) function spin(): void {
  while (true) {}
}
function main(): void {
  asm_sei();
  poke($2000, $60);
  spin();
}
`,
  },
} as const;
type ProgramName = keyof typeof PROGRAMS;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const name of Object.keys(PROGRAMS) as ProgramName[])
    for (const optimization of MODES)
      await withProfileProject(PROGRAMS[name].source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${name}:${optimization}`, await readProfileArtifacts(built));
      });
}, 600_000);

/** Fail closed when a public build is missing. */
function artifactsFor(name: ProgramName, mode: Mode): Artifacts {
  const artifacts = builds.get(`${name}:${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  return artifacts;
}

/** The two steady-state regions: startup to the loop body, and one loop iteration. */
type Region = "entry" | "iteration";

/**
 * One steady-state region of the endless loop, anchored in the routine that
 * holds it and reconciled with its cycles entry, plus every published cost entry.
 */
function region(name: ProgramName, mode: Mode, kind: Region) {
  const artifacts = artifactsFor(name, mode);
  const { source, loop } = PROGRAMS[name];
  const start = source.indexOf(loop);
  const routine = profileSpan(source, source.slice(start, source.indexOf("\n}\n", start) + 2));
  const loopStart = profileSpan(source, "while (true)", 0).start;
  const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles).filter((path) =>
    String(path.pathId).startsWith(`steady-state.${kind}:`),
  );
  expect(paths, `one published ${kind} region`).toHaveLength(1);
  const pathId = String(paths[0]!.pathId);
  // The region is anchored in the body of the loop's own routine.
  const anchor = new RegExp(
    `^steady-state\\.${kind}:function:(.+):(\\d+):(\\d+):b\\d+:while-body$`,
    "u",
  ).exec(pathId);
  expect(anchor, `${pathId} names a loop body`).not.toBeNull();
  const [, path, first, last] = anchor!;
  expect(path).toBe(SOURCE_PATH);
  expect(Number(first)).toBeGreaterThanOrEqual(routine.start);
  expect(Number(last)).toBeLessThanOrEqual(routine.end);
  expect(Number(first)).toBeLessThanOrEqual(loopStart);
  expect(Number(last)).toBeGreaterThan(loopStart);
  const entries = profileRecords(artifacts.costs.entries);
  const cyclesEntries = entries.filter(
    (entry) => entry.kind === "cycles" && entry.pathId === pathId,
  );
  expect(cyclesEntries).toHaveLength(1);
  const entry = cyclesEntries[0]!;
  expect(entry.cycles).toEqual(paths[0]!.cycles);
  return { entry, cycles: profileRecord(entry.cycles), entries };
}

/** Require positive integral, ordered endpoints of a known bound. */
function expectKnownBound(cycles: Record<string, unknown>, label: string): void {
  expect(cycles.kind, label).toMatch(/^(exact|range)$/u);
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  for (const endpoint of [minimum, maximum])
    if (typeof endpoint !== "number" || !Number.isSafeInteger(endpoint) || endpoint <= 0)
      throw new TypeError("Known bounds need positive integral clock endpoints");
  expect(maximum as number).toBeGreaterThanOrEqual(minimum as number);
}

/** UTF-8 byte ranges of the store's source line and of the store statement. */
function storeSpans(name: ProgramName) {
  const { source, store } = PROGRAMS[name];
  if (store === undefined) throw new Error(`${name} has no store`);
  const at = source.indexOf(store);
  if (at < 0 || source.indexOf(store, at + 1) >= 0) throw new Error("Expected one store line");
  const lineStart = source.lastIndexOf("\n", at) + 1;
  const newline = source.indexOf("\n", at);
  const start = Buffer.byteLength(source.slice(0, at));
  return {
    line: {
      start: Buffer.byteLength(source.slice(0, lineStart)),
      end: Buffer.byteLength(source.slice(0, newline < 0 ? source.length : newline)),
    },
    statement: { start, end: start + Buffer.byteLength(store) },
  };
}

/** Strict: string ids of well-formed assumption entries whose site covers the store. */
function assumptionIdsAtStore(
  name: ProgramName,
  entries: readonly Record<string, unknown>[],
): string[] {
  const { line, statement } = storeSpans(name);
  return entries.flatMap((entry) => {
    if (entry.kind !== "assumption" || typeof entry.id !== "string") return [];
    if (!Array.isArray(entry.sourceSites)) return [];
    const covers = entry.sourceSites.some((site) => {
      const { path, startByte, endByte } = profileRecord(site);
      if (
        path !== SOURCE_PATH ||
        !Number.isSafeInteger(startByte) ||
        !Number.isSafeInteger(endByte)
      )
        return false;
      const first = startByte as number;
      const last = endByte as number;
      return (
        first < last &&
        first >= line.start &&
        last <= line.end &&
        first < statement.end &&
        last > statement.start
      );
    });
    return covers ? [entry.id] : [];
  });
}

/** Loose: ids of any assumption entries the cycles entry lists, however malformed. */
function anyReliedAssumptionIds(
  entry: Record<string, unknown>,
  entries: readonly Record<string, unknown>[],
): unknown[] {
  const dependencies = entry.dependencyIds;
  if (!Array.isArray(dependencies)) throw new TypeError("Cycles entries list their dependencies");
  return entries
    .filter((candidate) => candidate.kind === "assumption" && dependencies.includes(candidate.id))
    .map((candidate) => candidate.id);
}

/**
 * An earlier store may have changed code that still runs: the region's bound is
 * either unknown, or known only while its own cycles entry depends on a
 * well-formed published assumption about that store.
 */
function expectUnknownOrAssumed(name: ProgramName, mode: Mode, kind: Region): void {
  const { entry, cycles, entries } = region(name, mode, kind);
  if (cycles.kind === "unknown") return;
  expectKnownBound(cycles, `${name}/${mode}/${kind}`);
  const dependencies = entry.dependencyIds;
  if (!Array.isArray(dependencies) || !dependencies.every((id) => typeof id === "string"))
    throw new TypeError("Dependency ids must be strings");
  expect(
    assumptionIdsAtStore(name, entries).some((id) => dependencies.includes(id)),
    `${name}/${mode}: a known ${kind} bound needs a published assumption about the earlier store`,
  ).toBe(true);
}

describe("store through an unchecked index read back from program memory", () => {
  // Code after the store still runs in both regions, so neither bound may be
  // claimed without an assumption about the store.
  it.each(MODES)("should not publish an unassumed startup bound in %s", (mode) =>
    expectUnknownOrAssumed("program-written index", mode, "entry"),
  );

  it.each(MODES)("should not publish an unassumed iteration bound in %s", (mode) =>
    expectUnknownOrAssumed("program-written index", mode, "iteration"),
  );
});

describe("store whose index is masked into its array", () => {
  it.each(
    MODES.flatMap((mode) => (["entry", "iteration"] as const).map((kind) => [kind, mode] as const)),
  )("should keep a known %s bound with no assumption in %s", (kind, mode) => {
    // The store provably stays inside the array, so the program's code is intact.
    const { entry, cycles, entries } = region("masked index", mode, kind);
    expectKnownBound(cycles, `masked index/${mode}/${kind}`);
    expect(anyReliedAssumptionIds(entry, entries)).toEqual([]);
    expect(entries.filter((record) => record.kind === "assumption")).toEqual([]);
  });
});

describe("no store before the loop", () => {
  it.each(MODES)("should publish exactly one jump per iteration in %s", (mode) => {
    const { cycles } = region("no store", mode, "iteration");
    expect(cycles).toEqual({ kind: "exact", value: EMPTY_LOOP_CLOCKS });
  });
});

describe("raw write to an address read from input", () => {
  // Code after the store still runs in both regions, so neither bound may be
  // claimed without an assumption about the store.
  it.each(MODES)("should not publish an unassumed startup bound in %s", (mode) =>
    expectUnknownOrAssumed("raw input address", mode, "entry"),
  );

  it.each(MODES)("should not publish an unassumed iteration bound in %s", (mode) =>
    expectUnknownOrAssumed("raw input address", mode, "iteration"),
  );
});

describe("unchecked store before a loop that does work", () => {
  // Code after the store still runs in both regions, so neither bound may be
  // claimed without an assumption about the store.
  it.each(MODES)("should not publish an unassumed startup bound in %s", (mode) =>
    expectUnknownOrAssumed("loop with work", mode, "entry"),
  );

  it.each(MODES)("should not publish an unassumed iteration bound in %s", (mode) =>
    expectUnknownOrAssumed("loop with work", mode, "iteration"),
  );
});

describe("constant write into the loop's own code", () => {
  it.each(MODES)("should place the endless routine at the written address in %s", (mode) => {
    // Witness qualification: the write must land on the loop routine's first byte.
    expect(
      libraryEntry(artifactsFor("own code overwrite", mode), "src/game.blend::Game.spin"),
    ).toBe(SPIN_ADDRESS);
  });

  it.each(MODES)("should publish an unknown iteration bound in %s", (mode) => {
    // The compiler knows this write replaces the loop's first instruction, so
    // no cycle bound for the original loop is true and no assumption excuses it.
    const { cycles } = region("own code overwrite", mode, "iteration");
    expect(cycles, `own code overwrite/${mode}`).toEqual({ kind: "unknown" });
  });
});

import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const ENTRY_TO_RETURN = "program.entry-to-return";
const MODES = ["balanced", "speed"] as const;
const SOURCE_PATH = "src/game.blend";

/** The store under test in every cursor program: the index comes from record fields. */
const CURSOR_STORE = "grid.cells[word(at.row) * 40 + word(at.column)] = value;";
/** The store under test in the returned-value program. */
const LANE_STORE = "grid.cells[word(currentLane()) * 40 + word(step)] = step + 1;";

/**
 * A cursor record lives in compiler-placed storage. Every write to its
 * fields stores a masked or constant value, and a routine receives the record
 * by borrow and forms the grid index from its fields. Each variant changes
 * only how the row field is written:
 * - `record`: masked to 0..3, so every index is at most 3 * 40 + 7 = 127,
 *   inside the 200-cell array.
 * - `unbounded`: an extra path stores an unmasked input byte into the row.
 * - `io`: the row is written from the raster register, whose value the
 *   hardware chooses.
 * - `outside`: masked to 0..7, so the index can reach 7 * 40 + 7 = 287, past
 *   the whole grid object.
 * Keep this source identical to the serial runtime witness.
 */
function cursorSource(variant: "record" | "unbounded" | "io" | "outside"): string {
  const row = {
    record: "peek($C101) & 3",
    unbounded: "peek($C101) & 3",
    io: "peek(VIC_RASTER)",
    outside: "peek($C101) & 7",
  }[variant];
  const constants = variant === "io" ? "const VIC_RASTER: word = $D012;\n" : "";
  const extra =
    variant === "unbounded"
      ? "  if (peek($C102) != 0) {\n    cursor.row = peek($C103);\n  }\n"
      : "";
  return `module Game;
${constants}struct Cursor { column: byte; row: byte; }
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
let cursor: Cursor = { column: 0, row: 0 };
function plot(at: const Cursor, value: byte): void {
  ${CURSOR_STORE}
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  cursor.column = peek($C100) & 7;
  cursor.row = ${row};
${extra}  for (let step: byte = 0; step < 4; step += 1) {
    plot(cursor, step + 1);
    cursor.column = (cursor.column + 1) & 7;
  }
}
`;
}

/**
 * A global lane is written only with values masked to 0..3 and is read back
 * through a call, so the index is at most 3 * 40 + 3 = 123.
 * Keep this source identical to the serial runtime witness.
 */
const RETURNED_SOURCE = `module Game;
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
let lane: byte = 0;
function currentLane(): byte {
  return lane;
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  lane = peek($C100) & 3;
  for (let step: byte = 0; step < 4; step += 1) {
    ${LANE_STORE}
    lane = (lane + 1) & 3;
  }
}
`;

const PROGRAMS = {
  record: { source: cursorSource("record"), store: CURSOR_STORE },
  returned: { source: RETURNED_SOURCE, store: LANE_STORE },
  unbounded: { source: cursorSource("unbounded"), store: CURSOR_STORE },
  io: { source: cursorSource("io"), store: CURSOR_STORE },
  outside: { source: cursorSource("outside"), store: CURSOR_STORE },
} as const;
type ProgramName = keyof typeof PROGRAMS;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
const PROVED: readonly ProgramName[] = ["record", "returned"];
const UNPROVED: readonly ProgramName[] = ["unbounded", "io", "outside"];

const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const [name, program] of Object.entries(PROGRAMS) as [
    ProgramName,
    (typeof PROGRAMS)[ProgramName],
  ][])
    for (const optimization of MODES)
      await withProfileProject(program.source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${name}:${optimization}`, await readProfileArtifacts(built));
      });
}, 300_000);

/** The entry-to-return cycles entry, reconciled with the totals, and every cost entry. */
function pathEvidence(name: ProgramName, mode: Mode) {
  const artifacts = builds.get(`${name}:${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  // No runtime check is involved: unchecked indexing is the default.
  const inputs = profileRecord(artifacts.build.semanticInputs);
  expect(profileRecord(inputs.options).boundsCheck).toBe(false);
  const entries = profileRecords(artifacts.costs.entries);
  const paths = entries.filter(
    (entry) => entry.kind === "cycles" && entry.pathId === ENTRY_TO_RETURN,
  );
  expect(paths).toHaveLength(1);
  const entry = paths[0]!;
  const cycles = profileRecord(entry.cycles);
  expect(profileRecord(artifacts.costs.totals).pathCycles).toEqual([
    { pathId: ENTRY_TO_RETURN, cycles },
  ]);
  return { entry, cycles, entries };
}

/** Whether a known bound has positive integral, ordered endpoints. */
function expectKnownBound(cycles: Record<string, unknown>, label: string): void {
  expect(cycles.kind, label).toMatch(/^(exact|range)$/u);
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  for (const endpoint of [minimum, maximum])
    if (typeof endpoint !== "number" || !Number.isSafeInteger(endpoint) || endpoint <= 0)
      throw new TypeError("Known bounds need positive integral clock endpoints");
  expect(maximum as number).toBeGreaterThanOrEqual(minimum as number);
}

/** UTF-8 byte range of the single source line holding `needle`. */
function lineSpan(text: string, needle: string): { start: number; end: number } {
  const at = text.indexOf(needle);
  if (at < 0 || text.indexOf(needle, at + 1) >= 0)
    throw new Error(`Expected exactly one source line containing ${needle}`);
  const lineStart = text.lastIndexOf("\n", at) + 1;
  const newline = text.indexOf("\n", at);
  return {
    start: Buffer.byteLength(text.slice(0, lineStart)),
    end: Buffer.byteLength(text.slice(0, newline < 0 ? text.length : newline)),
  };
}

/** UTF-8 byte range of the store statement itself. */
function statementSpan(text: string, needle: string): { start: number; end: number } {
  const start = Buffer.byteLength(text.slice(0, text.indexOf(needle)));
  return { start, end: start + Buffer.byteLength(needle) };
}

/**
 * Detection for the proved programs, deliberately loose: any entry of kind
 * `assumption` with any numeric site on the store's line counts, so even a
 * malformed record cannot hide an assumption about a proved store.
 */
function anyAssumptionsAtStore(
  name: ProgramName,
  entries: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const line = lineSpan(PROGRAMS[name].source, PROGRAMS[name].store);
  return entries.filter((entry) => {
    if (entry.kind !== "assumption" || !Array.isArray(entry.sourceSites)) return false;
    return entry.sourceSites.some((site) => {
      const record = profileRecord(site);
      return (
        record.path === SOURCE_PATH &&
        typeof record.startByte === "number" &&
        typeof record.endByte === "number" &&
        record.startByte >= line.start &&
        record.endByte <= line.end
      );
    });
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
 * Strict: string ids of well-formed assumption entries with a site that is a
 * non-empty integer byte span on the store's line overlapping the store
 * statement. Only these can justify a cycle claim for an unproved store.
 */
function wellFormedAssumptionIdsAtStore(
  name: ProgramName,
  entries: readonly Record<string, unknown>[],
): string[] {
  const { source, store } = PROGRAMS[name];
  const line = lineSpan(source, store);
  const statement = statementSpan(source, store);
  return entries.flatMap((entry) => {
    if (entry.kind !== "assumption" || typeof entry.id !== "string") return [];
    if (!Array.isArray(entry.sourceSites)) return [];
    const covers = entry.sourceSites.some((site) => {
      const { path, startByte, endByte } = profileRecord(site);
      return (
        path === SOURCE_PATH &&
        Number.isSafeInteger(startByte) &&
        Number.isSafeInteger(endByte) &&
        (startByte as number) < (endByte as number) &&
        (startByte as number) >= line.start &&
        (endByte as number) <= line.end &&
        (startByte as number) < statement.end &&
        (endByte as number) > statement.start
      );
    });
    return covers ? [entry.id] : [];
  });
}

/** Strict: the cycles entry's dependency ids, required to be strings. */
function stringDependencyIds(entry: Record<string, unknown>): string[] {
  const dependencies = entry.dependencyIds;
  if (!Array.isArray(dependencies)) throw new TypeError("Cycles entries list their dependencies");
  expect(
    dependencies.every((id) => typeof id === "string"),
    `dependency ids must be strings: ${JSON.stringify(dependencies)}`,
  ).toBe(true);
  return dependencies as string[];
}

describe.each(PROVED)("index formed from stored bounded values (%s)", (name) => {
  it.each(MODES)("should publish known entry-to-return cycles in %s", (mode) => {
    const { cycles } = pathEvidence(name, mode);
    // Every writer of the storage stores a proved-range value and the
    // arithmetic keeps the index inside the array, so the store stays in a
    // declared object and the whole straight-line route has a bounded time.
    expectKnownBound(cycles, `${name}/${mode}: the store is proved inside the array`);
  });

  it.each(MODES)("should take nothing on trust for the store in %s", (mode) => {
    const { entry, entries } = pathEvidence(name, mode);
    expect(
      anyAssumptionsAtStore(name, entries),
      `${name}/${mode}: assumptions at the store`,
    ).toEqual([]);
    expect(anyReliedAssumptionIds(entry, entries), `${name}/${mode}: relied assumptions`).toEqual(
      [],
    );
  });
});

describe.each(UNPROVED)("index whose stored value or arithmetic is not bounded (%s)", (name) => {
  it.each(MODES)("should never treat the store as proved inside the array in %s", (mode) => {
    const { entry, cycles, entries } = pathEvidence(name, mode);
    // The store may address memory outside the grid. A cycle claim is allowed
    // only when it openly depends on an assumption about this store; a claim
    // without one would mean the store was wrongly treated as in-bounds.
    if (cycles.kind === "unknown") return;
    expectKnownBound(cycles, `${name}/${mode}`);
    const atStore = wellFormedAssumptionIdsAtStore(name, entries);
    const relied = stringDependencyIds(entry);
    expect(
      atStore.some((id) => relied.includes(id)),
      `${name}/${mode}: a known bound must rely on a well-formed assumption at the store`,
    ).toBe(true);
  });
});

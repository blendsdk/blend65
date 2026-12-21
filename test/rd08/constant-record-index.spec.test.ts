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

const GRID = `struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
`;
/** Store under test: the callee indexes the grid from the borrowed record's fields. */
const STORE = "grid.cells[word(at.row) * 40 + word(at.column)] = value;";

/**
 * Two local records are built from constant literals and lent to `draw`,
 * whose index is therefore 2 * 40 + 3 = 83 and 4 * 40 + 7 = 167, both inside
 * the 200-cell array. In the control, the first record's row comes from a
 * volatile read, so its index is unbounded.
 * Keep this source identical to the serial runtime witness.
 */
function source(control: boolean): string {
  return `module Game;
struct Cursor { column: byte; row: byte; }
${GRID}function draw(at: const Cursor, value: byte): void {
  ${STORE}
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  let first: Cursor = { column: 3, row: ${control ? "peek($C100)" : "2"} };
  let second: Cursor = { column: 7, row: 4 };
  draw(first, 1);
  draw(second, 2);
}
`;
}

const PROGRAMS = {
  "constant records": { source: source(false), store: STORE },
  "record with an input field": { source: source(true), store: STORE },
} as const;
type ProgramName = keyof typeof PROGRAMS;
const PROVED: readonly ProgramName[] = ["constant records"];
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
}, 300_000);

/** The entry-to-return cycles entry, reconciled with the totals, and every cost entry. */
function pathEvidence(name: ProgramName, mode: Mode) {
  const artifacts = builds.get(`${name}:${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  // No runtime check is involved: unchecked indexing is the default.
  expect(profileRecord(profileRecord(artifacts.build.semanticInputs).options).boundsCheck).toBe(
    false,
  );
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

/** UTF-8 byte ranges of the store's source line and of the store statement itself. */
function storeSpans(name: ProgramName): {
  line: { start: number; end: number };
  statement: { start: number; end: number };
} {
  const { source: text, store } = PROGRAMS[name];
  const at = text.indexOf(store);
  if (at < 0 || text.indexOf(store, at + 1) >= 0) throw new Error("Expected one store line");
  const lineStart = text.lastIndexOf("\n", at) + 1;
  const newline = text.indexOf("\n", at);
  const start = Buffer.byteLength(text.slice(0, at));
  return {
    line: {
      start: Buffer.byteLength(text.slice(0, lineStart)),
      end: Buffer.byteLength(text.slice(0, newline < 0 ? text.length : newline)),
    },
    statement: { start, end: start + Buffer.byteLength(store) },
  };
}

/** Loose: any assumption entry with a numeric site on the store's line, however malformed. */
function anyAssumptionsAtStore(name: ProgramName, entries: readonly Record<string, unknown>[]) {
  const { line } = storeSpans(name);
  return entries.filter(
    (entry) =>
      entry.kind === "assumption" &&
      Array.isArray(entry.sourceSites) &&
      entry.sourceSites.some((site) => {
        const record = profileRecord(site);
        return (
          record.path === SOURCE_PATH &&
          typeof record.startByte === "number" &&
          typeof record.endByte === "number" &&
          record.startByte >= line.start &&
          record.endByte <= line.end
        );
      }),
  );
}

/** Loose: ids of any assumption entries the cycles entry lists. */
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

/** Strict: string ids of well-formed assumption entries whose site covers the store. */
function wellFormedAssumptionIdsAtStore(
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
      const start = startByte as number;
      const end = endByte as number;
      return (
        start < end &&
        start >= line.start &&
        end <= line.end &&
        start < statement.end &&
        end > statement.start
      );
    });
    return covers ? [entry.id] : [];
  });
}

/** Strict: the cycles entry's dependency ids, required to be strings. */
function stringDependencyIds(entry: Record<string, unknown>): string[] {
  const dependencies = entry.dependencyIds;
  if (!Array.isArray(dependencies)) throw new TypeError("Cycles entries list their dependencies");
  expect(dependencies.every((id) => typeof id === "string")).toBe(true);
  return dependencies as string[];
}

describe.each(PROVED)("index from records initialized from constants (%s)", (name) => {
  it.each(MODES)("should publish known entry-to-return cycles in %s", (mode) => {
    const { cycles } = pathEvidence(name, mode);
    expectKnownBound(cycles, `${name}/${mode}: the store is proved inside the array`);
  });

  it.each(MODES)("should take nothing on trust for the store in %s", (mode) => {
    const { entry, entries } = pathEvidence(name, mode);
    expect(anyAssumptionsAtStore(name, entries)).toEqual([]);
    expect(anyReliedAssumptionIds(entry, entries)).toEqual([]);
  });
});

describe("index from a record with a field read from input", () => {
  it.each(MODES)("should never treat the store as proved inside the array in %s", (mode) => {
    const name: ProgramName = "record with an input field";
    const { entry, cycles, entries } = pathEvidence(name, mode);
    // A cycle claim is allowed only when it openly depends on an assumption
    // about this store; without one the store was wrongly treated as in-bounds.
    if (cycles.kind === "unknown") return;
    expectKnownBound(cycles, `control/${mode}`);
    const relied = stringDependencyIds(entry);
    expect(
      wellFormedAssumptionIdsAtStore(name, entries).some((id) => relied.includes(id)),
      `control/${mode}: a known bound must rely on a well-formed assumption at the store`,
    ).toBe(true);
  });
});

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
/** Store under test when the lane is a global. */
const GLOBAL_STORE = "grid.cells[word(lane) * 40 + word(column & 7)] = value;";
/** Store under test when the lane is a field of a borrowed record. */
const FIELD_STORE = "grid.cells[word(settings.lane) * 30 + word(column & 7)] = value;";

/**
 * The lane that forms the index is stored from another stored value, so
 * bounding it means looking through that value's writers first. Globals: the
 * limit only ever holds 0 or 3, the lane is the limit plus one, so the index is
 * at most 4 * 40 + 7 = 167.
 * Keep this source identical to the serial runtime witness.
 */
const GLOBAL_SOURCE = `module Game;
${GRID}let limit: byte = 0;
let lane: byte = 0;
function plot(column: byte, value: byte): void {
  ${GLOBAL_STORE}
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  limit = 3;
  lane = limit + 1;
  plot(peek($C100), 1);
  plot(peek($C100) + 1, 2);
}
`;

/**
 * The same chain through the fields of a borrowed record: the limit field only
 * ever holds 0 or 4, the lane field is the limit plus one, so the index is at
 * most 5 * 30 + 7 = 157. In the control, the limit may also receive an input
 * byte, so the lane and the index are unbounded.
 * Keep this source identical to the serial runtime witness.
 */
function fieldSource(control: boolean): string {
  return `module Game;
${GRID}struct Config { limit: byte; lane: byte; }
let config: Config = { limit: 0, lane: 0 };
function plot(settings: const Config, column: byte, value: byte): void {
  ${FIELD_STORE}
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  config.limit = 4;
${control ? "  if (peek($C101) != 0) {\n    config.limit = peek($C102);\n  }\n" : ""}  config.lane = config.limit + 1;
  plot(config, peek($C100), 1);
  plot(config, peek($C100) + 1, 2);
}
`;
}

const PROGRAMS = {
  "global chain": { source: GLOBAL_SOURCE, store: GLOBAL_STORE },
  "field chain": { source: fieldSource(false), store: FIELD_STORE },
  "field chain with input limit": { source: fieldSource(true), store: FIELD_STORE },
} as const;
type ProgramName = keyof typeof PROGRAMS;
const PROVED: readonly ProgramName[] = ["global chain", "field chain"];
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

describe.each(PROVED)("index from a lane bounded through a constant limit (%s)", (name) => {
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

describe("index from a lane whose limit may hold an input byte", () => {
  it.each(MODES)("should never treat the store as proved inside the array in %s", (mode) => {
    const name: ProgramName = "field chain with input limit";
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

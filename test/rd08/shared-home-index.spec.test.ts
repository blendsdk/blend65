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
/** Store under test: the local offset is reloaded after a call and indexes the grid. */
const STORE = "grid.cells[word(offset) + 3] = value;";
/** The declaration whose home is time-shared with another function's variable. */
const OFFSET_DECLARATION = "let offset: byte";

/**
 * `stamp` stores a local offset, calls `tally`, then reloads the offset to
 * index the grid. `prepare` runs first; its parameter and locals hold
 * unmasked input bytes, and a compiler may give the offset the same home as
 * one of them at a different time. Only `stamp`'s own write reaches the
 * reload, because `prepare` has returned. In the bounded program the offset
 * is (a & 7) * 8, at most 56, so the index is at most 59 whatever the earlier
 * occupant held. In the control the offset is a * 8, which wraps up to 248
 * and can leave the 200-cell array.
 * Keep this source identical to the serial runtime witness.
 */
function source(control: boolean): string {
  return `module Game;
${GRID}place(at: $4300) let scratch: byte[16];
let total: byte = 0;
function prepare(seed: byte): void {
  let a1: byte = peek($C102);
  let a2: byte = peek($C103);
  let a3: byte = peek($C104);
  scratch[0] = a1 ^ seed;
  scratch[1] = a2 ^ seed;
  scratch[2] = a3 ^ seed;
}
function tally(): void {
  total = total + scratch[0];
}
function stamp(a: byte, value: byte): void {
  ${OFFSET_DECLARATION} = ${control ? "a * 8" : "(a & 7) * 8"};
  tally();
  ${STORE}
}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  prepare(peek($C101));
  stamp(peek($C100), 1);
}
`;
}

const PROGRAMS = {
  "bounded offset": { source: source(false), store: STORE },
  "unbounded offset": { source: source(true), store: STORE },
} as const;
type ProgramName = keyof typeof PROGRAMS;
const PROVED: readonly ProgramName[] = ["bounded offset"];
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

/** Every memory byte a published debug location gives to a symbol. */
function symbolAddresses(artifacts: Artifacts, index: number): Set<number> {
  const addresses = new Set<number>();
  const symbol = profileRecords(artifacts.debug.symbols)[index]!;
  const locations = profileRecords(artifacts.debug.locations);
  const indexes = Array.isArray(symbol.locationIndexes) ? symbol.locationIndexes : [];
  for (const locationIndex of indexes) {
    const availability = profileRecord(locations[locationIndex as number]?.availability);
    if (!Array.isArray(availability.pieces)) continue;
    for (const piece of profileRecords(availability.pieces)) {
      if (piece.kind !== "memory") continue;
      const { start, end } = profileRecord(piece.machine);
      if (typeof start === "number" && typeof end === "number")
        for (let address = start; address < end; address += 1) addresses.add(address);
    }
  }
  return addresses;
}

/**
 * Indexes of the published symbols of one kind whose source declaration
 * covers the single occurrence of `declaration` in the bounded program.
 */
function declaredSymbols(
  artifacts: Artifacts,
  kind: "local" | "parameter",
  declaration: string,
): number[] {
  const text = PROGRAMS["bounded offset"].source;
  const occurrence = text.indexOf(declaration);
  if (occurrence < 0 || text.indexOf(declaration, occurrence + 1) >= 0)
    throw new Error(`Expected one declaration ${declaration}`);
  const at = Buffer.byteLength(text.slice(0, occurrence));
  const length = Buffer.byteLength(declaration);
  const sources = profileRecords(artifacts.debug.sources);
  return profileRecords(artifacts.debug.symbols).flatMap((symbol, index) => {
    if (symbol.kind !== kind) return [];
    const origin = profileRecord(symbol.origin);
    if (origin.kind !== "source") return [];
    const span = profileRecord(origin.span);
    return typeof span.sourceIndex === "number" &&
      sources[span.sourceIndex]?.path === SOURCE_PATH &&
      typeof span.startByte === "number" &&
      typeof span.endByte === "number" &&
      span.startByte <= at &&
      span.endByte >= at + length
      ? [index]
      : [];
  });
}

/** `prepare`'s parameter and locals, each holding an unmasked input byte. */
const UNMASKED_OCCUPANTS = [
  ["parameter", "seed: byte"],
  ["local", "let a1: byte"],
  ["local", "let a2: byte"],
  ["local", "let a3: byte"],
] as const;

it.each(MODES)(
  "should time-share the offset's home with one of prepare's unmasked variables in %s",
  (mode) => {
    // Precondition: the witness only exercises an unbounded earlier occupant
    // if the offset's published home also holds one of prepare's variables,
    // each of which is written from an unmasked input byte.
    const artifacts = builds.get(`bounded offset:${mode}`);
    if (artifacts === undefined) throw new Error(`Missing bounded offset/${mode} build`);
    const offsets = declaredSymbols(artifacts, "local", OFFSET_DECLARATION);
    expect(offsets, "one published offset local").toHaveLength(1);
    const home = symbolAddresses(artifacts, offsets[0]!);
    expect(home.size, "the offset has a memory home").toBeGreaterThan(0);
    const sharers = UNMASKED_OCCUPANTS.flatMap(([kind, declaration]) => {
      const matches = declaredSymbols(artifacts, kind, declaration);
      expect(matches.length, `at most one published ${declaration}`).toBeLessThanOrEqual(1);
      return matches.some((index) =>
        [...symbolAddresses(artifacts, index)].some((address) => home.has(address)),
      )
        ? [declaration]
        : [];
    });
    expect(sharers, "one of prepare's unmasked variables shares the offset's home").not.toEqual([]);
  },
);

describe.each(PROVED)("index from a bounded local reloaded from a shared home (%s)", (name) => {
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

describe("index from an unbounded local reloaded from a shared home", () => {
  it.each(MODES)("should never treat the store as proved inside the array in %s", (mode) => {
    const name: ProgramName = "unbounded offset";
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

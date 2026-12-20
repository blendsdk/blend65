import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const PATH = "program.entry-to-return";
const MODES = ["none", "size", "balanced", "speed"] as const;
const SOURCE_PATH = "src/game.blend";

/** How the program chooses the byte it stores 9 into. */
type Variant = "index" | "raw" | "masked";

/** The single source line that performs the store under test. */
const STORE_LINE: Record<Variant, string> = {
  index: "grid.cells[index] = 9;",
  raw: "poke(peekw($C110), 9);",
  masked: "grid.cells[index] = 9;",
};

/**
 * A row and a column arrive in memory the program never writes, like game
 * state or an input device, and select one element of a 200-byte array.
 * Without the masks, `row * 40 + column` wraps through every sixteen-bit
 * value, so the unchecked store may address any byte of memory; the compiler
 * must neither drop it nor treat it as in bounds. With the masks, the same
 * arithmetic stays at or below 127 and is provably inside the array. The raw variant instead writes through an address read from memory
 * the program never writes. The earlier fixed store and the later read pin
 * the store's order.
 * Keep this source identical to the serial runtime witness.
 */
function source(variant: Variant): string {
  const selection =
    variant === "raw"
      ? ""
      : `  let row: word = peekw($C100)${variant === "masked" ? " & 3" : ""};
  let column: byte = peek($C102)${variant === "masked" ? " & 7" : ""};
  let index: word = row * 40 + word(column);
`;
  return `module Game;
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
place(at: $4100) let witness: byte;
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  grid.cells[40] = 5;
${selection}  ${STORE_LINE[variant]}
  witness = grid.cells[40];
}
`;
}

type Mode = (typeof MODES)[number];

/** The final entry-to-return cycles entry and every published cost entry. */
interface PathEvidence {
  readonly entry: Record<string, unknown>;
  readonly cycles: Record<string, unknown>;
  readonly entries: readonly Record<string, unknown>[];
}

/** Reconcile the final semantic path with the selected program's cost vector. */
async function pathEvidence(variant: Variant, optimization: Mode): Promise<PathEvidence> {
  return withProfileProject(source(variant), PROFILE, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    // The unproved-index case is only meaningful when no bounds check guards it.
    const inputs = profileRecord(artifacts.build.semanticInputs);
    expect(profileRecord(inputs.options).boundsCheck).toBe(false);
    expect(profileRecord(artifacts.costs.totals).programBytes).toBe(artifacts.prg.length - 2);
    const entries = profileRecords(artifacts.costs.entries);
    const paths = entries.filter((entry) => entry.kind === "cycles" && entry.pathId === PATH);
    expect(paths).toHaveLength(1);
    const entry = paths[0]!;
    const cycles = profileRecord(entry.cycles);
    expect(profileRecord(artifacts.costs.totals).pathCycles).toEqual([{ pathId: PATH, cycles }]);
    return { entry, cycles, entries };
  });
}

/** Known endpoints must be positive integral processor-clock counts. */
function clocks(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    throw new TypeError("Expected a positive integral clock count");
  return value;
}

/** Require an ordered pair of positive endpoints from an exact or range claim. */
function expectOrderedBound(cycles: Record<string, unknown>): void {
  expect(cycles.kind).toMatch(/^(exact|range)$/u);
  const minimum = clocks(cycles.kind === "exact" ? cycles.value : cycles.minimum);
  const maximum = clocks(cycles.kind === "exact" ? cycles.value : cycles.maximum);
  expect(maximum).toBeGreaterThanOrEqual(minimum);
}

/** UTF-8 byte range of the whole source line holding `needle`, without its newline. */
function lineSpan(text: string, needle: string): { start: number; end: number } {
  const at = text.indexOf(needle);
  if (at < 0 || text.indexOf(needle, at + 1) >= 0)
    throw new Error(`Expected exactly one source line containing ${needle}`);
  const lineStart = text.lastIndexOf("\n", at) + 1;
  const newline = text.indexOf("\n", at);
  const lineEnd = newline < 0 ? text.length : newline;
  return {
    start: Buffer.byteLength(text.slice(0, lineStart)),
    end: Buffer.byteLength(text.slice(0, lineEnd)),
  };
}

/** Whether a published source site lies on the given line of the game source. */
function onLine(site: unknown, line: { start: number; end: number }): boolean {
  const record = profileRecord(site);
  return (
    record.path === SOURCE_PATH &&
    typeof record.startByte === "number" &&
    typeof record.endByte === "number" &&
    record.startByte >= line.start &&
    record.endByte <= line.end &&
    record.startByte < record.endByte
  );
}

/** Assumption entries the cycles entry lists among its dependencies. */
function reliedAssumptions(evidence: PathEvidence): Record<string, unknown>[] {
  const dependencies = evidence.entry.dependencyIds;
  if (!Array.isArray(dependencies)) throw new TypeError("Cycles entries list their dependencies");
  return evidence.entries.filter(
    (entry) =>
      entry.kind === "assumption" &&
      typeof entry.id === "string" &&
      dependencies.includes(entry.id),
  );
}

describe.each(["index", "raw"] as const)("store whose target is not proved (%s)", (variant) => {
  it.each(MODES)(
    "should publish known entry-to-return cycles in %s",
    async (mode) => {
      const { cycles } = await pathEvidence(variant, mode);
      // The store may land on any program object or hardware register. Unless it
      // hits generated code, compiler storage, the stack or the system vectors,
      // where it lands cannot change how long this straight-line program runs.
      expect(cycles.kind, `${variant}/${mode}: one store at an input-derived address`).toMatch(
        /^(exact|range)$/u,
      );
      expectOrderedBound(cycles);
    },
    60_000,
  );

  it.each(MODES)(
    "should record the store as an assumption the cycle claim depends on in %s",
    async (mode) => {
      const evidence = await pathEvidence(variant, mode);
      const assumptions = evidence.entries.filter((entry) => entry.kind === "assumption");
      const line = lineSpan(source(variant), STORE_LINE[variant]);
      // The bound holds only while the store misses compiler-owned memory, so
      // the claim must say so and point at the store that it trusts.
      const atStore = assumptions.filter((entry) => {
        const sites = entry.sourceSites;
        return Array.isArray(sites) && sites.some((site) => onLine(site, line));
      });
      expect(
        atStore.length,
        `${variant}/${mode}: an assumption entry names the store's line; assumptions=${JSON.stringify(assumptions)}`,
      ).toBeGreaterThan(0);
      for (const entry of atStore) expect(typeof entry.id).toBe("string");
      const relied = reliedAssumptions(evidence).map((entry) => entry.id);
      expect(
        atStore.some((entry) => relied.includes(entry.id)),
        `${variant}/${mode}: cycles dependencyIds=${JSON.stringify(evidence.entry.dependencyIds)}`,
      ).toBe(true);
    },
    60_000,
  );
});

describe("store whose index is proved inside the array", () => {
  it.each(MODES)(
    "should publish known entry-to-return cycles in %s",
    async (mode) => {
      const { cycles } = await pathEvidence("masked", mode);
      expect(cycles.kind, `${mode}: the masked index is proved inside the array`).toMatch(
        /^(exact|range)$/u,
      );
      expectOrderedBound(cycles);
    },
    60_000,
  );

  it.each(MODES)(
    "should make the cycle claim depend on no assumption in %s",
    async (mode) => {
      const evidence = await pathEvidence("masked", mode);
      // A proved store needs nothing taken on trust.
      expect(reliedAssumptions(evidence), `masked/${mode}`).toEqual([]);
    },
    60_000,
  );
});

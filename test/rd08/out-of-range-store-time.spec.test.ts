import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { runPrg } from "../../packages/compiler/test-support/mos6502-model.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { libraryStartup } from "../rd05/source-library-fixture.js";

/**
 * A published entry-to-return time must be true for every input, or rely on
 * an assumption about the store that can leave its array.
 *
 * With bounds checks off, `list[a] = 1` with `a` read at run time can write
 * past the 40-byte array, and the compiler is free to place its own bytes
 * there, such as a saved stack pointer. Such a write can change what the
 * program does, so a time worked out as if the store stayed inside is not
 * true unless it says it relies on that. Each program is therefore run on a
 * 6502 model from its start-up entry for all 256 values of `a`: when it
 * publishes a known time without an assumption at the store, every run must
 * return, with a clock count inside the published bound. Nothing here relies
 * on where the compiler places the array or its own bytes.
 *
 * A program whose index provably stays inside the array must keep a known
 * time without such an assumption, so refusing every time is no answer.
 */

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "speed", "size", "balanced"] as const;
const ENTRY_TO_RETURN = "program.entry-to-return";
const SOURCE_PATH = "src/game.blend";
/** Where the program reads `a`. */
const INPUT = 0xc100;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/** `main` reads `a`, makes the one store and returns. */
function program(store: string): string {
  return `module Game;
let list: byte[40];
function main(): void {
  let a: byte = peek($C100);
  ${store}
}
`;
}

const CASES = [
  { name: "a byte index", store: "list[a] = 1;", proved: false },
  { name: "a word index plus 3", store: "list[word(a) + 3] = 1;", proved: false },
  // At most 31 and 34: inside the 40 bytes for every input.
  { name: "a masked byte index", store: "list[a & 31] = 1;", proved: true },
  { name: "a masked word index plus 3", store: "list[word(a & 31) + 3] = 1;", proved: true },
] as const;

const builds = new Map<string, Promise<Artifacts>>();

/** Build once per source and mode, without bounds checks. */
function build(source: string, mode: Mode): Promise<Artifacts> {
  const key = `${mode}\n${source}`;
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(source, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode, boundsCheck: false });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      expect(artifacts.memory.profileId).toBe(PROFILE);
      return artifacts;
    });
    builds.set(key, pending);
  }
  return pending;
}

/** The entry-to-return cycles entry, reconciled with the totals, and every cost entry. */
function pathEvidence(artifacts: Artifacts) {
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

/** The published bound as positive, ordered whole clocks, or null when it is unknown. */
function knownBound(cycles: Record<string, unknown>): readonly [number, number] | null {
  if (cycles.kind === "unknown") return null;
  expect(cycles.kind).toMatch(/^(exact|range)$/u);
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  if (
    typeof minimum !== "number" ||
    typeof maximum !== "number" ||
    !Number.isSafeInteger(minimum) ||
    !Number.isSafeInteger(maximum) ||
    minimum <= 0 ||
    maximum < minimum
  )
    throw new TypeError("Known bounds need positive, ordered whole clock endpoints");
  return [minimum, maximum];
}

/**
 * Ids of the assumption entries the cycles entry relies on whose source site
 * overlaps the store; `strict` also requires a well-formed site inside the
 * store's line.
 */
function reliedStoreAssumptions(
  source: string,
  store: string,
  entry: Record<string, unknown>,
  entries: readonly Record<string, unknown>[],
  strict: boolean,
): unknown[] {
  const at = source.indexOf(store);
  if (at < 0 || source.indexOf(store, at + 1) >= 0) throw new Error("Expected one store");
  const start = Buffer.byteLength(source.slice(0, at));
  const end = start + Buffer.byteLength(store);
  const line = {
    start: Buffer.byteLength(source.slice(0, source.lastIndexOf("\n", at) + 1)),
    end: Buffer.byteLength(source.slice(0, source.indexOf("\n", at))),
  };
  const dependencies = entry.dependencyIds;
  if (!Array.isArray(dependencies)) throw new TypeError("Cycles entries list their dependencies");
  return entries
    .filter((candidate) => {
      if (candidate.kind !== "assumption" || !dependencies.includes(candidate.id)) return false;
      if (!Array.isArray(candidate.sourceSites)) return false;
      return candidate.sourceSites.some((site) => {
        const { path, startByte, endByte } = profileRecord(site);
        if (path !== SOURCE_PATH || typeof startByte !== "number" || typeof endByte !== "number")
          return false;
        const overlaps = startByte < end && endByte > start;
        const wellFormed =
          Number.isSafeInteger(startByte) &&
          Number.isSafeInteger(endByte) &&
          startByte < endByte &&
          startByte >= line.start &&
          endByte <= line.end;
        return overlaps && (!strict || wellFormed);
      });
    })
    .map((candidate) => candidate.id);
}

/** Runs from the start-up entry for every value of `a` that do not return inside the bound. */
function runsOutsideBound(artifacts: Artifacts, [minimum, maximum]: readonly [number, number]) {
  const entry = libraryStartup(artifacts, "startup.entry");
  const outside: string[] = [];
  for (let a = 0; a < 256; a += 1) {
    try {
      const { clocks } = runPrg(artifacts.prg, entry, { [INPUT]: a }, 200_000, {});
      if (clocks === undefined || clocks < minimum || clocks > maximum)
        outside.push(`a=${a}: ${String(clocks)} clocks`);
    } catch (error) {
      outside.push(`a=${a}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return outside;
}

describe.each(CASES)("a store with $name", ({ store, proved }) => {
  const source = program(store);

  if (proved)
    it.each(MODES)(
      "should keep a known time without an assumption at the store in %s",
      async (mode) => {
        const { entry, cycles, entries } = pathEvidence(await build(source, mode));
        expect(knownBound(cycles), "a store proved inside the array keeps a known time").not.toBe(
          null,
        );
        expect(reliedStoreAssumptions(source, store, entry, entries, false)).toEqual([]);
      },
      120_000,
    );

  it.each(MODES)(
    "should publish a time that is true for every input or relies on the store in %s",
    async (mode) => {
      const artifacts = await build(source, mode);
      const { entry, cycles, entries } = pathEvidence(artifacts);
      const bound = knownBound(cycles);
      if (bound === null) return;
      if (reliedStoreAssumptions(source, store, entry, entries, true).length > 0) return;
      expect(
        runsOutsideBound(artifacts, bound),
        `inputs whose run does not return inside [${bound[0]}, ${bound[1]}]`,
      ).toEqual([]);
    },
    120_000,
  );
});

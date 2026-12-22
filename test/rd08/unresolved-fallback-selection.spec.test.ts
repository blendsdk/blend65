/**
 * When a timing is unknown, `size` and `speed` still publish a sensible build
 * and say that the timing could not be compared.
 *
 * - `size` publishes a build that no other feasible recorded candidate beats
 *   on the keys it can still compare: program bytes, then the ordered
 *   resources.
 * - `speed` publishes a build that no other optimized candidate beats on its
 *   own tie-break keys, the ordered resources and then program bytes, so an
 *   unknown timing never makes it fall back to a smaller unoptimized build.
 * - An unknown timing is neither a tie nor a win. When it blocks the mode's
 *   ordering, the decision lists it as incomparable, and an exact tie is
 *   claimed only between fully known, identical cost vectors. `size` reaches
 *   timing only when its leading candidates tie on bytes and every resource;
 *   `speed` compares timing first, so any two feasible candidates reach it.
 * - With every timing known, each mode resolves by its normal rule and lists
 *   nothing as incomparable.
 *
 * The unknown timing comes from a store through an index the program computed
 * from an input word; the record reads repeat the same field through a
 * borrowed record, which offers a second, smaller rebuild.
 */
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["size", "speed"] as const;

type Mode = (typeof MODES)[number];
type ProgramName = "unknown timing" | "known timing";
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/** The unknown-timing witness, or the control whose index is masked into the grid. */
function source(name: ProgramName): string {
  const index = name === "known timing" ? "slot & 255" : "slot";
  return `module Game;
struct Rec { a: byte; b: byte; c: byte; }
place(at: $4000) let grid: byte[256];
place(at: $4100) let slot: word;
place(at: $4110) let object: Rec;
place(at: $4120) let other: Rec;
function show(r: const Rec): void {
  poke($C200, r.b);
  if (r.b == 0) { poke($C201, 17); poke($C205, r.b); } else { poke($C202, 34); poke($C205, r.b); }
}
function main(): void {
  slot = peekw($C100) * 3;
  grid[${index}] |= 1;
  show(object);
  show(other);
}
`;
}

const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const name of ["unknown timing", "known timing"] as const)
    for (const optimization of MODES)
      await withProfileProject(source(name), PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${name}:${optimization}`, await readProfileArtifacts(built));
      });
}, 300_000);

/** One feasible recorded candidate with its complete, validated cost vector. */
interface Candidate {
  readonly id: string;
  readonly bytes: number;
  /** Resource identities and values in published order. */
  readonly resources: readonly (readonly [string, number])[];
  /** Worst-case clocks per path, or `undefined` while that path is unknown. */
  readonly paths: ReadonlyMap<string, number | undefined>;
}

/** A nonnegative safe integer, or a type error instead of a guessed value. */
function count(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${label} needs a nonnegative safe integer`);
  return value;
}

/** Validate one published cost vector. */
function candidate(id: string, vector: unknown): Candidate {
  const record = profileRecord(vector);
  const resources = profileRecords(record.resources).map(
    ({ kind, id: resource, value }) =>
      [`${String(kind)}:${String(resource)}`, count(value, id)] as const,
  );
  const paths = new Map<string, number | undefined>();
  for (const { pathId, cycles } of profileRecords(record.pathCycles)) {
    if (typeof pathId !== "string" || paths.has(pathId))
      throw new TypeError(`${id} needs unique string path IDs`);
    const bound = profileRecord(cycles);
    if (bound.kind === "unknown") paths.set(pathId, undefined);
    else if (bound.kind === "exact") paths.set(pathId, count(bound.value, pathId));
    else if (bound.kind === "range") paths.set(pathId, count(bound.maximum, pathId));
    else throw new TypeError(`${id} path ${pathId} has an unrecognized bound`);
  }
  expect(paths.size, `${id} publishes at least one path`).toBeGreaterThan(0);
  return { id, bytes: count(record.programBytes, id), resources, paths };
}

/** The mode's single whole-program decision, its feasible candidates and its selection. */
function decision(name: ProgramName, mode: Mode) {
  const artifacts = builds.get(`${name}:${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  const decisions = profileRecords(artifacts.costs.decisions).filter(
    (record) => record.mode === mode,
  );
  expect(decisions, `${name}/${mode}: one whole-program decision`).toHaveLength(1);
  const record = decisions[0]!;
  const feasible = profileRecords(record.candidates).flatMap((entry) => {
    const feasibility = profileRecord(entry.feasibility);
    if (feasibility.kind !== "feasible") return [];
    if (typeof entry.id !== "string") throw new TypeError("Candidate IDs must be strings");
    return [candidate(entry.id, feasibility.vector)];
  });
  const { baselineCandidateId, selectedCandidateId } = record;
  if (typeof baselineCandidateId !== "string" || typeof selectedCandidateId !== "string")
    throw new TypeError("A decision names its baseline and selection");
  // The baseline of an optimized mode may itself be an optimized recipe; only
  // the unoptimized build is excluded here.
  const optimized = feasible.filter(({ id }) => !id.endsWith(":none"));
  const selected = feasible.filter(({ id }) => id === selectedCandidateId);
  expect(selected, `${name}/${mode}: the selection is one feasible candidate`).toHaveLength(1);
  // The selected candidate is the build actually published.
  expect(profileRecord(artifacts.costs.totals), `${name}/${mode}: published totals`).toEqual(
    profileRecord(
      profileRecord(
        profileRecords(record.candidates).find(({ id }) => id === selectedCandidateId)!.feasibility,
      ).vector,
    ),
  );
  return { record, feasible, optimized, selected: selected[0]! };
}

/** Lexicographic comparison: negative when `left` is better (smaller). */
function compare(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1)
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  return left.length - right.length;
}

/** Program bytes, then the ordered resources. */
function sizeKeys(entry: Candidate): number[] {
  return [entry.bytes, ...entry.resources.map(([, value]) => value)];
}

/** The ordered resources, then program bytes. */
function resourceKeys(entry: Candidate): number[] {
  return [...entry.resources.map(([, value]) => value), entry.bytes];
}

/** Known worst-case clocks sorted from worst to best. */
function worstFirst(entry: Candidate): number[] {
  return [...entry.paths.values()]
    .map((value) => {
      if (value === undefined) throw new TypeError(`${entry.id} has an unknown path`);
      return value;
    })
    .sort((left, right) => right - left);
}

/** Every path ID that is unknown in some feasible candidate. */
function unknownPaths(feasible: readonly Candidate[]): string[] {
  return [
    ...new Set(
      feasible.flatMap((entry) =>
        [...entry.paths].flatMap(([pathId, value]) => (value === undefined ? [pathId] : [])),
      ),
    ),
  ].sort();
}

/**
 * Unknown timings that block the mode's ordering, derived from the published
 * vectors rather than from the decision's own report.
 */
function blockingUnknownPaths(mode: Mode, feasible: readonly Candidate[]): string[] {
  if (feasible.length < 2) return [];
  if (mode === "speed") return unknownPaths(feasible);
  const best = feasible.reduce((leader, entry) =>
    compare(sizeKeys(entry), sizeKeys(leader)) < 0 ? entry : leader,
  );
  const leading = feasible.filter((entry) => compare(sizeKeys(entry), sizeKeys(best)) === 0);
  return leading.length < 2 ? [] : unknownPaths(leading);
}

/** Require that `selected` is not beaten by any of `rivals` under `keys`. */
function expectUnbeaten(
  selected: Candidate,
  rivals: readonly Candidate[],
  keys: (entry: Candidate) => number[],
  label: string,
): void {
  for (const rival of rivals) {
    expect(
      rival.resources.map(([key]) => key),
      `${label}: ${rival.id} publishes the same resources`,
    ).toEqual(selected.resources.map(([key]) => key));
    expect(
      compare(keys(rival), keys(selected)),
      `${label}: ${rival.id} ${JSON.stringify(keys(rival))} against published ${selected.id} ${JSON.stringify(keys(selected))}`,
    ).toBeGreaterThanOrEqual(0);
  }
}

/** An exact tie is claimed only between fully known, identical cost vectors. */
function expectHonestTie(record: Record<string, unknown>, feasible: readonly Candidate[]): void {
  const tie = profileRecord(record.tieBreak);
  if (tie.kind === "none") return;
  expect(tie.kind).toBe("stableId");
  if (!Array.isArray(tie.candidateIds)) throw new TypeError("A tie lists its candidates");
  const tied = tie.candidateIds.map((id) => {
    const entry = feasible.find((candidate) => candidate.id === id);
    if (entry === undefined) throw new Error(`Tied candidate ${String(id)} is not feasible`);
    return entry;
  });
  expect(tied.length, "a tie involves at least two candidates").toBeGreaterThan(1);
  for (const entry of tied) {
    expect(unknownPaths([entry]), `${entry.id}: no tie on an unknown timing`).toEqual([]);
    expect([...sizeKeys(entry), ...worstFirst(entry)]).toEqual([
      ...sizeKeys(tied[0]!),
      ...worstFirst(tied[0]!),
    ]);
  }
}

describe("unknown timing", () => {
  it.each(MODES)(
    "should qualify the witness: an unknown timing and two optimized candidates of different size in %s",
    (mode) => {
      // Witness qualification, not a requirement: without these the rules below
      // would have nothing to order.
      const { feasible, optimized } = decision("unknown timing", mode);
      expect(
        unknownPaths(feasible).length,
        `${mode}: some feasible candidate publishes an unknown timing`,
      ).toBeGreaterThan(0);
      expect(
        new Set(optimized.map(({ bytes }) => bytes)).size,
        `${mode}: optimized candidates ${optimized.map(({ id, bytes }) => `${id}=${bytes}`).join(", ")}`,
      ).toBeGreaterThanOrEqual(2);
    },
  );

  it("should publish a size build no feasible candidate beats on bytes, then resources", () => {
    const { feasible, selected } = decision("unknown timing", "size");
    expectUnbeaten(selected, feasible, sizeKeys, "size");
  });

  it("should publish the best optimized speed build on resources, then bytes", () => {
    const { optimized, selected } = decision("unknown timing", "speed");
    if (optimized.length > 0)
      expect(
        optimized.map(({ id }) => id),
        "speed does not fall back to the unoptimized build",
      ).toContain(selected.id);
    expectUnbeaten(selected, optimized, resourceKeys, "speed");
  });

  it.each(MODES)(
    "should list every unknown timing that blocks the ordering as incomparable and claim no tie on it in %s",
    (mode) => {
      const { record, feasible } = decision("unknown timing", mode);
      if (!Array.isArray(record.incomparableComponents))
        throw new TypeError("A decision lists its incomparable components");
      expect(record.incomparableComponents, `${mode}: incomparable components`).toEqual(
        expect.arrayContaining(blockingUnknownPaths(mode, feasible).map((pathId) => `T:${pathId}`)),
      );
      expectHonestTie(record, feasible);
    },
  );
});

describe("known timing", () => {
  it.each(MODES)(
    "should qualify the control: every timing known and at least two feasible candidates in %s",
    (mode) => {
      const { feasible } = decision("known timing", mode);
      expect(unknownPaths(feasible), `${mode}: unknown timings`).toEqual([]);
      expect(feasible.length, `${mode}: feasible candidates`).toBeGreaterThanOrEqual(2);
    },
  );

  it.each(MODES)("should resolve by the normal rule with nothing incomparable in %s", (mode) => {
    const { record, feasible, selected } = decision("known timing", mode);
    expect(record.incomparableComponents, `${mode}: incomparable components`).toEqual([]);
    const keys =
      mode === "size"
        ? (entry: Candidate) => [...sizeKeys(entry), ...worstFirst(entry)]
        : (entry: Candidate) => [...worstFirst(entry), ...resourceKeys(entry)];
    expectUnbeaten(selected, feasible, keys, mode);
    expectHonestTie(record, feasible);
  });
});

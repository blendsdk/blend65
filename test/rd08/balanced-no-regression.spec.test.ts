import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { expectLibraryAccounting } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
// The runtime witness uses this same source, including its compiler-placed array.
const SOURCE = `module Game;
let rows: byte[8] = [;0];
function work(): void {
  for (let i: word = 0; i < 8; i += 1) { rows[i] = 7; }
}
function main(): void { work(); }
`;
// Every other build of this loop is shorter and faster, and needs a byte of zero page for it.
const REGRESSING = `module Game;
function main(): void {
  for (let i: byte = 0; i < 4; i += 1) { poke($D020, i); }
}
`;
// Some builds of this one trade zero page for bytes and cycles; another saves both for nothing.
const CALLS = `module Game;
let x: byte;
let result: byte;
function add(a: byte, b: byte): byte { return a + b; }
function main(): void { result = add(x, 7) + add(x, 8); }
`;
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
/** Preserve interval endpoints instead of treating an unknown bound as zero. */
type Interval = readonly [minimum: number, maximum: number];
/** Complete components keyed by identity; null preserves an honestly unknown term. */
type Components = ReadonlyMap<string, Interval | null>;
/** One feasible candidate read only from the public cost report. */
interface Candidate {
  readonly id: string;
  readonly vector: Record<string, unknown>;
  readonly components: Components;
}
const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const [name, source] of [
    ["winner", SOURCE],
    ["regressing", REGRESSING],
    ["calls", CALLS],
  ] as const) {
    for (const optimization of ["none", "balanced"] as const) {
      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${name}:${optimization}`, await readProfileArtifacts(built));
      });
    }
  }
}, 180_000);

/** Require complete builds and independently reconcile their emitted byte charge. */
function artifactsFor(name: string, mode: string): Artifacts {
  const artifacts = builds.get(`${name}:${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}:${mode} build`);
  expectLibraryAccounting(artifacts);
  return artifacts;
}

/** Reject missing, fractional, negative or otherwise invalid numeric evidence. */
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError("Expected a nonnegative integral cost");
  return value;
}

/** Both fixtures return along one path; unavailable timing does not invalidate a candidate. */
function components(vector: Record<string, unknown>): Components {
  const result = new Map<string, Interval | null>();
  const bytes = integer(vector.programBytes);
  result.set("B", [bytes, bytes]);
  const paths = profileRecords(vector.pathCycles);
  expect(paths).toHaveLength(1);
  expect(paths[0]!.pathId).toBe("program.entry-to-return");
  const cycles = profileRecord(paths[0]!.cycles);
  const pathKey = `T:${String(paths[0]!.pathId)}`;
  if (cycles.kind === "unknown") {
    result.set(pathKey, null);
  } else {
    expect(cycles.kind, "cycle evidence must have a valid measurement kind").toMatch(
      /^(exact|range)$/u,
    );
    const low = integer(cycles.kind === "exact" ? cycles.value : cycles.minimum);
    const high = integer(cycles.kind === "exact" ? cycles.value : cycles.maximum);
    expect(high).toBeGreaterThanOrEqual(low);
    result.set(pathKey, [low, high]);
  }
  const resources = profileRecords(vector.resources);
  expect(resources.slice(0, 4).map((row) => [row.kind, row.id])).toEqual([
    ["standard", "zeroPage"],
    ["standard", "residentRam"],
    ["standard", "hardwareStack"],
    ["standard", "scratch"],
  ]);
  for (const resource of resources) {
    if (typeof resource.kind !== "string" || typeof resource.id !== "string")
      throw new TypeError("Resources need stable identities");
    const key = `R:${resource.kind}:${resource.id}`;
    expect(result.has(key), "duplicate resource components are invalid").toBe(false);
    const value = integer(resource.value);
    result.set(key, [value, value]);
  }
  return result;
}

/**
 * Equal intervals tie. Otherwise a winner's worst bound must not exceed the
 * other's best bound; overlapping unequal ranges do not prove an ordering.
 * An unknown term on either side cannot establish even a weak comparison.
 */
function noWorse(left: Components, right: Components, requireStrict = false): boolean {
  expect([...left.keys()].sort()).toEqual([...right.keys()].sort());
  let strict = false;
  for (const [key, a] of left) {
    const b = right.get(key);
    if (b === undefined) throw new TypeError("Missing comparison component");
    if (a === null || b === null) return false;
    if (a[0] === b[0] && a[1] === b[1]) continue;
    if (a[1] > b[0]) return false;
    if (a[1] < b[0]) strict = true;
  }
  return !requireStrict || strict;
}

/** An unavailable term is not itself proof of a regression; require a known strict gap. */
function hasRegression(candidate: Components, baseline: Components): boolean {
  return [...candidate].some(([key, value]) => {
    const other = baseline.get(key);
    return value !== null && other !== null && other !== undefined && value[0] > other[1];
  });
}

/** Filter against the baseline before asking which competitor dominates the rest. */
function frontier(name: string) {
  const artifacts = artifactsFor(name, "balanced");
  const decisions = profileRecords(artifacts.costs.decisions).filter(
    (row) => row.id === "balanced.whole-program",
  );
  expect(decisions).toHaveLength(1);
  const decision = decisions[0]!;
  const feasible: Candidate[] = profileRecords(decision.candidates).flatMap((candidate) => {
    const feasibility = profileRecord(candidate.feasibility);
    if (feasibility.kind !== "feasible") return [];
    if (typeof candidate.id !== "string") throw new TypeError("Expected a stable candidate ID");
    const vector = profileRecord(feasibility.vector);
    return [{ id: candidate.id, vector, components: components(vector) }];
  });
  expect(feasible.length, "the baseline must have real alternatives").toBeGreaterThan(1);
  expect(new Set(feasible.map((candidate) => candidate.id)).size).toBe(feasible.length);
  const baselines = feasible.filter((candidate) => candidate.id === decision.baselineCandidateId);
  expect(baselines).toHaveLength(1);
  const baseline = baselines[0]!;
  expect(baseline.vector).toEqual(artifactsFor(name, "none").costs.totals);
  const selected = feasible.filter((candidate) => candidate.id === decision.selectedCandidateId);
  expect(selected).toHaveLength(1);
  expect(selected[0]!.vector).toEqual(artifacts.costs.totals);
  const competitors = feasible.filter((candidate) =>
    noWorse(candidate.components, baseline.components),
  );
  const winners = competitors
    .filter(
      (candidate) =>
        noWorse(candidate.components, baseline.components, true) &&
        competitors.every((other) => noWorse(candidate.components, other.components)),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { artifacts, decision, feasible, baseline, competitors, winners };
}

it("should expose a no-regression winner and a regressing alternative with a cheaper resource", () => {
  const { feasible, baseline, winners } = frontier("winner");
  expect(winners.length, "the fixture needs a genuine no-regression winner").toBeGreaterThan(0);
  const winner = winners[0]!;
  const blockers = feasible.filter(
    (candidate) =>
      hasRegression(candidate.components, baseline.components) &&
      [...candidate.components].some(([key, value]) => {
        const other = winner.components.get(key);
        return (
          key.startsWith("R:") &&
          value !== null &&
          other !== null &&
          other !== undefined &&
          value[1] < other[0]
        );
      }),
  );
  expect(
    blockers.length,
    "a regressing candidate must tempt the old competitor rule",
  ).toBeGreaterThan(0);
  expect(noWorse(winner.components, baseline.components, true)).toBe(true);
});

it("should select the no-regression winner without letting regressing alternatives block it", () => {
  const { artifacts, decision, winners } = frontier("winner");
  expect(winners.length, "the fixture needs a genuine no-regression winner").toBeGreaterThan(0);
  // IDs settle only complete cost ties; they never settle a resource tradeoff.
  for (const tied of winners) expect([...tied.components]).toEqual([...winners[0]!.components]);
  expect(decision.selectedCandidateId).toBe(winners[0]!.id);
  const ids = winners.map((candidate) => candidate.id);
  expect(decision.tieBreak).toEqual(
    ids.length === 1 ? { kind: "none" } : { kind: "stableId", candidateIds: ids },
  );
  expect(artifacts.costs.totals).toEqual(winners[0]!.vector);
  expect(artifacts.prg).not.toEqual(artifactsFor("winner", "none").prg);
});

it("should retain none when every alternative has a proved regression", () => {
  const { artifacts, decision, feasible, baseline, competitors, winners } = frontier("regressing");
  for (const candidate of feasible.filter((row) => row.id !== baseline.id)) {
    expect(
      hasRegression(candidate.components, baseline.components),
      "every alternative needs an actual regressing component",
    ).toBe(true);
  }
  expect(competitors.map((candidate) => candidate.id)).toEqual([baseline.id]);
  expect(winners).toHaveLength(0);
  expect(decision.selectedCandidateId).toBe(baseline.id);
  expect(artifacts.prg).toEqual(artifactsFor("regressing", "none").prg);
});

it("should replace none only by a build that is better without any regression", () => {
  const { artifacts, decision, feasible, baseline, winners } = frontier("calls");
  expect(
    feasible.some((candidate) => hasRegression(candidate.components, baseline.components)),
    "a build that needs more of something must be on offer",
  ).toBe(true);
  expect(winners.map((candidate) => candidate.id)).toEqual([decision.selectedCandidateId]);
  expect(noWorse(winners[0]!.components, baseline.components, true)).toBe(true);
  expect(artifacts.prg).not.toEqual(artifactsFor("calls", "none").prg);
});

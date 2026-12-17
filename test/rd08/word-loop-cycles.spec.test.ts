import { beforeAll, expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const PATH = "program.entry-to-return";
const MODES = ["none", "size", "balanced", "speed"] as const;
// Keep all three source fixtures identical to the serial runtime witnesses.
const SOURCE = `module Game;
place(at: $4000) let cells: byte[8000];
let value: byte;
function work(): void {
  for (let i: word = 0; i < 8000; i += 1) {
    value = 0;
    cells[i] = value;
  }
  for (let row: word = 0; row < 8000; row += 320) { cells[row] = 7; }
}
function main(): void { asm_sei(); work(); }
`;
const CONTROL = `module Game;
place(at: $4000) let cells: byte[8000];
function main(): void {
  asm_sei();
  let bound: word = peekw($C000);
  for (let i: word = 0; i < bound; i += 1) { cells[i] = 0; }
}
`;
// With zero input, update 205 wraps the counter; a separate exit caps trips at 206.
const WRAPPING_CONTROL = `module Game;
place(at: $C100) let last: word;
function main(): void {
  let trips: word = 0;
  for (let w: word = 0; w < 65535; w += 320) {
    last = w;
    if (peek($C000) != 0) { return; }
    trips += 1;
    if (trips == 206) { return; }
  }
}
`;
type Artifacts = Awaited<ReturnType<typeof buildProfileSource>>;
const counted = new Map<string, Artifacts>();
const controls = new Map<string, Artifacts>();
const wrapping = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const mode of MODES) {
    counted.set(mode, await buildProfileSource(SOURCE, PROFILE, mode));
    controls.set(mode, await buildProfileSource(CONTROL, PROFILE, mode));
    wrapping.set(mode, await buildProfileSource(WRAPPING_CONTROL, PROFILE, mode));
  }
}, 180_000);

/** Reject missing, fractional or negative cost components. */
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError("Expected a nonnegative integral cost");
  return value;
}

/** Require actual builds and reconcile logical program bytes with the PRG payload. */
function artifactsFor(builds: ReadonlyMap<string, Artifacts>, mode: string): Artifacts {
  const artifacts = builds.get(mode);
  if (artifacts === undefined) throw new Error(`Missing ${mode} build`);
  expect(profileRecord(artifacts.costs.totals).programBytes).toBe(artifacts.prg.length - 2);
  return artifacts;
}

/** Require the final cycle entry and the selected cost vector to agree. */
function entryCycles(artifacts: Artifacts): Record<string, unknown> {
  const entries = profileRecords(artifacts.costs.entries).filter(
    (entry) => entry.kind === "cycles" && entry.pathId === PATH,
  );
  expect(entries).toHaveLength(1);
  const cycles = profileRecord(entries[0]!.cycles);
  expect(profileRecord(artifacts.costs.totals).pathCycles).toEqual([{ pathId: PATH, cycles }]);
  return cycles;
}

/** Preserve interval endpoints; overlapping unequal ranges cannot prove an ordering. */
function bounds(cycles: Record<string, unknown>): readonly [number, number] {
  expect(cycles.kind, "every feasible frontier candidate needs known cycles").toMatch(
    /^(exact|range)$/u,
  );
  const low = integer(cycles.kind === "exact" ? cycles.value : cycles.minimum);
  const high = integer(cycles.kind === "exact" ? cycles.value : cycles.maximum);
  expect(high).toBeGreaterThanOrEqual(low);
  return [low, high];
}

/** Read the only semantic path and all scarce resources in the profile's published order. */
function components(vector: Record<string, unknown>) {
  const paths = profileRecords(vector.pathCycles);
  expect(paths).toHaveLength(1);
  expect(paths[0]!.pathId).toBe(PATH);
  const resources = profileRecords(vector.resources);
  expect(resources.slice(0, 4).map((row) => row.id)).toEqual([
    "zeroPage",
    "residentRam",
    "hardwareStack",
    "scratch",
  ]);
  return {
    bytes: integer(vector.programBytes),
    cycles: bounds(profileRecord(paths[0]!.cycles)),
    resources: resources.map((row) => ({
      identity: `${String(row.kind)}:${String(row.id)}`,
      value: integer(row.value),
    })),
  };
}
type Components = ReturnType<typeof components>;
const INCOMPARABLE = "incomparable";

/** Compare only proven interval orderings, never guessing an overlap's relative cost. */
function compareCycles(left: Components, right: Components): number | typeof INCOMPARABLE {
  const [a, b] = left.cycles;
  const [c, d] = right.cycles;
  if (a === c && b === d) return 0;
  if (b <= c) return -1;
  if (d <= a) return 1;
  return INCOMPARABLE;
}

/** All candidates must describe the same capacities, not merely arrays of equal length. */
function resourceDeltas(left: Components, right: Components): number[] {
  expect(left.resources.map((row) => row.identity)).toEqual(
    right.resources.map((row) => row.identity),
  );
  return left.resources.map((row, index) => row.value - right.resources[index]!.value);
}

/** Read the actual feasible frontier; rejected candidates cannot influence selection. */
function frontier(mode: string) {
  const artifacts = artifactsFor(counted, mode);
  const decisions = profileRecords(artifacts.costs.decisions).filter(
    (decision) => decision.id === `${mode}.whole-program`,
  );
  expect(decisions).toHaveLength(1);
  const decision = decisions[0]!;
  const feasible = profileRecords(decision.candidates).flatMap((candidate) => {
    const feasibility = profileRecord(candidate.feasibility);
    if (feasibility.kind !== "feasible") return [];
    expect(candidate.id).toEqual(expect.any(String));
    const vector = profileRecord(feasibility.vector);
    return [{ id: String(candidate.id), vector, cost: components(vector) }];
  });
  expect(feasible.length, "a real competing frontier is required").toBeGreaterThan(1);
  const baseline = feasible.filter((candidate) => candidate.id === decision.baselineCandidateId);
  expect(baseline).toHaveLength(1);
  const selected = feasible.filter((candidate) => candidate.id === decision.selectedCandidateId);
  expect(selected).toHaveLength(1);
  expect(selected[0]!.vector).toEqual(artifacts.costs.totals);
  return { artifacts, decision, feasible, baseline: baseline[0]!, selected: selected[0]! };
}

/** Exact cost ties use the smallest stable ID and must disclose a tie-break. */
function expectWinner(decision: Record<string, unknown>, ids: string[]): void {
  expect(ids.length, "the fixture must supply an eligible winner").toBeGreaterThan(0);
  expect(decision.selectedCandidateId).toBe([...ids].sort()[0]);
  if (ids.length > 1) {
    const kind = profileRecord(decision.tieBreak).kind;
    expect(kind).toEqual(expect.any(String));
    expect(kind).not.toBe("none");
  }
}

it.each(MODES)(
  "should publish exact entry-to-return cycles for constant word loops in %s",
  (mode) => {
    const cycles = entryCycles(artifactsFor(counted, mode));
    expect(cycles.kind, `${mode}: deterministic ${PATH} must be exact`).toBe("exact");
    expect(integer(cycles.value)).toBeGreaterThan(0);
  },
);

it.each(["size", "balanced", "speed"] as const)(
  "should publish known cycles for every feasible counted-program candidate in %s",
  (mode) => {
    frontier(mode);
  },
);

it("should select the candidate that dominates none and the whole balanced frontier", () => {
  const { artifacts, decision, feasible, baseline } = frontier("balanced");
  expect(baseline.vector).toEqual(artifactsFor(counted, "none").costs.totals);
  const winners = feasible.filter(({ cost }) => {
    const noWorse = feasible.every((other) => {
      const cycles = compareCycles(cost, other.cost);
      return (
        cycles !== INCOMPARABLE &&
        cost.bytes <= other.cost.bytes &&
        cycles <= 0 &&
        resourceDeltas(cost, other.cost).every((delta) => delta <= 0)
      );
    });
    if (!noWorse) return false;
    const baselineCycles = compareCycles(cost, baseline.cost);
    const strict =
      cost.bytes < baseline.cost.bytes ||
      (baselineCycles !== INCOMPARABLE && baselineCycles < 0) ||
      resourceDeltas(cost, baseline.cost).some((delta) => delta < 0);
    return noWorse && strict;
  });
  expectWinner(
    decision,
    winners.map((candidate) => candidate.id),
  );
  expect(artifacts.prg, "the dominating winner must replace none's bytes").not.toEqual(
    artifactsFor(counted, "none").prg,
  );
});

it.each(["size", "speed"] as const)("should follow the complete %s frontier ordering", (mode) => {
  const { decision, feasible } = frontier(mode);
  const compare = (left: Components, right: Components): number | typeof INCOMPARABLE => {
    const resources = resourceDeltas(left, right).find((delta) => delta !== 0) ?? 0;
    if (mode === "size") return left.bytes - right.bytes || resources || compareCycles(left, right);
    const cycles = compareCycles(left, right);
    return cycles === INCOMPARABLE ? INCOMPARABLE : cycles || resources || left.bytes - right.bytes;
  };
  const winners = feasible.filter((candidate) =>
    feasible.every((other) => {
      const ordering = compare(candidate.cost, other.cost);
      return ordering !== INCOMPARABLE && ordering <= 0;
    }),
  );
  expectWinner(
    decision,
    winners.map((candidate) => candidate.id),
  );
});

it.each(MODES)("should publish well-formed runtime and wrapping control bounds in %s", (mode) => {
  for (const builds of [controls, wrapping]) {
    const cycles = entryCycles(artifactsFor(builds, mode));
    // Unknown is honest; known bounds are checked against execution in the serial witness.
    if (cycles.kind !== "unknown") bounds(cycles);
  }
});

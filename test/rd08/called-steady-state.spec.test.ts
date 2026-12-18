import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { expectLibraryAccounting } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "balanced", "speed", "size"] as const;
const CALLED = `function run(): void {
  while (true) {
    for (let i: word = 0; i < 8; i += 1) { cells[i] = 7; }
    poke($C280, peek($C300));
    poke($C2FF, 1);
  }
}`;

// Setup precedes a call into the endless routine. Both the setup and one
// iteration have finite, deterministic control, even though main never returns.
const SOURCE = `module Game;
place(at: $C100) let cells: byte[8];
${CALLED}
function main(): void {
  asm_sei();
  poke($C2FE, 42);
  run();
}
`;
const CONTROL = SOURCE.replace(
  "    poke($C2FF, 1);",
  "    poke($C2FF, 1);\n    if (peek($C301) != 0) { break; }",
);

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
const endless = new Map<string, Artifacts>();
const returning = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const optimization of MODES) {
    for (const [source, builds] of [
      [SOURCE, endless],
      [CONTROL, returning],
    ] as const) {
      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(optimization, await readProfileArtifacts(built));
      });
    }
  }
}, 180_000);

/** Fail closed when a public build is missing and reconcile its complete payload. */
function artifactsFor(builds: ReadonlyMap<string, Artifacts>, mode: string): Artifacts {
  const artifacts = builds.get(mode);
  if (artifacts === undefined) throw new Error(`Missing ${mode} build`);
  expectLibraryAccounting(artifacts);
  return artifacts;
}

/** Match both region IDs to the called declaration, without guessing its block index. */
function regionPaths(artifacts: Artifacts): Record<string, unknown>[] {
  const span = profileSpan(SOURCE, CALLED);
  const prefix = `function:src/game.blend:${span.start}:${span.end}:`;
  const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles);
  expect(paths).toHaveLength(2);
  const entries = paths.filter(
    (path) =>
      typeof path.pathId === "string" && path.pathId.startsWith(`steady-state.entry:${prefix}`),
  );
  expect(entries, "startup must lead to the endless body in run, not main").toHaveLength(1);
  const id = entries[0]!.pathId;
  if (typeof id !== "string") throw new TypeError("Missing startup region identity");
  const anchor = id.slice("steady-state.entry:".length);
  expect(anchor.slice(prefix.length)).toMatch(/^b\d+:while-body$/u);
  expect(paths.map((path) => path.pathId).sort()).toEqual(
    [`steady-state.entry:${anchor}`, `steady-state.iteration:${anchor}`].sort(),
  );
  const cycleEntries = profileRecords(artifacts.costs.entries).filter(
    (entry) => entry.kind === "cycles",
  );
  expect(cycleEntries).toHaveLength(2);
  for (const path of paths) {
    const matching = cycleEntries.filter((entry) => entry.pathId === path.pathId);
    expect(matching).toHaveLength(1);
    expect(matching[0]!.cycles).toEqual(path.cycles);
  }
  return paths;
}

/** Inclusive endpoints of one known cost component; scalar costs use equal endpoints. */
type Interval = readonly [minimum: number, maximum: number];

/** Unavailable or invalid numeric evidence cannot establish a dominance proof. */
function scalar(value: unknown): Interval | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? [value, value]
    : null;
}

/** Accept both numeric known-cycle forms without requiring an exact publication. */
function cycleInterval(value: unknown): Interval | null {
  const cycles = profileRecord(value);
  if (cycles.kind === "exact") return scalar(cycles.value);
  if (cycles.kind !== "range") return null;
  const minimum = scalar(cycles.minimum);
  const maximum = scalar(cycles.maximum);
  return minimum !== null && maximum !== null && minimum[0] <= maximum[0]
    ? [minimum[0], maximum[0]]
    : null;
}

/** Match complete B/T/R components by identity, not publication or worst-first order. */
function components(vector: Record<string, unknown>): Map<string, Interval> | null {
  const bytes = scalar(vector.programBytes);
  if (bytes === null) return null;
  const result = new Map<string, Interval>([["B", bytes]]);
  const paths = profileRecords(vector.pathCycles);
  if (paths.length !== 2) return null;
  const span = profileSpan(SOURCE, CALLED);
  const prefix = `steady-state.entry:function:src/game.blend:${span.start}:${span.end}:`;
  const entry = paths.find(
    (path) => typeof path.pathId === "string" && path.pathId.startsWith(prefix),
  );
  if (entry === undefined || typeof entry.pathId !== "string") return null;
  if (!/^b\d+:while-body$/u.test(entry.pathId.slice(prefix.length))) return null;
  const iteration = entry.pathId.replace("steady-state.entry:", "steady-state.iteration:");
  if (!paths.some((path) => path.pathId === iteration)) return null;
  for (const path of paths) {
    if (typeof path.pathId !== "string") return null;
    const cycles = cycleInterval(path.cycles);
    if (cycles === null) return null;
    result.set(`T:${path.pathId}`, cycles);
  }
  const resources = profileRecords(vector.resources);
  if (resources.length !== 4) return null;
  for (const id of ["zeroPage", "residentRam", "hardwareStack", "scratch"]) {
    const matches = resources.filter((row) => row.kind === "standard" && row.id === id);
    if (matches.length !== 1) return null;
    const value = scalar(matches[0]!.value);
    if (value === null) return null;
    result.set(`R:${id}`, value);
  }
  return result;
}

/**
 * Equal intervals tie; otherwise the proposed winner's worst case must not exceed
 * the competitor's best case. Overlap without equality disqualifies this proposal,
 * not the search through other candidates. Strictness needs a proved strict gap.
 */
function dominates(
  candidate: Map<string, Interval> | null,
  competitor: Map<string, Interval> | null,
  requireStrict = false,
): boolean {
  if (candidate === null || competitor === null || candidate.size !== competitor.size) return false;
  let strict = false;
  for (const [id, actual] of candidate) {
    const other = competitor.get(id);
    if (other === undefined) return false;
    if (actual[0] === other[0] && actual[1] === other[1]) continue;
    if (actual[1] > other[0]) return false;
    if (actual[1] < other[0]) strict = true;
  }
  return !requireStrict || strict;
}

/** Search every feasible balanced candidate, without prescribing its originating mode or win axis. */
function frontierWinners() {
  const selected = artifactsFor(endless, "balanced");
  const decisions = profileRecords(selected.costs.decisions).filter(
    (decision) => decision.id === "balanced.whole-program",
  );
  expect(decisions).toHaveLength(1);
  const decision = decisions[0]!;
  const feasible = profileRecords(decision.candidates).filter(
    (candidate) => profileRecord(candidate.feasibility).kind === "feasible",
  );
  const baseline = feasible.filter((candidate) => candidate.id === decision.baselineCandidateId);
  expect(baseline).toHaveLength(1);
  const baselineVector = profileRecord(profileRecord(baseline[0]!.feasibility).vector);
  expect(baselineVector).toEqual(artifactsFor(endless, "none").costs.totals);
  const baselineCosts = components(baselineVector);
  const candidates = feasible.map((candidate) => ({
    candidate,
    costs: components(profileRecord(profileRecord(candidate.feasibility).vector)),
  }));
  const winners = candidates
    .filter(
      (proposal) =>
        dominates(proposal.costs, baselineCosts, true) &&
        candidates.every((other) => dominates(proposal.costs, other.costs)),
    )
    .map(({ candidate }) => candidate);
  return { decision, winners, selected };
}

it.each(MODES)(
  "should publish known startup and iteration regions for the never-returning called routine in %s",
  (mode) => {
    const paths = regionPaths(artifactsFor(endless, mode));
    for (const path of paths) {
      // Raw input changes copied data, never control or instruction timing.
      const cycles = profileRecord(path.cycles);
      const interval = cycleInterval(cycles);
      expect(interval, `${String(path.pathId)} must have a valid known bound`).not.toBeNull();
      expect(interval?.[1]).toBeGreaterThan(0);
    }
    expect(paths.map((path) => path.pathId).sort()).toEqual(
      regionPaths(artifactsFor(endless, "none"))
        .map((path) => path.pathId)
        .sort(),
    );
  },
);

it.each(MODES)(
  "should keep entry-to-return when the called loop has a reachable break in %s",
  (mode) => {
    const artifacts = artifactsFor(returning, mode);
    const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles);
    expect(paths.map((path) => path.pathId)).toEqual(["program.entry-to-return"]);
    const entries = profileRecords(artifacts.costs.entries).filter(
      (entry) => entry.kind === "cycles",
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject(paths[0]!);
  },
);

it("should publish a feasible balanced candidate dominating the baseline and complete frontier", () => {
  expect(frontierWinners().winners.length, "a complete Pareto winner must exist").toBeGreaterThan(
    0,
  );
});

it("should select a complete Pareto winner, using the published stable-ID rule only for exact ties", () => {
  const { decision, winners, selected } = frontierWinners();
  expect(winners.length, "a complete Pareto winner must exist").toBeGreaterThan(0);
  const ids = winners
    .map((candidate) => {
      if (typeof candidate.id !== "string") throw new TypeError("Candidate IDs must be strings");
      return candidate.id;
    })
    .sort();
  expect(decision.selectedCandidateId).toBe(ids[0]);
  expect(decision.tieBreak).toEqual(
    ids.length === 1 ? { kind: "none" } : { kind: "stableId", candidateIds: ids },
  );
  const chosen = winners.find((candidate) => candidate.id === decision.selectedCandidateId);
  expect(chosen).toBeDefined();
  expect(profileRecord(chosen?.feasibility)).toEqual({
    kind: "feasible",
    vector: selected.costs.totals,
  });
});

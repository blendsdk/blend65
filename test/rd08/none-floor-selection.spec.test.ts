import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "balanced", "speed", "size"] as const;
const SELECTING = ["balanced", "speed", "size"] as const;
/** The ordered standard resources; profile-owned capacities follow in published order. */
const STANDARD_RESOURCES = ["zeroPage", "residentRam", "hardwareStack", "scratch"];

/**
 * Two programs whose unoptimized build is a real competitor:
 * - a routine clears a 1,000-byte placed array it receives by borrow, with a
 *   word counter;
 * - a never-returning program with a short startup whose loop body has an
 *   input-dependent trip count, so its iteration cost is unknown for every
 *   candidate while its startup cost is known.
 * The unoptimized build is a feasible candidate in every mode, so `size` and
 * `speed` can never need to publish something worse than it by their rules.
 */
const PROGRAMS = {
  "borrowed clear": `module Game;
place(at: $4000) let buffer: byte[1000];
function clear(target: byte[1000]): void {
  for (let i: word = 0; i < 1000; i += 1) { target[i] = 0; }
}
function main(): void {
  asm_sei();
  clear(buffer);
}
`,
  "unknown loop with known startup": `module Game;
place(at: $4000) let cells: byte[4];
function main(): void {
  asm_sei();
  cells[0] = 1;
  while (true) {
    let n: byte = peek($C100);
    for (let k: byte = 0; k < n; k += 1) { poke($C200, k); }
  }
}
`,
} as const;
type ProgramName = keyof typeof PROGRAMS;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const name of Object.keys(PROGRAMS) as ProgramName[])
    for (const optimization of MODES)
      await withProfileProject(PROGRAMS[name], PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${name}:${optimization}`, await readProfileArtifacts(built));
      });
}, 300_000);

/** Fail closed when a public build is missing. */
function artifactsFor(name: ProgramName, mode: Mode): Artifacts {
  const artifacts = builds.get(`${name}:${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  return artifacts;
}

/** The published cost vector of one build: bytes, ordered resources and path cycles. */
function costVector(artifacts: Artifacts) {
  const totals = profileRecord(artifacts.costs.totals);
  const bytes = totals.programBytes;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0)
    throw new TypeError("Program bytes must be a nonnegative safe integer");
  const resources = profileRecords(totals.resources);
  const valueOf = (row: Record<string, unknown>) => {
    if (typeof row.value !== "number" || !Number.isSafeInteger(row.value) || row.value < 0)
      throw new TypeError("Resources must be nonnegative safe integers");
    return row.value;
  };
  const ordered = [
    ...STANDARD_RESOURCES.map((id) => {
      const rows = resources.filter((row) => row.kind === "standard" && row.id === id);
      expect(rows, `standard resource ${id}`).toHaveLength(1);
      return valueOf(rows[0]!);
    }),
    ...resources.filter((row) => row.kind === "profile").map(valueOf),
  ];
  const routes = new Map<string, number | null>();
  for (const path of profileRecords(totals.pathCycles)) {
    if (typeof path.pathId !== "string") throw new TypeError("Path IDs must be strings");
    expect(routes.has(path.pathId), `unique path ${path.pathId}`).toBe(false);
    const cycles = profileRecord(path.cycles);
    const worst = cycles.kind === "exact" ? cycles.value : cycles.maximum;
    if (cycles.kind === "unknown") routes.set(path.pathId, null);
    else if (typeof worst === "number" && Number.isSafeInteger(worst) && worst >= 0)
      routes.set(path.pathId, worst);
    else throw new TypeError(`Malformed cycle bound for ${path.pathId}`);
  }
  expect(routes.size, "at least one published path").toBeGreaterThan(0);
  return { bytes, resources: ordered, routes };
}

/** Lexicographic comparison of equal-length vectors: negative, zero or positive. */
function compare(left: readonly number[], right: readonly number[]): number {
  expect(left.length).toBe(right.length);
  for (let index = 0; index < left.length; index += 1)
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  return 0;
}

/** The mode's whole-program decision. */
function decisionOf(name: ProgramName, mode: (typeof SELECTING)[number]) {
  const decisions = profileRecords(artifactsFor(name, mode).costs.decisions).filter(
    (decision) => decision.id === `${mode}.whole-program`,
  );
  expect(decisions, `${mode} whole-program decision`).toHaveLength(1);
  return decisions[0]!;
}

const NAMES = Object.keys(PROGRAMS) as ProgramName[];

/** Whether each published path of a cost vector has a known bound, by region kind. */
function regionKnowledge(pathCycles: unknown): { startup: boolean[]; iteration: boolean[] } {
  const result: { startup: boolean[]; iteration: boolean[] } = { startup: [], iteration: [] };
  for (const path of profileRecords(pathCycles)) {
    const known = profileRecord(path.cycles).kind !== "unknown";
    const id = String(path.pathId);
    if (id.startsWith("steady-state.entry:")) result.startup.push(known);
    else if (id.startsWith("steady-state.iteration:")) result.iteration.push(known);
  }
  return result;
}

it("should qualify the unknown-loop fixture: known startup, unknown iteration", () => {
  // Witness qualification, not a requirement that the loop stay unpriceable:
  // the speed rule is exercised only while every relevant build has a known
  // startup and an unknown iteration. If that stops holding, this fixture no
  // longer exercises the defect and must be replaced, not silently pass.
  const name: ProgramName = "unknown loop with known startup";
  const vectors = [
    {
      label: "none build",
      pathCycles: profileRecord(artifactsFor(name, "none").costs.totals).pathCycles,
    },
    ...SELECTING.flatMap((mode) =>
      profileRecords(decisionOf(name, mode).candidates).flatMap((candidate) => {
        const feasibility = profileRecord(candidate.feasibility);
        return feasibility.kind === "feasible"
          ? [
              {
                label: `${mode} candidate ${String(candidate.id)}`,
                pathCycles: profileRecord(feasibility.vector).pathCycles,
              },
            ]
          : [];
      }),
    ),
  ];
  for (const { label, pathCycles } of vectors)
    expect(
      regionKnowledge(pathCycles),
      `fixture no longer exercises the defect: ${label} needs a known startup and an unknown iteration`,
    ).toEqual({ startup: [true], iteration: [false] });
});

describe.each(NAMES)("%s", (name) => {
  it.each(["speed", "size"] as const)(
    "should record the unoptimized build among the %s candidates",
    (mode) => {
      // The unoptimized build is always feasible, so it is a competitor the
      // mode's rule must be able to keep.
      const noneTotals = profileRecord(artifactsFor(name, "none").costs.totals);
      const nones = profileRecords(decisionOf(name, mode).candidates).filter(
        (candidate) => typeof candidate.id === "string" && candidate.id.endsWith(":none"),
      );
      expect(nones, `${mode} candidates include the unoptimized build`).toHaveLength(1);
      expect(profileRecord(nones[0]!.feasibility)).toEqual({
        kind: "feasible",
        vector: {
          programBytes: noneTotals.programBytes,
          resources: noneTotals.resources,
          pathCycles: noneTotals.pathCycles,
        },
      });
    },
  );

  it("should report the same complete discovery inventory in balanced, speed and size", () => {
    // Every mode discovers the same candidates; only the selection rule differs.
    // The decision's candidate list is the complete inventory: it reports every
    // enumerated candidate, feasible or rejected. This compares identities only,
    // not which candidates are feasible or survive pruning.
    const ids = SELECTING.map((mode) =>
      profileRecords(decisionOf(name, mode).candidates)
        .map((candidate) => String(candidate.id))
        .sort(),
    );
    expect(ids[1], "speed against balanced").toEqual(ids[0]);
    expect(ids[2], "size against balanced").toEqual(ids[0]);
  });

  it("should never publish more bytes than the unoptimized build in size", () => {
    const none = costVector(artifactsFor(name, "none"));
    const size = costVector(artifactsFor(name, "size"));
    expect(size.bytes, "size program bytes against none").toBeLessThanOrEqual(none.bytes);
    // Equal bytes fall to the ordered resource vector.
    if (size.bytes === none.bytes)
      expect(
        compare(size.resources, none.resources),
        "size resources against none",
      ).toBeLessThanOrEqual(0);
  });

  it("should never publish a build slower than the unoptimized one in speed", () => {
    const none = costVector(artifactsFor(name, "none"));
    const speed = costVector(artifactsFor(name, "speed"));
    expect([...speed.routes.keys()].sort(), "same semantic paths").toEqual(
      [...none.routes.keys()].sort(),
    );
    // Only paths known on both sides are comparable; an unknown is neither a
    // win nor a loss. Compare their worst-to-best vectors: speed may be slower
    // on one path only if it is faster on a worse-ranked one.
    const comparable = [...none.routes.keys()].filter(
      (pathId) => none.routes.get(pathId) !== null && speed.routes.get(pathId) !== null,
    );
    const worstFirst = (routes: Map<string, number | null>) =>
      comparable.map((pathId) => routes.get(pathId)!).sort((a, b) => b - a);
    const cycles = compare(worstFirst(speed.routes), worstFirst(none.routes));
    expect(
      cycles,
      `speed ${worstFirst(speed.routes)} against none ${worstFirst(none.routes)}`,
    ).toBeLessThanOrEqual(0);
    // A cycle tie falls to the ordered resources, then bytes.
    if (cycles === 0) {
      const resources = compare(speed.resources, none.resources);
      expect(resources, "speed resources against none").toBeLessThanOrEqual(0);
      if (resources === 0)
        expect(speed.bytes, "speed bytes against none").toBeLessThanOrEqual(none.bytes);
    }
  });
});

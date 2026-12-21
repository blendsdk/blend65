import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const ENTRY_TO_RETURN = "program.entry-to-return";
const MODES = ["none", "balanced"] as const;
const SCALAR_RESOURCES = ["zeroPage", "residentRam", "hardwareStack", "scratch"] as const;

/**
 * A fixed counted fill, then a branch on an input byte into a sixteen-store
 * loop or a single store. Both arms return, so every input has its own
 * entry-to-return time.
 * Keep this source identical to the serial runtime witness.
 */
const ARMS_SOURCE = `module Game;
struct Guarded { before: byte; cells: byte[200]; after: byte; }
struct Trail { before: byte; cells: byte[16]; after: byte; }
place(at: $4000) let grid: Guarded;
place(at: $4100) let trail: Trail;
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  trail.before = $A5;
  trail.after = $5A;
  for (let i: word = 0; i < 200; i += 1) { grid.cells[i] = 7; }
  if (peek($C100) != 0) {
    for (let k: byte = 0; k < 16; k += 1) { trail.cells[k] = k; }
  } else {
    trail.cells[0] = $EE;
  }
}
`;

/**
 * The loop's trip count is the low nibble of an input byte, so the same
 * program runs zero to fifteen trips.
 * Keep this source identical to the serial runtime witness.
 */
const TRIPS_SOURCE = `module Game;
struct Row { before: byte; cells: byte[16]; after: byte; }
place(at: $4100) let row: Row;
function main(): void {
  asm_sei();
  row.before = $A5;
  row.after = $5A;
  let n: byte = peek($C100) & 15;
  for (let i: byte = 0; i < n; i += 1) { row.cells[i] = i + 1; }
}
`;

/** The endless routine that the startup program enters after its setup. */
const RUN = `function run(): void {
  while (true) {
    for (let i: word = 0; i < 64; i += 1) { grid.cells[i] = 7; }
    poke($C280, peek($C300));
  }
}`;

/**
 * Setup depends on an input byte, then the program enters a routine that
 * never returns. Startup ends at the first arrival in the endless loop body.
 * Keep this source identical to the serial runtime witness.
 */
const STARTUP_SOURCE = `module Game;
struct Guarded { before: byte; cells: byte[64]; after: byte; }
place(at: $4000) let grid: Guarded;
place(at: $4100) let mark: byte;
${RUN}
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  if (peek($C100) != 0) {
    for (let k: word = 0; k < 64; k += 1) { grid.cells[k] = 3; }
    mark = 1;
  } else {
    mark = 2;
  }
  run();
}
`;

/**
 * The only optimizable code is one loop whose trip count is the low three
 * bits of an input byte. A loop form with less work per trip but more setup
 * is faster on seven trips and slower on none, so a build can win on one
 * input route and lose on another: a selection must not make that trade.
 * Keep this source identical to the serial runtime witness.
 */
const CONTROL_SOURCE = `module Game;
struct Line { before: byte; cells: byte[8]; after: byte; }
place(at: $4000) let line: Line;
function main(): void {
  asm_sei();
  line.before = $A5;
  line.after = $5A;
  let n: byte = peek($C100) & 7;
  for (let i: byte = 0; i < n; i += 1) { line.cells[i] = i + 1; }
}
`;

const PROGRAMS = {
  arms: ARMS_SOURCE,
  trips: TRIPS_SOURCE,
  startup: STARTUP_SOURCE,
  control: CONTROL_SOURCE,
} as const;
type ProgramName = keyof typeof PROGRAMS;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const [name, source] of Object.entries(PROGRAMS) as [ProgramName, string][]) {
    for (const optimization of MODES) {
      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${name}:${optimization}`, await readProfileArtifacts(built));
      });
    }
  }
}, 300_000);

/** Fail closed when a public build is missing. */
function artifactsFor(name: ProgramName, mode: Mode): Artifacts {
  const artifacts = builds.get(`${name}:${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  return artifacts;
}

/** Positive integral clock endpoints of a known bound, or null when unknown. */
function knownBound(value: unknown): readonly [number, number] | null {
  const cycles = profileRecord(value);
  if (cycles.kind === "unknown") return null;
  expect(cycles.kind).toMatch(/^(exact|range)$/u);
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  for (const endpoint of [minimum, maximum])
    if (typeof endpoint !== "number" || !Number.isSafeInteger(endpoint) || endpoint <= 0)
      throw new TypeError("Known bounds need positive integral clock endpoints");
  expect(maximum).toBeGreaterThanOrEqual(minimum as number);
  return [minimum as number, maximum as number];
}

/** Published path classes of the startup program: one startup and one iteration region. */
function steadyStatePaths(): { entry: string; iteration: string } {
  const span = profileSpan(STARTUP_SOURCE, RUN);
  const anchor = `function:src/game.blend:${span.start}:${span.end}:`;
  const paths = profileRecords(
    profileRecord(artifactsFor("startup", "none").costs.totals).pathCycles,
  )
    .map((path) => path.pathId)
    .filter((id): id is string => typeof id === "string" && id.startsWith("steady-state.entry:"));
  expect(paths, "startup leads into the endless routine's loop body").toHaveLength(1);
  const suffix = paths[0]!.slice("steady-state.entry:".length);
  expect(suffix.startsWith(anchor)).toBe(true);
  expect(suffix.slice(anchor.length)).toMatch(/^b\d+:while-body$/u);
  return { entry: paths[0]!, iteration: `steady-state.iteration:${suffix}` };
}

/** Path classes every build of a program must publish. */
function expectedPaths(name: ProgramName): string[] {
  if (name !== "startup") return [ENTRY_TO_RETURN];
  const { entry, iteration } = steadyStatePaths();
  return [entry, iteration].sort();
}

/** The balanced whole-program decision with its baseline and selected candidates. */
function decisionOf(name: ProgramName): {
  baseline: Record<string, unknown>;
  selected: Record<string, unknown>;
} {
  const decisions = profileRecords(artifactsFor(name, "balanced").costs.decisions).filter(
    (decision) => decision.id === "balanced.whole-program",
  );
  expect(decisions).toHaveLength(1);
  const decision = decisions[0]!;
  const candidates = profileRecords(decision.candidates);
  const pick = (id: unknown) => {
    const matching = candidates.filter((candidate) => candidate.id === id);
    expect(matching, `candidate ${String(id)}`).toHaveLength(1);
    return matching[0]!;
  };
  return {
    baseline: pick(decision.baselineCandidateId),
    selected: pick(decision.selectedCandidateId),
  };
}

/** One standard resource value from a published cost vector. */
function resource(vector: Record<string, unknown>, id: string): number {
  const rows = profileRecords(vector.resources).filter(
    (row) => row.kind === "standard" && row.id === id,
  );
  expect(rows, id).toHaveLength(1);
  const value = rows[0]!.value;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`Invalid ${id} value`);
  return value;
}

const NAMES = Object.keys(PROGRAMS) as ProgramName[];

describe.each(NAMES)("%s", (name) => {
  it.each(MODES)("should publish reconciled path cycles and payload bytes in %s", (mode) => {
    const artifacts = artifactsFor(name, mode);
    const totals = profileRecord(artifacts.costs.totals);
    expect(totals.programBytes).toBe(artifacts.prg.length - 2);
    const paths = profileRecords(totals.pathCycles);
    expect(paths.map((path) => path.pathId).sort()).toEqual(expectedPaths(name));
    const entries = profileRecords(artifacts.costs.entries).filter(
      (entry) => entry.kind === "cycles",
    );
    expect(entries).toHaveLength(paths.length);
    for (const path of paths) {
      const matching = entries.filter((entry) => entry.pathId === path.pathId);
      expect(matching, String(path.pathId)).toHaveLength(1);
      expect(matching[0]!.cycles).toEqual(path.cycles);
      knownBound(path.cycles);
    }
  });

  it("should identify the selected balanced build consistently with its bytes and totals", () => {
    const { baseline, selected } = decisionOf(name);
    const none = artifactsFor(name, "none");
    const balanced = artifactsFor(name, "balanced");
    expect(profileRecord(baseline.feasibility)).toEqual({
      kind: "feasible",
      vector: none.costs.totals,
    });
    expect(profileRecord(selected.feasibility)).toEqual({
      kind: "feasible",
      vector: balanced.costs.totals,
    });
    const same = Buffer.compare(balanced.prg, none.prg) === 0;
    console.info(
      `${name}: balanced ${same ? "keeps the none build" : "selects a different build"}`,
    );
    if (selected.id === baseline.id)
      expect(same, "keeping the baseline keeps its bytes").toBe(true);
    if (!same) expect(selected.id).not.toBe(baseline.id);
  });

  it("should select a different balanced build only with complete known costs and no byte or resource regression", () => {
    const none = artifactsFor(name, "none");
    const balanced = artifactsFor(name, "balanced");
    if (Buffer.compare(balanced.prg, none.prg) === 0) return;
    // An unknown time cannot be compared with anything, so it can never justify
    // leaving the unoptimized build. Route-by-route timing is measured in VICE.
    for (const artifacts of [none, balanced])
      for (const path of profileRecords(profileRecord(artifacts.costs.totals).pathCycles))
        expect(knownBound(path.cycles), String(path.pathId)).not.toBeNull();
    const before = profileRecord(none.costs.totals);
    const after = profileRecord(balanced.costs.totals);
    expect(after.programBytes as number).toBeLessThanOrEqual(before.programBytes as number);
    for (const id of SCALAR_RESOURCES)
      expect(resource(after, id), id).toBeLessThanOrEqual(resource(before, id));
  });
});

it.each(MODES)(
  "should publish a known steady-state startup bound for the startup program in %s",
  (mode) => {
    const { entry } = steadyStatePaths();
    const paths = profileRecords(
      profileRecord(artifactsFor("startup", mode).costs.totals).pathCycles,
    );
    const matching = paths.filter((path) => path.pathId === entry);
    expect(matching).toHaveLength(1);
    // Both setup arms and the routine entry are finite, so their time is bounded.
    expect(knownBound(matching[0]!.cycles), `${mode}: startup to the loop body`).not.toBeNull();
  },
);

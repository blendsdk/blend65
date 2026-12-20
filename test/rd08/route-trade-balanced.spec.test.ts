import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const ENTRY_TO_RETURN = "program.entry-to-return";
const MODES = ["none", "balanced", "size", "speed"] as const;
/** Optimized builds that exist alongside the unoptimized one. */
const OPTIMIZED = ["size", "speed"] as const;

/**
 * An input byte chooses one of two arms that both do real work: a sixteen-trip
 * fill of one record, or four constant stores into another. A faster loop form
 * for the fill needs extra machine state that every route pays for, so the
 * fill arm becomes much faster while the store arm, whose own code is
 * unchanged, becomes slightly slower. The summed or average saving looks
 * favourable even though one route is slower than the unoptimized build.
 * Keep this source identical to the serial runtime witness.
 */
const ARMS_SOURCE = `module Game;
struct Pad { before: byte; cells: byte[16]; after: byte; }
place(at: $4200) let left: Pad;
place(at: $4300) let right: Pad;
function main(): void {
  asm_sei();
  if (peek($C100) != 0) {
    for (let i: byte = 0; i < 16; i += 1) { left.cells[i] = 7; }
  } else {
    right.cells[0] = 9; right.cells[1] = 8; right.cells[2] = 7; right.cells[3] = 6;
  }
}
`;

type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
const builds = new Map<Mode, Artifacts>();

beforeAll(async () => {
  for (const optimization of MODES)
    await withProfileProject(ARMS_SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      builds.set(optimization, await readProfileArtifacts(built));
    });
}, 300_000);

/** Fail closed when a public build is missing. */
function artifactsFor(mode: Mode): Artifacts {
  const artifacts = builds.get(mode);
  if (artifacts === undefined) throw new Error(`Missing ${mode} build`);
  return artifacts;
}

it.each(MODES)("should publish a reconciled entry-to-return path and payload in %s", (mode) => {
  const artifacts = artifactsFor(mode);
  // The witness is defined with unchecked indexing, the default.
  const inputs = profileRecord(artifacts.build.semanticInputs);
  expect(profileRecord(inputs.options).boundsCheck).toBe(false);
  const totals = profileRecord(artifacts.costs.totals);
  expect(totals.programBytes).toBe(artifacts.prg.length - 2);
  const paths = profileRecords(totals.pathCycles);
  expect(paths.map((path) => path.pathId)).toEqual([ENTRY_TO_RETURN]);
  const entries = profileRecords(artifacts.costs.entries).filter(
    (entry) => entry.kind === "cycles" && entry.pathId === ENTRY_TO_RETURN,
  );
  expect(entries).toHaveLength(1);
  expect(entries[0]!.cycles).toEqual(paths[0]!.cycles);
  const cycles = profileRecord(paths[0]!.cycles);
  if (cycles.kind === "unknown") return;
  expect(cycles.kind).toMatch(/^(exact|range)$/u);
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  for (const endpoint of [minimum, maximum])
    if (typeof endpoint !== "number" || !Number.isSafeInteger(endpoint) || endpoint <= 0)
      throw new TypeError("Known bounds need positive integral clock endpoints");
  expect(maximum as number).toBeGreaterThanOrEqual(minimum as number);
});

it("should have an optimized build that differs from the unoptimized build", () => {
  // Precondition: without a different optimized build there is no trade for
  // balanced to refuse, and keeping the unoptimized build would prove nothing.
  const none = artifactsFor("none");
  const differing = OPTIMIZED.filter(
    (mode) => Buffer.compare(artifactsFor(mode).prg, none.prg) !== 0,
  );
  expect(differing, "size or speed builds a different program").not.toEqual([]);
});

it("should keep the unoptimized build in balanced", () => {
  const none = artifactsFor("none");
  const balanced = artifactsFor("balanced");
  const decisions = profileRecords(balanced.costs.decisions).filter(
    (decision) => decision.id === "balanced.whole-program",
  );
  expect(decisions).toHaveLength(1);
  const decision = decisions[0]!;
  // One arm is slower in the optimized form, so no optimized candidate may be
  // chosen, however large its saving on the other arm.
  expect(typeof decision.baselineCandidateId).toBe("string");
  expect(String(decision.baselineCandidateId).endsWith(":none")).toBe(true);
  expect(decision.selectedCandidateId).toBe(decision.baselineCandidateId);
  expect(Buffer.compare(balanced.prg, none.prg), "balanced keeps the none bytes").toBe(0);
  const selected = profileRecords(decision.candidates).filter(
    (candidate) => candidate.id === decision.selectedCandidateId,
  );
  expect(selected).toHaveLength(1);
  expect(profileRecord(selected[0]!.feasibility)).toEqual({
    kind: "feasible",
    vector: none.costs.totals,
  });
});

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
const MODES = ["none", "balanced", "speed", "size"] as const;

/** The game loop that every build enters after its startup call. */
const MAIN = `function main(): void {
  asm_sei();
  plot(1);
  while (true) {
    plot(2);
    tick = tick + 1;
  }
}`;

/**
 * A routine called before and inside a never-returning game loop sets bits in
 * a 4,096-byte placed buffer at an index assembled from two raw input bytes.
 * Unmasked, the word index can address any byte of memory, including I/O
 * registers that a read-modify-write would read, so no cycle claim is sound.
 * Masked to the buffer's length, every access stays inside the buffer.
 * Keep this source identical to the serial runtime witness.
 */
function source(masked: boolean): string {
  const index = "word(peek($C100)) | (word(peek($C101)) << 8)";
  return `module Game;
place(at: $4000) let buffer: byte[4096];
place(at: $3000) let tick: byte;
function plot(mask: byte): void {
  let index: word = ${masked ? `(${index}) & 4095` : index};
  buffer[index] |= mask;
}
${MAIN}
`;
}

const PROGRAMS = { unmasked: source(false), masked: source(true) } as const;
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

/**
 * The startup and loop-iteration regions anchored in main's loop body, each
 * reconciled with its cycles entry.
 */
function steadyStatePaths(name: ProgramName, mode: Mode) {
  const artifacts = artifactsFor(name, mode);
  expect(profileRecord(profileRecord(artifacts.build.semanticInputs).options).boundsCheck).toBe(
    false,
  );
  const span = profileSpan(PROGRAMS[name], MAIN);
  const anchor = `function:src/game.blend:${span.start}:${span.end}:`;
  const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles);
  const ids = paths.map((path) => String(path.pathId));
  const entry = ids.filter((id) => id.startsWith(`steady-state.entry:${anchor}`));
  expect(entry, "startup ends in main's loop body").toHaveLength(1);
  const suffix = entry[0]!.slice(`steady-state.entry:${anchor}`.length);
  expect(suffix).toMatch(/^b\d+:while-body$/u);
  expect(ids.sort()).toEqual(
    [`steady-state.entry:${anchor}${suffix}`, `steady-state.iteration:${anchor}${suffix}`].sort(),
  );
  const entries = profileRecords(artifacts.costs.entries).filter(
    (record) => record.kind === "cycles",
  );
  for (const path of paths) {
    const matching = entries.filter((record) => record.pathId === path.pathId);
    expect(matching, String(path.pathId)).toHaveLength(1);
    expect(matching[0]!.cycles).toEqual(path.cycles);
  }
  return paths.map((path) => ({ id: String(path.pathId), cycles: profileRecord(path.cycles) }));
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

describe("unmasked input index", () => {
  it.each(MODES)("should publish unknown startup and loop bounds in %s", (mode) => {
    // The read-modify-write may touch any byte, including I/O registers, so
    // neither region has a sound cycle claim in any mode.
    for (const { id, cycles } of steadyStatePaths("unmasked", mode))
      expect(cycles, `${mode}: ${id}`).toEqual({ kind: "unknown" });
  });

  it("should keep the unoptimized build in balanced", () => {
    const balanced = artifactsFor("unmasked", "balanced");
    const decisions = profileRecords(balanced.costs.decisions).filter(
      (decision) => decision.id === "balanced.whole-program",
    );
    expect(decisions).toHaveLength(1);
    const decision = decisions[0]!;
    expect(String(decision.baselineCandidateId).endsWith(":none")).toBe(true);
    expect(decision.selectedCandidateId).toBe(decision.baselineCandidateId);
    expect(Buffer.compare(balanced.prg, artifactsFor("unmasked", "none").prg)).toBe(0);
  });
});

describe("input index masked to the buffer's length", () => {
  it.each(MODES)("should publish known startup and loop bounds in %s", (mode) => {
    for (const { id, cycles } of steadyStatePaths("masked", mode))
      expectKnownBound(cycles, `${mode}: ${id}`);
  });
});

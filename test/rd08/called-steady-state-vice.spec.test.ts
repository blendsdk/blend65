import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { libraryStartup, withLibraryVice } from "../rd05/source-library-fixture.js";
import {
  calibrateClock,
  CALIBRATION_CLOCKS,
  clock,
  prepareClock,
  settleVideo,
} from "./calibrated-clock.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "balanced", "speed", "size"] as const;
const CALLED = `function run(): void {
  while (true) {
    for (let i: word = 0; i < 8; i += 1) { cells[i] = 7; }
    poke($C280, peek($C300));
    poke($C2FF, 1);
  }
}`;

// Keep setup, called loop and reachable-break control identical to the host witness.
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

/** One independent observation of the two finite regions of an endless program. */
interface Observation {
  readonly artifacts: Artifacts;
  readonly anchor: string;
  readonly startup: number;
  readonly iteration: number;
  readonly secondIteration: number;
  readonly setup: Uint8Array;
  readonly cells: Uint8Array;
  readonly copied: Uint8Array;
}
const observations = new Map<string, Observation>();
let calibration: number | undefined;

/**
 * Resolve the source body through assembled labels, independently of cycle claims.
 * This still measures the real loop when its published cost regions are missing.
 */
function loopAnchor(artifacts: Artifacts): { id: string; address: number } {
  const span = profileSpan(SOURCE, CALLED);
  const prefix = `function:src/game.blend:${span.start}:${span.end}:`;
  const anchors = [...artifacts.labels.matchAll(/^\s*(\S+)\s*=\s*\$([0-9a-f]+)/gimu)].flatMap(
    (match) => {
      const suffix = /_block_\d+_([0-9a-f]+)$/u.exec(match[1]!);
      if (suffix === null) return [];
      const id = Buffer.from(suffix[1]!, "hex").toString("utf8");
      return id.startsWith(prefix) && /^b\d+:while-body$/u.test(id.slice(prefix.length))
        ? [{ id, address: Number.parseInt(match[2]!, 16) }]
        : [];
    },
  );
  expect(anchors, "one loop body in the called routine must have an assembled anchor").toHaveLength(
    1,
  );
  return anchors[0]!;
}

/** Take one stopped-to-stopped interval; monitor operations add no CPU clocks. */
async function measureTo(
  monitor: ViceMonitor,
  stopAt: (address: number) => Promise<void>,
  address: number,
): Promise<number> {
  const before = await clock(monitor);
  await stopAt(address);
  return (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
}

// The only emulator-owning setup is serial; later tests reuse these observations.
beforeAll(async () => {
  for (const optimization of MODES) {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      const anchor = loopAnchor(artifacts);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await prepareClock(monitor);
        await settleVideo(monitor, stopAt, libraryStartup(artifacts, "startup.entry"));
        if (optimization === "none")
          calibration = await calibrateClock(
            monitor,
            stopAt,
            libraryStartup(artifacts, "startup.entry"),
          );
        await monitor.writeMemory(0xc0ff, new Uint8Array(10).fill(0xa5));
        await monitor.writeMemory(0xc280, Uint8Array.of(0));
        await monitor.writeMemory(0xc300, Uint8Array.of(0x6d));
        await monitor.writeMemory(0xc2fe, Uint8Array.of(0, 0));
        const startup = await measureTo(monitor, stopAt, anchor.address);
        const setup = await monitor.readMemory(0xc2fe, 0xc2ff);
        const iteration = await measureTo(monitor, stopAt, anchor.address);
        const cells = await monitor.readMemory(0xc0ff, 0xc108);
        const copied = await monitor.readMemory(0xc280, 0xc280);
        expect(await monitor.readMemory(0xc2ff, 0xc2ff)).toEqual(Uint8Array.of(1));
        await monitor.writeMemory(0xc0ff, new Uint8Array(10).fill(0xa5));
        await monitor.writeMemory(0xc300, Uint8Array.of(0x21));
        const secondIteration = await measureTo(monitor, stopAt, anchor.address);
        expect(await monitor.readMemory(0xc280, 0xc280)).toEqual(Uint8Array.of(0x21));
        expect(await monitor.readMemory(0xc0ff, 0xc108)).toEqual(cells);
        observations.set(optimization, {
          artifacts,
          anchor: anchor.id,
          startup,
          iteration,
          secondIteration,
          setup,
          cells,
          copied,
        });
      });
    });
  }
}, 180_000);

/** Missing execution cannot count as either a timing or dominance result. */
function observation(mode: string): Observation {
  const result = observations.get(mode);
  if (result === undefined) throw new Error(`Missing serial VICE observation for ${mode}`);
  return result;
}

/** Require all published standard resources, compared by identity rather than row order. */
function expectResourcesNoWorse(selected: Observation, original: Observation): void {
  const rows = [selected, original].map((result) =>
    profileRecords(profileRecord(result.artifacts.costs.totals).resources),
  );
  for (const resources of rows) expect(resources).toHaveLength(4);
  for (const id of ["zeroPage", "residentRam", "hardwareStack", "scratch"]) {
    const values = rows.map((resources) => {
      const matching = resources.filter((row) => row.kind === "standard" && row.id === id);
      expect(matching, id).toHaveLength(1);
      const value = matching[0]!.value;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
        throw new TypeError(`Invalid ${id} capacity`);
      return value;
    });
    expect(values[0], id).toBeLessThanOrEqual(values[1]!);
  }
}

/** Independently measured balanced costs may not trade one regression for another win. */
function expectMeasuredNoWorse(selected: Observation, original: Observation): void {
  expect(selected.artifacts.prg.length).toBeLessThanOrEqual(original.artifacts.prg.length);
  expect(selected.startup, "startup clocks").toBeLessThanOrEqual(original.startup);
  expect(selected.iteration, "iteration clocks").toBeLessThanOrEqual(original.iteration);
  expectResourcesNoWorse(selected, original);
}

/** Inclusive endpoints of one known component; scalar costs use equal endpoints. */
type Interval = readonly [minimum: number, maximum: number];

/** Unavailable or invalid numeric evidence cannot establish dominance. */
function scalar(value: unknown): Interval | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? [value, value]
    : null;
}

/** Normalize either valid numeric known-cycle form; unknown is not a cheap cost. */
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
 * the competitor's best case. An overlapping pair disqualifies this proposal,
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
  const selected = observation("balanced");
  const decisions = profileRecords(selected.artifacts.costs.decisions).filter(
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
  expect(baselineVector).toEqual(observation("none").artifacts.costs.totals);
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

it("should calibrate the uninterrupted CIA clock across timer-A rollovers", () => {
  expect(calibration).toBe(CALIBRATION_CLOCKS);
});

it.each(MODES)(
  "should match both deterministic called-loop region costs to serial VICE in %s",
  (mode) => {
    const result = observation(mode);
    const paths = profileRecords(profileRecord(result.artifacts.costs.totals).pathCycles);
    expect(paths).toHaveLength(2);
    // The input affects only a copied byte, not control. A range is legitimate,
    // but its closed upper bound must equal these deterministic measured clocks.
    for (const [name, measured] of [
      ["entry", result.startup],
      ["iteration", result.iteration],
    ] as const) {
      const pathId = `steady-state.${name}:${result.anchor}`;
      const matching = paths.filter((path) => path.pathId === pathId);
      expect(matching, pathId).toHaveLength(1);
      const interval = cycleInterval(matching[0]!.cycles);
      expect(interval, `${pathId} must have a valid known bound`).not.toBeNull();
      expect(interval?.[1]).toBe(measured);
      expect(interval?.[0]).toBeLessThanOrEqual(measured);
      expect(measured).toBeGreaterThan(0);
    }
  },
);

it.each(MODES)(
  "should preserve setup, fills, guards and raw copies over repeated called-loop iterations in %s",
  (mode) => {
    const result = observation(mode);
    expect(result.startup).toBeGreaterThan(0);
    expect(result.iteration).toBeGreaterThan(0);
    expect(result.secondIteration).toBe(result.iteration);
    expect(result.setup).toEqual(Uint8Array.of(42, 0));
    expect(result.cells).toEqual(Uint8Array.of(0xa5, 7, 7, 7, 7, 7, 7, 7, 7, 0xa5));
    expect(result.copied).toEqual(Uint8Array.of(0x6d));
    console.info(
      `${mode}: startup=${result.startup}, iteration=${result.iteration}, programBytes=${result.artifacts.prg.length - 2}`,
    );
  },
);

it("should publish a feasible balanced candidate dominating the baseline and complete frontier", () => {
  expect(frontierWinners().winners.length, "a complete Pareto winner must exist").toBeGreaterThan(
    0,
  );
});

it("should select a complete Pareto winner and preserve the independently measured baseline costs", () => {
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
    vector: selected.artifacts.costs.totals,
  });
  expectMeasuredNoWorse(selected, observation("none"));
});

// A reachable break makes the called routine return. Observe that return rather
// than treating its first iteration as an endless program's steady state.
it.sequential.each(MODES)(
  "should return through the original caller when the called loop can break in %s",
  async (optimization) => {
    await withProfileProject(CONTROL, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      expect(
        profileRecords(profileRecord(artifacts.costs.totals).pathCycles).map((path) => path.pathId),
      ).toEqual(["program.entry-to-return"]);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await prepareClock(monitor);
        await settleVideo(monitor, stopAt, libraryStartup(artifacts, "startup.entry"));
        const entry = await monitor.readCpuRegisters();
        const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
        const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
        const low = await monitor.readMemory(lowAddress, lowAddress);
        const high = await monitor.readMemory(highAddress, highAddress);
        const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
        await monitor.writeMemory(0xc300, Uint8Array.of(0xb4, 1));
        await monitor.writeMemory(0xc0ff, new Uint8Array(10).fill(0xa5));
        const measured = await measureTo(monitor, stopAt, returnedTo);
        const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles);
        const cycles = profileRecord(paths[0]!.cycles);
        if (cycles.kind === "exact") expect(cycles.value).toBe(measured);
        else if (cycles.kind === "range") {
          expect(cycles.minimum).toBeLessThanOrEqual(measured);
          expect(cycles.maximum).toBeGreaterThanOrEqual(measured);
        }
        expect((await monitor.readCpuRegisters()).sp).toBe((entry.sp + 2) & 0xff);
        expect(await monitor.readMemory(0xc0ff, 0xc108)).toEqual(
          Uint8Array.of(0xa5, 7, 7, 7, 7, 7, 7, 7, 7, 0xa5),
        );
        expect(await monitor.readMemory(0xc280, 0xc280)).toEqual(Uint8Array.of(0xb4));
        expect(await monitor.readMemory(0xc2fe, 0xc2ff)).toEqual(Uint8Array.of(42, 1));
      });
    });
  },
  90_000,
);

import { describe, expect, it } from "vitest";
import type { OptimizationCycleMeasurement } from "../machine/optimization-cost.js";
import type { RouteAdmissionProver } from "../machine/route-proof.js";
import type { SizeCostVector, SizeEvidenceCandidate } from "./evidence.js";
import { selectWholeProgram } from "./whole-program-selection.js";
import type { SelectionEntry, WholeProgramSelectionInput } from "./whole-program-selection.js";

const MODES = ["balanced", "speed", "size"] as const;
const DIRECT = "p:none";

/** A cycle count: a number is exact, otherwise the measurement itself. */
type Cycles = number | OptimizationCycleMeasurement;

/** One measured path. */
const measured = (cycles: Cycles): OptimizationCycleMeasurement =>
  typeof cycles === "number" ? { kind: "exact", value: cycles } : cycles;

/** A cycle range that overlaps, and so cannot be ordered against, a nearby one. */
const RANGE = (minimum: number, maximum: number): OptimizationCycleMeasurement => ({
  kind: "range",
  minimum,
  maximum,
});

/** A complete vector: bytes, two named path cycles and the zero-page count. */
function cost(programBytes: number, loop: Cycles, tail: Cycles, zeroPage = 0): SizeCostVector {
  return {
    programBytes,
    pathCycles: [
      { pathId: "loop", cycles: measured(loop) },
      { pathId: "tail", cycles: measured(tail) },
    ],
    resources: [
      { kind: "standard", id: "zeroPage", value: zeroPage },
      { kind: "standard", id: "residentRam", value: 100 },
      { kind: "standard", id: "hardwareStack", value: 2 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
  };
}

/**
 * Decide one frontier, listed in discovery order, with `p:a` as the size-quality
 * fallback and a feasible direct build when `p:none` is listed.
 */
function decide(
  mode: (typeof MODES)[number],
  entrants: readonly (readonly [string, SizeCostVector])[],
  overrides: Partial<WholeProgramSelectionInput<SelectionEntry>> = {},
) {
  const feasible = new Map<string, SelectionEntry>(
    entrants.map(([id, value]) => [id, { cost: value }]),
  );
  const evidence: SizeEvidenceCandidate[] = entrants.map(([id, vector]) => ({
    id,
    feasibility: { kind: "feasible", vector },
  }));
  const outcome = selectWholeProgram({
    mode,
    feasible,
    evidence,
    directId: DIRECT,
    directFeasible: feasible.has(DIRECT),
    referenceRejected: false,
    sizeBaselineId: "p:a",
    sizeWinnerId: "p:a",
    proveRoutes: () => undefined,
    startupRefusal: { kind: "semantics", detail: "refused", sourceSites: [] },
    scope: "src/game.blend::main",
    sourceSites: [],
    ...overrides,
  });
  if (outcome.kind !== "decided") throw new Error("Expected a decided frontier");
  return outcome;
}

describe("one whole-program selection over every entrant", () => {
  // The constructions `a` and `b` alone leave the choice open: `balanced` weighs
  // each path on its own, so there they trade the loop against the tail; `speed`
  // and `size` rank the worst path first, so there they overlap on a ranged loop.
  // The rebuild of `a` is better than both on every component.
  const open = {
    balanced: [
      ["p:a", cost(100, 50, 10)],
      ["p:b", cost(100, 40, 20)],
      ["p:a:known-y", cost(98, 30, 5)],
    ],
    speed: [
      ["p:a", cost(100, RANGE(40, 60), 0)],
      ["p:b", cost(100, RANGE(45, 55), 0)],
      ["p:a:known-y", cost(98, 30, 0)],
    ],
    size: [
      ["p:a", cost(100, RANGE(40, 60), 0)],
      ["p:b", cost(100, RANGE(45, 55), 0)],
      ["p:a:known-y", cost(98, 30, 0)],
    ],
  } as const;

  it.each(MODES)(
    "should rank a rebuild that settles a choice the constructions leave open in %s",
    (mode) => {
      const direct = mode === "balanced" ? [[DIRECT, cost(120, 60, 25)] as const] : [];
      const constructions = open[mode].filter(([id]) => !id.endsWith(":known-y"));
      expect(decide(mode, [...direct, ...constructions]).resolved).toBe(false);
      const outcome = decide(mode, [...direct, ...open[mode]]);
      expect(outcome.resolved).toBe(true);
      expect(outcome.decision.selectedCandidateId).toBe("p:a:known-y");
      expect(outcome.decision.tieBreak).toEqual({ kind: "none" });
    },
  );

  it("should rank a rebuild against the feasible frontier when balanced has no direct build", () => {
    const outcome = decide("balanced", open.balanced);
    expect(outcome.resolved).toBe(true);
    expect(outcome.decision.selectedCandidateId).toBe("p:a:known-y");
    expect(outcome.decision.baselineCandidateId).toBe(DIRECT);
  });

  const constructions = [
    ["p:a", cost(100, 50, 20)],
    ["p:b", cost(100, 60, 25)],
  ] as const;
  // Both rebuilds beat both constructions. `balanced` weighs each path on its own,
  // so the two trade the loop against the tail; `speed` and `size` rank the
  // worst path first, so their two rebuilds instead overlap on one ranged loop.
  const rebuildPairs = {
    balanced: [
      ["p:a:known-y", cost(100, 30, 15)],
      ["p:b:known-y", cost(100, 35, 8)],
    ],
    speed: [
      ["p:a:known-y", cost(90, RANGE(10, 20), 0)],
      ["p:b:known-y", cost(90, RANGE(12, 18), 0)],
    ],
    size: [
      ["p:a:known-y", cost(90, RANGE(10, 20), 0)],
      ["p:b:known-y", cost(90, RANGE(12, 18), 0)],
    ],
  } as const;

  it.each(MODES)(
    "should leave two incomparable rebuilds unresolved in %s, in either discovery order",
    (mode) => {
      const direct = mode === "balanced" ? [[DIRECT, cost(120, 70, 30)] as const] : [];
      const pair = rebuildPairs[mode];
      for (const order of [pair, [...pair].reverse()]) {
        const outcome = decide(mode, [...direct, ...constructions, ...order]);
        expect(outcome.resolved).toBe(false);
        expect(outcome.decision.selectedCandidateId).toBe(
          mode === "balanced" ? DIRECT : "p:a:known-y",
        );
        expect(outcome.decision.incomparableComponents).toEqual(
          mode === "balanced" ? ["T:loop", "T:tail"] : ["T:loop"],
        );
        expect(outcome.decision.tieBreak).toEqual({ kind: "none" });
      }
    },
  );

  it.each(MODES)(
    "should publish an exactly tied rebuild whose identity sorts first in %s",
    (mode) => {
      // The rebuild of `m` exactly ties the construction `z` and sorts before it.
      const tied = cost(90, 30, 5);
      const direct = mode === "balanced" ? [[DIRECT, cost(120, 60, 25)] as const] : [];
      const outcome = decide(mode, [
        ...direct,
        ["p:a", cost(100, 50, 10)],
        ["p:m", cost(95, 40, 8)],
        ["p:z", tied],
        ["p:m:known-y", tied],
      ]);
      expect(outcome.resolved).toBe(true);
      expect(outcome.decision.selectedCandidateId).toBe("p:m:known-y");
      expect(outcome.decision.tieBreak).toEqual({
        kind: "stableId",
        candidateIds: ["p:m:known-y", "p:z"],
      });
    },
  );

  it.each(MODES)("should rank a predicate-return image as an ordinary entrant in %s", (mode) => {
    const direct = mode === "balanced" ? [[DIRECT, cost(120, 60, 25)] as const] : [];
    const outcome = decide(mode, [
      ...direct,
      ["p:a", cost(100, 50, 10)],
      ["p:a:predicate-return", cost(100, 44, 10)],
    ]);
    expect(outcome.resolved).toBe(true);
    expect(outcome.decision.selectedCandidateId).toBe("p:a:predicate-return");
  });

  it("should record every entrant once, in byte order of identity", () => {
    const outcome = decide("speed", [...constructions, ...rebuildPairs.speed]);
    expect(outcome.decision.candidates.map(({ id }) => id)).toEqual([
      "p:a",
      "p:a:known-y",
      "p:b",
      "p:b:known-y",
    ]);
  });
});

describe("rebuild ranking under balanced admission", () => {
  /** Overlapping ranges on both paths: only a relative route proof can admit them. */
  const overlapping = (bytes: number) => cost(bytes, RANGE(10, 20), RANGE(10, 20));
  const direct = [DIRECT, overlapping(30)] as const;
  const winner = ["p:w", overlapping(20)] as const;
  const rebuild = ["p:w:known-y", overlapping(18)] as const;

  /** A prover for the named challengers only, whose record names its own challenger. */
  function prover(proved: readonly string[], queries: string[]): RouteAdmissionProver {
    return (candidate, baseline) => {
      queries.push(candidate.id);
      if (!proved.includes(candidate.id)) return undefined;
      const leaf = (path: string) => ({
        pathId: path,
        maxDelta: 0,
        leaves: [
          {
            kind: "matched" as const,
            delta: 0,
            sourceSites: [{ path: candidate.id, startByte: 0, endByte: 1 }],
          },
        ],
      });
      return {
        baselineCandidateId: baseline.id,
        candidateId: candidate.id,
        record: { inputModel: "per-input-value", paths: [leaf("loop"), leaf("tail")] },
      };
    };
  }

  it("should prove the rebuild's own route and publish only its own proof", () => {
    const queries: string[] = [];
    const outcome = decide("balanced", [direct, winner, rebuild], {
      proveRoutes: prover(["p:w", "p:w:known-y"], queries),
    });
    expect(queries).toContain("p:w:known-y");
    expect(outcome.decision.selectedCandidateId).toBe("p:w:known-y");
    expect(outcome.decision.routeProof?.paths[0]?.leaves[0]?.sourceSites[0]?.path).toBe(
      "p:w:known-y",
    );
  });

  it("should not lend the original winner's proof to a rebuild whose route is unproved", () => {
    const queries: string[] = [];
    const outcome = decide("balanced", [direct, winner, rebuild], {
      proveRoutes: prover(["p:w"], queries),
    });
    expect(queries).toContain("p:w:known-y");
    expect(outcome.decision.selectedCandidateId).toBe("p:w");
    expect(outcome.decision.routeProof?.paths[0]?.leaves[0]?.sourceSites[0]?.path).toBe("p:w");
  });

  it("should publish a cheaper rebuild of the admitted winner despite excluded alternatives", () => {
    const outcome = decide("balanced", [
      [DIRECT, cost(100, 100, 80)],
      ["p:w", cost(90, 90, 70)],
      ["p:regressing", cost(80, 110, 60)],
      ["p:unproved", cost(80, { kind: "unknown" }, 60)],
      ["p:w:known-y", cost(85, 85, 65)],
    ]);
    expect(outcome.resolved).toBe(true);
    expect(outcome.decision.selectedCandidateId).toBe("p:w:known-y");
  });

  it("should rank a rebuild with a lower overlapping range when balanced has no direct build", () => {
    const outcome = decide("balanced", [
      ["p:a", cost(100, RANGE(10, 20), 80)],
      ["p:a:known-y", cost(90, RANGE(9, 15), 80)],
    ]);
    expect(outcome.resolved).toBe(true);
    expect(outcome.decision.selectedCandidateId).toBe("p:a:known-y");
  });
});

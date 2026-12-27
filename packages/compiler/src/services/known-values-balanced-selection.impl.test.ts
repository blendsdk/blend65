import { describe, expect, it } from "vitest";
import type { RouteAdmissionProver } from "../machine/route-proof.js";
import type { SizeCostVector, SizeEvidenceCandidate } from "./evidence.js";
import {
  REWRITE_CONFLICT,
  REWRITE_REFUSAL,
  selectWholeProgram,
} from "./whole-program-selection.js";

const DIRECT = "p:none";
const ORDINARY = "p:ordinary";
const RETRY = "p:closed:full:separate-reference";
const K1 = "p:first:known-values";
const K2 = "p:second:known-values";

/** Exact clocks or an explicitly unknown measurement, with every physical resource present. */
function cost(bytes: number, ram: number, cycles: number | null): SizeCostVector {
  return {
    programBytes: bytes,
    resources: [
      { kind: "standard", id: "zeroPage", value: 2 },
      { kind: "standard", id: "residentRam", value: ram },
      { kind: "standard", id: "hardwareStack", value: 2 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
    pathCycles: [
      {
        pathId: "main",
        cycles: cycles === null ? { kind: "unknown" } : { kind: "exact", value: cycles },
      },
    ],
  };
}

/** A complete synthetic frontier; only the named optional rewrites use the preservation guard. */
function decide(
  entries: readonly (readonly [string, SizeCostVector])[],
  entrants: readonly string[],
  proveRoutes: RouteAdmissionProver = () => undefined,
  mode: "balanced" | "speed" | "size" = "balanced",
) {
  const feasible = new Map(entries.map(([id, vector]) => [id, { cost: vector }]));
  const evidence: SizeEvidenceCandidate[] = entries.map(([id, vector]) => ({
    id,
    feasibility: { kind: "feasible", vector },
  }));
  const outcome = selectWholeProgram({
    mode,
    feasible,
    evidence,
    knownValuesEntrants: new Set(entrants),
    directId: DIRECT,
    directFeasible: feasible.has(DIRECT),
    referenceRejected: false,
    sizeBaselineId: ORDINARY,
    sizeWinnerId: ORDINARY,
    proveRoutes,
    startupRefusal: { kind: "semantics", detail: "not used", sourceSites: [] },
    scope: "src/game.blend::main",
    sourceSites: [],
  });
  if (outcome.kind !== "decided") throw new Error("Expected a complete synthetic decision");
  return outcome;
}

describe("balanced optional rewrites preserve the winner without them", () => {
  it.each([RETRY, ORDINARY])(
    "should keep %s when an entrant trades fewer bytes for more resident RAM",
    (winner) => {
      const before = [
        [DIRECT, cost(100, 100, 100)],
        [winner, cost(90, 90, 90)],
      ] as const;
      expect(decide(before, []).decision.selectedCandidateId).toBe(winner);
      const outcome = decide([...before, [K1, cost(80, 95, 80)]], [K1]);
      expect(outcome.decision.selectedCandidateId).toBe(winner);
      expect(outcome.decision.candidates.map(({ id }) => id)).toContain(K1);
    },
  );

  it("should retain the original winner when two safe entrants are incomparable", () => {
    const before = [
      [DIRECT, cost(100, 100, 100)],
      [ORDINARY, cost(90, 90, 90)],
    ] as const;
    const entrants = [
      [K1, cost(80, 85, 80)],
      [K2, cost(85, 80, 75)],
    ] as const;
    for (const order of [entrants, [...entrants].reverse()]) {
      const outcome = decide([...before, ...order], [K1, K2]);
      expect(outcome.decision.selectedCandidateId).toBe(ORDINARY);
      expect(outcome.resolved).toBe(true);
      for (const id of [K1, K2]) expect(reasons(outcome, id)).toEqual([REWRITE_CONFLICT]);
    }
  });

  it("should not replace a known-time winner with an entrant whose time is unknown", () => {
    const outcome = decide(
      [
        [DIRECT, cost(100, 100, 100)],
        [ORDINARY, cost(90, 90, 90)],
        [K1, cost(80, 80, null)],
      ],
      [K1],
    );
    expect(outcome.decision.selectedCandidateId).toBe(ORDINARY);
  });

  it("should preserve the feasible winner when the direct baseline does not fit", () => {
    const outcome = decide(
      [
        [ORDINARY, cost(100, 100, 100)],
        [RETRY, cost(90, 90, 90)],
        [K1, cost(80, 95, 80)],
      ],
      [K1],
    );
    expect(outcome.decision.selectedCandidateId).toBe(RETRY);
  });

  it("should select an entrant that improves every component of the original winner", () => {
    const outcome = decide(
      [
        [DIRECT, cost(100, 100, 100)],
        [ORDINARY, cost(90, 90, 90)],
        [K1, cost(80, 80, 80)],
      ],
      [K1],
    );
    expect(outcome.decision.selectedCandidateId).toBe(K1);
  });

  /** Overlapping endpoint ranges need an independent proof for each admitted pair. */
  const ranged = (bytes: number): SizeCostVector => ({
    ...cost(bytes, 90, 10),
    pathCycles: [{ pathId: "main", cycles: { kind: "range", minimum: 10, maximum: 20 } }],
  });
  const routes = [
    [DIRECT, ranged(100)],
    [ORDINARY, ranged(90)],
    [K1, ranged(80)],
  ] as const;

  /** Record exact pair identities so an admission proof cannot be lent to another baseline. */
  function prover(allowIncumbent: boolean, queries: string[]): RouteAdmissionProver {
    return (candidate, baseline) => {
      const pair = `${candidate.id}->${baseline.id}`;
      queries.push(pair);
      if (baseline.id !== DIRECT && !allowIncumbent) return undefined;
      return {
        candidateId: candidate.id,
        baselineCandidateId: baseline.id,
        record: {
          inputModel: "per-input-value",
          paths: [
            {
              pathId: "main",
              maxDelta: 0,
              leaves: [
                {
                  kind: "matched",
                  delta: 0,
                  sourceSites: [{ path: pair, startByte: 0, endByte: 1 }],
                },
              ],
            },
          ],
        },
      };
    };
  }

  it("should retain the incumbent when only the direct-baseline route is proved", () => {
    const queries: string[] = [];
    const outcome = decide(routes, [K1], prover(false, queries));
    expect(queries).toContain(`${K1}->${ORDINARY}`);
    expect(outcome.decision.selectedCandidateId).toBe(ORDINARY);
    expect(outcome.decision.routeProof?.paths[0]?.leaves[0]?.sourceSites[0]?.path).toBe(
      `${ORDINARY}->${DIRECT}`,
    );
  });

  it("should refresh the selected entrant's published proof against the direct baseline", () => {
    const queries: string[] = [];
    const outcome = decide(routes, [K1], prover(true, queries));
    expect(queries).toContain(`${K1}->${ORDINARY}`);
    expect(outcome.decision.selectedCandidateId).toBe(K1);
    expect(outcome.decision.routeProof?.paths[0]?.leaves[0]?.sourceSites[0]?.path).toBe(
      `${K1}->${DIRECT}`,
    );
  });
});

/** The recorded refusal of one build; empty when it took part. */
function reasons(outcome: ReturnType<typeof decide>, id: string): string[] {
  const row = outcome.decision.candidates.find((candidate) => candidate.id === id);
  return row?.feasibility.kind === "rejected"
    ? row.feasibility.reasons.map(({ detail }) => detail)
    : [];
}

describe.each(["speed", "size"] as const)("rewrites in %s", (mode) => {
  /** Equal bytes let the time decide in `size` as well. */
  const timed = (ram: number, minimum: number, maximum: number): SizeCostVector => ({
    ...cost(90, ram, 0),
    pathCycles: [{ pathId: "main", cycles: { kind: "range", minimum, maximum } }],
  });
  const choose = (
    entries: readonly (readonly [string, SizeCostVector])[],
    entrants: readonly string[],
  ) => decide(entries, entrants, () => undefined, mode);

  it("should keep the retry that wins without a rewrite of overlapping time", () => {
    const ram = mode === "speed" ? 80 : 90;
    const before = [
      [DIRECT, cost(100, 100, 100)],
      [ORDINARY, timed(ram, 50, 60)],
      [RETRY, timed(90, 10, 40)],
    ] as const;
    expect(choose(before, []).decision.selectedCandidateId).toBe(RETRY);
    const outcome = choose([...before, [K1, timed(90, 20, 30)]], [K1]);
    expect(outcome.decision.selectedCandidateId).toBe(RETRY);
    expect(outcome.resolved).toBe(true);
    expect(reasons(outcome, K1)).toEqual([REWRITE_REFUSAL]);
  });

  it("should select a rewrite that is better than the winner without it", () => {
    const outcome = choose(
      [
        [DIRECT, cost(100, 100, 100)],
        [ORDINARY, cost(90, 90, 90)],
        [K1, cost(80, 90, 80)],
      ],
      [K1],
    );
    expect(outcome.decision.selectedCandidateId).toBe(K1);
  });

  it("should let bytes and resources decide when no build has a time", () => {
    const outcome = choose(
      [
        [DIRECT, cost(100, 100, null)],
        [ORDINARY, cost(90, 90, null)],
        [K1, cost(80, 80, null)],
      ],
      [K1],
    );
    expect(outcome.decision.selectedCandidateId).toBe(K1);
  });
});

it("should keep the winner when an untimed rewrite only equals it", () => {
  for (const mode of ["speed", "size"] as const) {
    const outcome = decide(
      [
        [DIRECT, cost(100, 100, null)],
        [ORDINARY, cost(90, 90, null)],
        [K1, cost(90, 90, null)],
      ],
      [K1],
      () => undefined,
      mode,
    );
    expect(outcome.decision.selectedCandidateId).toBe(ORDINARY);
  }
});

it("should not trade a known time for an unknown one in speed", () => {
  const outcome = decide(
    [
      [DIRECT, cost(100, 100, 100)],
      [ORDINARY, cost(90, 90, 90)],
      [K1, cost(80, 80, null)],
    ],
    [K1],
    () => undefined,
    "speed",
  );
  expect(outcome.decision.selectedCandidateId).toBe(ORDINARY);
});

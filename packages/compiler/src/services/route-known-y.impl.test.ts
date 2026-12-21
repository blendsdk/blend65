import { expect, it } from "vitest";
import type { OptimizationCandidate } from "../machine/optimization-cost.js";
import type { RouteAdmissionProver } from "../machine/route-proof.js";
import { knownYSelection } from "./size-known-y.js";

/** An overlapping range needs relative admission; byte costs still rank the sibling strictly. */
function candidate(id: string, bytes: number): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes: bytes,
      resources: ["zeroPage", "residentRam", "hardwareStack", "scratch"].map((id) => ({
        kind: "profile",
        id,
        value: 0,
      })),
      pathCycles: [{ pathId: "entry", cycles: { kind: "range", minimum: 10, maximum: 20 } }],
    },
  };
}

it("should re-prove the known-Y sibling's actual pair and publish only its winning evidence", () => {
  const baseline = candidate("none", 30);
  const winner = candidate("winner", 20);
  const sibling = candidate("winner:known-y", 18);
  const queries: string[] = [];
  const prove: RouteAdmissionProver = (candidate, actualBaseline) => {
    queries.push(candidate.id);
    expect(actualBaseline).toBe(baseline);
    return {
      baselineCandidateId: baseline.id,
      candidateId: candidate.id,
      record: {
        inputModel: "per-input-value",
        paths: [
          {
            pathId: "entry",
            maxDelta: 0,
            leaves: [
              {
                kind: "matched",
                delta: 0,
                sourceSites: [{ path: "src/game.blend", startByte: 0, endByte: 1 }],
              },
            ],
          },
        ],
      },
    };
  };
  const result = knownYSelection(
    "balanced",
    baseline,
    [winner],
    {
      kind: "selected",
      candidateId: winner.id,
      tieBreak: "none",
      incomparableComponents: [],
    },
    sibling,
    true,
    prove,
  );
  expect(result).toMatchObject({
    kind: "selected",
    candidateId: sibling.id,
    routeProof: { paths: [{ maxDelta: 0 }] },
  });
  expect(queries).toContain(sibling.id);
});

it("should not reuse the original winner's proof when the sibling route cannot be proved", () => {
  const baseline = candidate("none", 30);
  const winner = candidate("winner", 20);
  const initial = {
    kind: "selected",
    candidateId: winner.id,
    tieBreak: "none",
    incomparableComponents: [],
  } as const;
  expect(
    knownYSelection(
      "balanced",
      baseline,
      [winner],
      initial,
      candidate("winner:known-y", 18),
      true,
      () => undefined,
    ),
  ).toBe(initial);
});

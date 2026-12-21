import { describe, expect, it } from "vitest";
import { selectOptimizationCandidate } from "./optimization-cost.js";
import type { OptimizationCandidate } from "./optimization-cost.js";
import type { RouteAdmissionProof, RouteAdmissionProver } from "./route-proof.js";

/** Use overlapping aggregate bounds that cannot alone establish route safety. */
function candidate(id: string, programBytes: number): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes,
      resources: [
        { kind: "standard", id: "zeroPage", value: 0 },
        { kind: "standard", id: "residentRam", value: 4 },
        { kind: "standard", id: "hardwareStack", value: 2 },
        { kind: "standard", id: "scratch", value: 0 },
      ],
      pathCycles: [
        {
          pathId: "entry",
          cycles:
            id === "none"
              ? { kind: "range", minimum: 162, maximum: 172 }
              : { kind: "range", minimum: 154, maximum: 164 },
        },
      ],
    },
  };
}

/** The actual route proof is independent of the misleading aggregate endpoint comparison. */
function proof(maxDelta = -8): RouteAdmissionProof {
  return {
    baselineCandidateId: "none",
    candidateId: "smaller",
    record: {
      inputModel: "per-input-value",
      paths: [
        {
          pathId: "entry",
          maxDelta,
          leaves: [
            {
              kind: "exact",
              sourceSites: [{ path: "src/game.blend", startByte: 10, endByte: 20 }],
              delta: maxDelta,
            },
          ],
        },
      ],
    },
  };
}

describe("relative route admission in balanced selection", () => {
  it("should admit overlapping intervals with a complete nonpositive route difference", () => {
    const admitted = proof();
    expect(
      selectOptimizationCandidate(
        "balanced",
        candidate("none", 126),
        [candidate("smaller", 120)],
        () => admitted,
      ),
    ).toMatchObject({
      kind: "selected",
      candidateId: "smaller",
      routeProof: admitted.record,
    });
  });

  it.each([
    ["a positive route", proof(1)],
    ["a different direct construction", { ...proof(), baselineCandidateId: "reference" }],
    ["a different challenger", { ...proof(), candidateId: "other" }],
    ["a missing named path", { ...proof(), record: { ...proof().record, paths: [] } }],
    [
      "duplicate named paths",
      {
        ...proof(),
        record: { ...proof().record, paths: [...proof().record.paths, ...proof().record.paths] },
      },
    ],
    [
      "an empty source contribution",
      {
        ...proof(),
        record: {
          ...proof().record,
          paths: [
            {
              ...proof().record.paths[0]!,
              leaves: [],
            },
          ],
        },
      },
    ],
    [
      "a mismatched leaf sum",
      {
        ...proof(),
        record: {
          ...proof().record,
          paths: [
            {
              ...proof().record.paths[0]!,
              maxDelta: -9,
            },
          ],
        },
      },
    ],
    [
      "an invalid source extent",
      {
        ...proof(),
        record: {
          ...proof().record,
          paths: [
            {
              ...proof().record.paths[0]!,
              leaves: [
                {
                  ...proof().record.paths[0]!.leaves[0]!,
                  sourceSites: [{ path: "src/game.blend", startByte: 20, endByte: 10 }],
                },
              ],
            },
          ],
        },
      },
    ],
  ] as const)("should refuse %s", (_name, invalid) => {
    const result = selectOptimizationCandidate(
      "balanced",
      candidate("none", 126),
      [candidate("smaller", 120)],
      () => invalid,
    );
    expect(result.kind).toBe("none");
  });

  it("should not let route timing pay for a resource regression", () => {
    const larger = candidate("smaller", 120);
    const changed: OptimizationCandidate = {
      ...larger,
      cost: {
        ...larger.cost,
        resources: larger.cost.resources.map((resource) =>
          resource.id === "zeroPage" ? { ...resource, value: 1 } : resource,
        ),
      },
    };
    expect(
      selectOptimizationCandidate("balanced", candidate("none", 126), [changed], () => proof())
        .kind,
    ).toBe("none");
  });

  it("should not turn an unknown absolute path into a known relative comparison", () => {
    const base = candidate("none", 126);
    const unknown: OptimizationCandidate = {
      ...base,
      cost: { ...base.cost, pathCycles: [{ pathId: "entry", cycles: { kind: "unknown" } }] },
    };
    expect(
      selectOptimizationCandidate("balanced", unknown, [candidate("smaller", 120)], () => proof())
        .kind,
    ).toBe("none");
  });

  it("should require a strict improvement beyond a zero route difference", () => {
    const base = candidate("none", 126);
    const same = candidate("smaller", 126);
    const equalCost: OptimizationCandidate = {
      ...same,
      cost: { ...same.cost, pathCycles: base.cost.pathCycles },
    };
    expect(selectOptimizationCandidate("balanced", base, [equalCost], () => proof(0)).kind).toBe(
      "none",
    );
  });

  it("should admit a byte-only improvement when identical routes have a non-exact cost", () => {
    const base = candidate("none", 126);
    const smaller = candidate("smaller", 120);
    const sameTime: OptimizationCandidate = {
      ...smaller,
      cost: { ...smaller.cost, pathCycles: base.cost.pathCycles },
    };
    expect(selectOptimizationCandidate("balanced", base, [sameTime], () => proof(0))).toMatchObject(
      { kind: "selected", candidateId: "smaller" },
    );
  });

  it("should retain the better-worst-case rule once route safety is proved", () => {
    expect(
      selectOptimizationCandidate(
        "balanced",
        candidate("none", 126),
        [candidate("smaller", 126)],
        () => proof(0),
      ),
    ).toMatchObject({ kind: "selected", candidateId: "smaller" });
  });

  it("should run conservative admission first and omit unused route evidence", () => {
    let queries = 0;
    const prover: RouteAdmissionProver = () => {
      queries++;
      return proof();
    };
    const base = candidate("none", 126);
    const separated = candidate("smaller", 120);
    const safe: OptimizationCandidate = {
      ...separated,
      cost: {
        ...separated.cost,
        pathCycles: [{ pathId: "entry", cycles: { kind: "exact", value: 100 } }],
      },
    };
    const result = selectOptimizationCandidate("balanced", base, [safe], prover);
    expect(result).toEqual({
      kind: "selected",
      candidateId: "smaller",
      tieBreak: "none",
      incomparableComponents: [],
    });
    expect(queries).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import {
  selectFeasibleBalancedCandidate,
  selectOptimizationCandidate,
} from "./optimization-cost.js";
import type { OptimizationCandidate } from "./optimization-cost.js";

/** All entries already passed feasibility; no entry represents a usable none build. */
function candidate(id: string, bytes: number, clocks: number): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes: bytes,
      pathCycles: [{ pathId: "main", cycles: { kind: "exact", value: clocks } }],
      resources: [
        { kind: "standard", id: "zeroPage", value: 0 },
        { kind: "standard", id: "residentRam", value: 0 },
        { kind: "standard", id: "hardwareStack", value: 0 },
        { kind: "standard", id: "scratch", value: 0 },
      ],
    },
  };
}

describe("balanced selection without a feasible none baseline", () => {
  it("should not use an arbitrary surrogate to exclude a real tradeoff", () => {
    const surrogate = candidate("surrogate", 100, 100);
    const smaller = candidate("smaller", 80, 90);
    const faster = candidate("faster", 110, 70);
    for (const all of [
      [surrogate, smaller, faster],
      [faster, smaller, surrogate],
    ]) {
      expect(selectFeasibleBalancedCandidate(all)).toEqual({
        kind: "none",
        incomparableComponents: ["B", "T:main"],
      });
    }
    expect(selectOptimizationCandidate("balanced", surrogate, [smaller, faster])).toMatchObject({
      kind: "selected",
      candidateId: "smaller",
    });
  });

  it("should select the sole feasible candidate without demanding a baseline improvement", () => {
    expect(selectFeasibleBalancedCandidate([candidate("only", 100, 100)])).toEqual({
      kind: "selected",
      candidateId: "only",
      tieBreak: "none",
      incomparableComponents: [],
    });
  });

  it("should break complete ties between all feasible entries by stable ID", () => {
    expect(
      selectFeasibleBalancedCandidate([candidate("z", 100, 100), candidate("a", 100, 100)]),
    ).toEqual({
      kind: "selected",
      candidateId: "a",
      tieBreak: "stableId",
      incomparableComponents: [],
    });
  });

  it("should keep an unmeasured feasible alternative in the unfiltered comparison", () => {
    const unmeasured = candidate("unknown", 80, 70);
    expect(
      selectFeasibleBalancedCandidate([
        candidate("known", 100, 100),
        {
          ...unmeasured,
          cost: {
            ...unmeasured.cost,
            pathCycles: [{ pathId: "main", cycles: { kind: "unknown" } }],
          },
        },
      ]),
    ).toEqual({ kind: "none", incomparableComponents: ["T:main"] });
  });

  it("should report no selection when no feasible candidates exist", () => {
    expect(selectFeasibleBalancedCandidate([])).toEqual({
      kind: "none",
      incomparableComponents: [],
    });
  });
});

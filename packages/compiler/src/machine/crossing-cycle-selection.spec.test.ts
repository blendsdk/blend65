import { describe, expect, it } from "vitest";
import { selectOptimizationCandidate } from "./optimization-cost.js";
import type {
  OptimizationCandidate,
  OptimizationCostVector,
  OptimizationCycleMeasurement,
} from "./optimization-cost.js";

/** Holds resource costs and the path name fixed so each comparison isolates the intended cost. */
function candidate(
  id: string,
  cycles: OptimizationCycleMeasurement,
  programBytes = 10,
): OptimizationCandidate {
  const cost: OptimizationCostVector = {
    programBytes,
    pathCycles: [{ pathId: "main", cycles }],
    resources: [
      { kind: "standard", id: "zeroPage", value: 0 },
      { kind: "standard", id: "residentRam", value: 0 },
      { kind: "standard", id: "hardwareStack", value: 0 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
  };
  return { id, cost };
}

const incumbent = candidate("incumbent", { kind: "exact", value: 15 });
const narrow = candidate("A", { kind: "range", minimum: 9, maximum: 10 });
const wide = candidate("B", { kind: "range", minimum: 8, maximum: 11 });
const smaller = candidate("smaller", { kind: "unknown" }, 9);
const crossingOrders = [
  { order: "A then B", candidates: [narrow, wide] },
  { order: "B then A", candidates: [wide, narrow] },
];
const unresolvedCycles = { kind: "none", incomparableComponents: ["T:main"] };

describe.each(["size", "speed"] as const)("%s selection", (mode) => {
  it.each(crossingOrders)("does not choose between crossing ranges ($order)", ({ candidates }) => {
    expect(selectOptimizationCandidate(mode, incumbent, candidates)).toEqual(unresolvedCycles);
  });

  it("selects a proven winner even when the first two alternatives are incomparable", () => {
    const faster = candidate("faster", { kind: "exact", value: 7 });

    expect(selectOptimizationCandidate(mode, incumbent, [narrow, wide, faster])).toEqual({
      kind: "selected",
      candidateId: "faster",
      tieBreak: "none",
      incomparableComponents: [],
    });
  });

  const smallerId = candidate("a-exact", { kind: "exact", value: 9 });
  const largerId = candidate("z-exact", { kind: "exact", value: 9 });

  it.each([
    { order: "smaller ID first", candidates: [smallerId, largerId] },
    { order: "larger ID first", candidates: [largerId, smallerId] },
  ])("uses the smallest stable ID for exact co-winners ($order)", ({ candidates }) => {
    expect(selectOptimizationCandidate(mode, incumbent, candidates)).toEqual({
      kind: "selected",
      candidateId: "a-exact",
      tieBreak: "stableId",
      incomparableComponents: [],
    });
  });

  it("does not let an exact tie hide an incomparable alternative", () => {
    expect(selectOptimizationCandidate(mode, incumbent, [largerId, smallerId, wide])).toEqual(
      unresolvedCycles,
    );
  });
});

it("selects the smaller program in size mode without needing its cycle cost", () => {
  expect(selectOptimizationCandidate("size", incumbent, [smaller])).toEqual({
    kind: "selected",
    candidateId: "smaller",
    tieBreak: "none",
    incomparableComponents: [],
  });
});

it("does not use a smaller byte count to resolve unknown cycles in speed mode", () => {
  expect(selectOptimizationCandidate("speed", incumbent, [smaller])).toEqual(unresolvedCycles);
});

it.each(crossingOrders)(
  "does not choose between crossing ranges in balanced mode ($order)",
  ({ candidates }) => {
    expect(selectOptimizationCandidate("balanced", incumbent, candidates)).toEqual(
      unresolvedCycles,
    );
  },
);

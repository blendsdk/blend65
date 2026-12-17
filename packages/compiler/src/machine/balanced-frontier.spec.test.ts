import { describe, expect, it } from "vitest";
import { selectOptimizationCandidate } from "./optimization-cost.js";
import type { OptimizationCandidate } from "./optimization-cost.js";

type PathCost = OptimizationCandidate["cost"]["pathCycles"][number];
type ResourceValues = readonly [number, number, number, number];

/** Give each exact cycle cost its semantic path identity. */
function exact(pathId: string, value: number): PathCost {
  return { pathId, cycles: { kind: "exact", value } };
}

/** Build a complete cost vector, including all four required resources. */
function candidate(
  id: string,
  programBytes: number,
  pathCycles: readonly PathCost[],
  resources: ResourceValues = [4, 16, 2, 1],
): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes,
      pathCycles,
      resources: [
        { kind: "standard", id: "zeroPage", value: resources[0] },
        { kind: "standard", id: "residentRam", value: resources[1] },
        { kind: "standard", id: "hardwareStack", value: resources[2] },
        { kind: "standard", id: "scratch", value: resources[3] },
      ],
    },
  };
}

/** Exercise every discovery order of a three-candidate feasible set. */
function permutations(
  first: OptimizationCandidate,
  second: OptimizationCandidate,
  third: OptimizationCandidate,
): readonly (readonly OptimizationCandidate[])[] {
  return [
    [first, second, third],
    [first, third, second],
    [second, first, third],
    [second, third, first],
    [third, first, second],
    [third, second, first],
  ];
}

/** Compare the complete conflict result without imposing component-list order. */
function expectConflict(
  baseline: OptimizationCandidate,
  candidates: readonly OptimizationCandidate[],
  components: readonly string[],
): void {
  const result = selectOptimizationCandidate("balanced", baseline, candidates);
  expect({
    ...result,
    incomparableComponents: [...result.incomparableComponents].sort(),
  }).toEqual({
    kind: "none",
    incomparableComponents: [...components].sort(),
  });
}

describe("complete balanced candidate selection", () => {
  it("selects a genuine complete-vector improvement in every discovery order", () => {
    const baseline = candidate("baseline", 140, [exact("main", 14)]);
    const winner = candidate("winner", 100, [exact("main", 8)], [2, 8, 1, 0]);
    const second = candidate("second", 120, [exact("main", 12)]);
    const third = candidate("third", 130, [exact("main", 13)]);

    for (const candidates of permutations(winner, second, third)) {
      expect(selectOptimizationCandidate("balanced", baseline, candidates)).toEqual({
        kind: "selected",
        candidateId: "winner",
        tieBreak: "none",
        incomparableComponents: [],
      });
    }
  });

  it("does not let exact co-winners hide a conflicting third competitor", () => {
    const baseline = candidate("baseline", 200, [exact("main", 20)]);
    const first = candidate("a", 100, [exact("main", 10)]);
    const second = candidate("b", 100, [exact("main", 10)]);
    const conflicting = candidate("c", 90, [exact("main", 11)]);

    for (const candidates of permutations(first, second, conflicting)) {
      expectConflict(baseline, candidates, ["B", "T:main"]);
    }
  });

  it("retains the baseline when fewer bytes require more cycles", () => {
    const baseline = candidate("baseline", 200, [exact("main", 10)]);
    const smaller = candidate("smaller", 100, [exact("main", 11)]);

    expectConflict(baseline, [smaller], ["B", "T:main"]);
  });

  it("excludes a baseline-regressing competitor from otherwise identical winners", () => {
    const baseline = candidate("baseline", 20, [exact("main", 15)]);
    const first = candidate("a", 10, [exact("main", 10)]);
    const second = candidate("b", 10, [exact("main", 10)]);
    const conflicting = candidate("c", 8, [exact("main", 20)]);

    for (const candidates of permutations(first, second, conflicting)) {
      expect(selectOptimizationCandidate("balanced", baseline, candidates)).toEqual({
        kind: "selected",
        candidateId: "a",
        tieBreak: "stableId",
        incomparableComponents: [],
      });
    }
  });

  it("compares named paths rather than equal sorted cycle vectors", () => {
    const baseline = candidate("baseline", 140, [exact("main", 20), exact("irq", 20)]);
    const first = candidate("a", 100, [exact("main", 8), exact("irq", 12)]);
    const second = candidate("b", 100, [exact("main", 12), exact("irq", 8)]);
    const dominated = candidate("c", 130, [exact("main", 18), exact("irq", 18)]);

    for (const candidates of permutations(first, second, dominated)) {
      expectConflict(baseline, candidates, ["T:main", "T:irq"]);
    }
  });

  it("keeps the baseline when every feasible alternative is equal or worse", () => {
    const baseline = candidate("z-baseline", 100, [exact("main", 10)]);
    const first = candidate("a", 100, [exact("main", 10)]);
    const second = candidate("b", 100, [exact("main", 10)]);
    const dominated = candidate("c", 150, [exact("main", 15)]);

    for (const candidates of permutations(first, second, dominated)) {
      expect(selectOptimizationCandidate("balanced", baseline, candidates)).toEqual({
        kind: "selected",
        candidateId: baseline.id,
        tieBreak: "none",
        incomparableComponents: [],
      });
    }
  });

  it("does not let unknown timing block otherwise identical proved winners", () => {
    const baseline = candidate("baseline", 200, [exact("main", 20)]);
    const first = candidate("a", 100, [exact("main", 10)]);
    const second = candidate("b", 100, [exact("main", 10)]);
    const unknown = candidate("c", 100, [{ pathId: "main", cycles: { kind: "unknown" } }]);

    for (const candidates of permutations(first, second, unknown)) {
      expect(selectOptimizationCandidate("balanced", baseline, candidates)).toEqual({
        kind: "selected",
        candidateId: "a",
        tieBreak: "stableId",
        incomparableComponents: [],
      });
    }
  });

  it.each([
    { resource: "zeroPage", values: [5, 16, 2, 1] },
    { resource: "residentRam", values: [4, 17, 2, 1] },
    { resource: "hardwareStack", values: [4, 16, 3, 1] },
    { resource: "scratch", values: [4, 16, 2, 2] },
  ] as const)("does not let exact co-winners hide a $resource tradeoff", ({ resource, values }) => {
    const baseline = candidate("baseline", 200, [exact("main", 20)], [8, 32, 4, 4]);
    const first = candidate("a", 100, [exact("main", 10)]);
    const second = candidate("b", 100, [exact("main", 10)]);
    const conflicting = candidate("c", 90, [exact("main", 10)], values);

    for (const candidates of permutations(first, second, conflicting)) {
      expectConflict(baseline, candidates, ["B", `R:${resource}`]);
    }
  });
});

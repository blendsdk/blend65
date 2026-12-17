import { describe, expect, it } from "vitest";
import { selectOptimizationCandidate } from "./optimization-cost.js";
import type { OptimizationCandidate } from "./optimization-cost.js";

type PathCost = OptimizationCandidate["cost"]["pathCycles"][number];
type ResourceCost = OptimizationCandidate["cost"]["resources"][number];

const completeResources: readonly ResourceCost[] = [
  { kind: "standard", id: "zeroPage", value: 1 },
  { kind: "standard", id: "residentRam", value: 1 },
  { kind: "standard", id: "hardwareStack", value: 1 },
  { kind: "standard", id: "scratch", value: 1 },
];

/** Keep exact cycle costs attached to their semantic path identities. */
function exact(pathId: string, value: number): PathCost {
  return { pathId, cycles: { kind: "exact", value } };
}

/** Preserve both the expression and its declared variable domain. */
function symbolic(expression: string, minimum: number, maximum: number): PathCost {
  return {
    pathId: "main",
    cycles: {
      kind: "symbolic",
      expression,
      variables: [{ name: "n", minimum, maximum }],
    },
  };
}

/** Supply explicit named paths and resources without repairing malformed input. */
function candidate(
  id: string,
  programBytes: number,
  pathCycles: readonly PathCost[],
  resources: readonly ResourceCost[] = completeResources,
): OptimizationCandidate {
  return { id, cost: { programBytes, pathCycles, resources } };
}

/** An unproved peer cannot block a proved byte improvement, in either discovery order. */
function expectUnprovedPath(baselinePath: PathCost, competingPath: PathCost): void {
  const baseline = candidate("baseline", 20, [baselinePath]);
  const first = candidate("a", 10, [baselinePath]);
  const second = candidate("b", 10, [competingPath]);

  for (const candidates of [
    [first, second],
    [second, first],
  ]) {
    expect(selectOptimizationCandidate("balanced", baseline, candidates)).toEqual({
      kind: "selected",
      candidateId: "a",
      tieBreak: "none",
      incomparableComponents: [],
    });
  }
}

describe("balanced path and resource comparability", () => {
  it("does not equate crossing symbolic formulas with identical variable domains", () => {
    expectUnprovedPath(symbolic("2 * n", 0, 10), symbolic("20 - n", 0, 10));
  });

  it("does not equate different expressions merely because their variable domains overlap", () => {
    expectUnprovedPath(symbolic("n * n", 0, 10), symbolic("n * n + 1", 5, 15));
  });

  it("does not equate identical expression text over mismatched domains", () => {
    expectUnprovedPath(symbolic("20 - n", 0, 10), symbolic("20 - n", 0, 15));
  });

  it("uses stable IDs when complete symbolic expressions and domains are identical", () => {
    const baseline = candidate("baseline", 20, [symbolic("20 - n", 0, 10)]);
    const first = candidate("a", 10, [symbolic("20 - n", 0, 10)]);
    const second = candidate("b", 10, [symbolic("20 - n", 0, 10)]);

    for (const candidates of [
      [first, second],
      [second, first],
    ]) {
      expect(selectOptimizationCandidate("balanced", baseline, candidates)).toEqual({
        kind: "selected",
        candidateId: "a",
        tieBreak: "stableId",
        incomparableComponents: [],
      });
    }
  });

  it("recognizes complete ties after paths and resources are reordered by identity", () => {
    const baseline = candidate("baseline", 20, [symbolic("20 - n", 0, 10), exact("irq", 8)]);
    const first = candidate(
      "a",
      10,
      [exact("irq", 8), symbolic("20 - n", 0, 10)],
      [...completeResources].reverse(),
    );
    const second = candidate("b", 10, [symbolic("20 - n", 0, 10), exact("irq", 8)]);

    for (const candidates of [
      [first, second],
      [second, first],
    ]) {
      expect(selectOptimizationCandidate("balanced", baseline, candidates)).toEqual({
        kind: "selected",
        candidateId: "a",
        tieBreak: "stableId",
        incomparableComponents: [],
      });
    }
  });

  it.each([
    {
      identityError: "duplicate path",
      paths: [exact("main", 10), exact("main", 10)],
      resources: completeResources,
    },
    {
      identityError: "missing path",
      paths: [exact("main", 10)],
      resources: completeResources,
    },
    {
      identityError: "duplicate resource",
      paths: [exact("main", 10), exact("irq", 10)],
      resources: [
        { kind: "standard", id: "zeroPage", value: 1 },
        { kind: "standard", id: "residentRam", value: 1 },
        { kind: "standard", id: "hardwareStack", value: 1 },
        { kind: "standard", id: "zeroPage", value: 1 },
      ],
    },
    {
      identityError: "missing resource",
      paths: [exact("main", 10), exact("irq", 10)],
      resources: [
        { kind: "standard", id: "zeroPage", value: 1 },
        { kind: "standard", id: "residentRam", value: 1 },
        { kind: "standard", id: "hardwareStack", value: 1 },
      ],
    },
  ] satisfies readonly {
    identityError: string;
    paths: readonly PathCost[];
    resources: readonly ResourceCost[];
  }[])("does not use stable IDs to resolve a $identityError", ({ paths, resources }) => {
    const baseline = candidate("baseline", 20, [exact("main", 10), exact("irq", 10)]);
    const first = candidate("a", 10, paths, resources);
    const second = candidate("b", 10, paths, resources);

    for (const candidates of [
      [first, second],
      [second, first],
    ]) {
      // Malformed identities cannot establish a complete tie.
      expect(selectOptimizationCandidate("balanced", baseline, candidates).kind).toBe("none");
    }
  });

  it("does not stop at an improvement before checking an unknown second path", () => {
    const baseline = candidate("baseline", 20, [exact("main", 20), exact("irq", 20)]);
    const improvedFirstPath = candidate("a", 10, [
      exact("main", 10),
      { pathId: "irq", cycles: { kind: "unknown" } },
    ]);

    expect(selectOptimizationCandidate("balanced", baseline, [improvedFirstPath])).toEqual({
      kind: "none",
      incomparableComponents: ["T:irq"],
    });
  });
});

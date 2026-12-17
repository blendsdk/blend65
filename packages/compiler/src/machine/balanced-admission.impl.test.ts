import { describe, expect, it } from "vitest";
import { selectOptimizationCandidate } from "./optimization-cost.js";
import type {
  OptimizationCandidate,
  OptimizationCycleMeasurement,
  OptimizationSelection,
} from "./optimization-cost.js";

type Resources = readonly [number, number, number, number];

/** Construct complete vectors without borrowing the production comparison logic. */
function candidate(
  id: string,
  bytes = 100,
  cycles: OptimizationCycleMeasurement = { kind: "exact", value: 100 },
  resources: Resources = [4, 100, 4, 4],
): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes: bytes,
      pathCycles: [{ pathId: "main", cycles }],
      resources: [
        { kind: "standard", id: "zeroPage", value: resources[0] },
        { kind: "standard", id: "residentRam", value: resources[1] },
        { kind: "standard", id: "hardwareStack", value: resources[2] },
        { kind: "standard", id: "scratch", value: resources[3] },
      ],
    },
  };
}

/** Both discovery orders must publish exactly the same evidence and identity. */
function expectSelection(
  baseline: OptimizationCandidate,
  alternatives: readonly OptimizationCandidate[],
  expected: OptimizationSelection,
): void {
  for (const order of [alternatives, [...alternatives].reverse()])
    expect(selectOptimizationCandidate("balanced", baseline, order)).toEqual(expected);
}

const baseline = candidate("baseline");
const exact = (value: number): OptimizationCycleMeasurement => ({ kind: "exact", value });
const selected = (
  candidateId: string,
): Extract<OptimizationSelection, { readonly kind: "selected" }> => ({
  kind: "selected",
  candidateId,
  tieBreak: "none",
  incomparableComponents: [],
});

describe("balanced baseline admission", () => {
  it.each([
    ["zeroPage", [3, 100, 4, 4]],
    ["residentRam", [4, 99, 4, 4]],
    ["hardwareStack", [4, 100, 3, 4]],
    ["scratch", [4, 100, 4, 3]],
  ] satisfies readonly [string, Resources][])(
    "should not let a byte-regressing alternative's better %s block a winner",
    (_resource, resources) => {
      const winner = candidate("winner", 90, exact(90));
      const regressing = candidate("regressing", 110, exact(80), resources);
      expectSelection(baseline, [winner, regressing], selected("winner"));
    },
  );

  it.each([
    ["zeroPage", [5, 100, 4, 4]],
    ["residentRam", [4, 101, 4, 4]],
    ["hardwareStack", [4, 100, 5, 4]],
    ["scratch", [4, 100, 4, 5]],
  ] satisfies readonly [string, Resources][])(
    "should reject a cheaper alternative that regresses %s",
    (_resource, resources) => {
      const winner = candidate("winner", 90, exact(90));
      const regressing = candidate("regressing", 80, exact(80), resources);
      expectSelection(baseline, [winner, regressing], selected("winner"));
    },
  );

  it.each([
    ["unknown", { kind: "unknown" }],
    ["slower", { kind: "exact", value: 101 }],
    ["crossing", { kind: "range", minimum: 80, maximum: 110 }],
    [
      "symbolic",
      { kind: "symbolic", expression: "n", variables: [{ name: "n", minimum: 0, maximum: 90 }] },
    ],
  ] satisfies readonly [string, OptimizationCycleMeasurement][])(
    "should not let an alternative with %s cycles win or block",
    (_reason, cycles) => {
      const winner = candidate("winner", 90, exact(90));
      const unproved = candidate("unproved", 80, cycles, [3, 90, 3, 3]);
      expectSelection(baseline, [unproved, winner], selected("winner"));
    },
  );

  it("should keep the baseline when two no-regression competitors trade bytes for time", () => {
    const smaller = candidate("smaller", 80, exact(95));
    const faster = candidate("faster", 90, exact(80));
    const excluded = candidate("excluded", 50, { kind: "unknown" }, [5, 100, 4, 4]);
    expectSelection(baseline, [smaller, excluded, faster], {
      kind: "none",
      incomparableComponents: ["B", "T:main"],
    });
  });

  it("should let a complete-vector winner settle conflicting qualified competitors", () => {
    const smaller = candidate("smaller", 80, exact(95));
    const faster = candidate("faster", 90, exact(80));
    const winner = candidate("winner", 70, exact(70));
    expectSelection(baseline, [smaller, winner, faster], selected("winner"));
  });

  it("should use stable IDs only for exact ties between strict improvements", () => {
    expectSelection(baseline, [candidate("z", 90), candidate("a", 90)], {
      ...selected("a"),
      kind: "selected",
      candidateId: "a",
      tieBreak: "stableId",
    });
  });

  it("should keep the baseline rather than selecting a merely identical alternative", () => {
    expectSelection(baseline, [candidate("a")], selected(baseline.id));
  });

  it("should not let an equal candidate hide unproved baseline optimality", () => {
    expectSelection(baseline, [candidate("a"), candidate("unknown", 90, { kind: "unknown" })], {
      kind: "none",
      incomparableComponents: ["T:main"],
    });
  });

  it("should select the baseline itself when no alternatives exist", () => {
    expectSelection(baseline, [], selected(baseline.id));
  });

  it("should select the baseline over wholly dominated alternatives", () => {
    expectSelection(
      baseline,
      [candidate("dominated", 110, exact(110)), candidate("equal")],
      selected(baseline.id),
    );
  });

  it.each([
    ["zeroPage", [3, 100, 4, 4]],
    ["residentRam", [4, 99, 4, 4]],
    ["hardwareStack", [4, 100, 3, 4]],
    ["scratch", [4, 100, 4, 3]],
  ] satisfies readonly [string, Resources][])(
    "should not call the baseline best when an alternative uses less %s",
    (resource, resources) => {
      expectSelection(baseline, [candidate("tradeoff", 110, exact(100), resources)], {
        kind: "none",
        incomparableComponents: ["B", `R:${resource}`],
      });
    },
  );

  it.each([
    ["unknown", { kind: "unknown" }],
    ["crossing", { kind: "range", minimum: 80, maximum: 110 }],
  ] satisfies readonly [string, OptimizationCycleMeasurement][])(
    "should not call the baseline best when another measurement is %s",
    (_reason, cycles) => {
      expectSelection(baseline, [candidate("unproved", 100, cycles)], {
        kind: "none",
        incomparableComponents: ["T:main"],
      });
    },
  );

  it("should report baseline-admission blockers when no alternative qualifies", () => {
    expectSelection(
      baseline,
      [candidate("unknown", 90, { kind: "unknown" }), candidate("tradeoff", 80, exact(110))],
      { kind: "none", incomparableComponents: ["B", "T:main"] },
    );
  });

  it("should retain missing resource identities as admission blockers", () => {
    const incomplete = candidate("incomplete", 90);
    expectSelection(
      baseline,
      [
        {
          ...incomplete,
          cost: { ...incomplete.cost, resources: incomplete.cost.resources.slice(1) },
        },
      ],
      {
        kind: "none",
        incomparableComponents: ["R:hardwareStack", "R:residentRam", "R:scratch", "R:zeroPage"],
      },
    );
  });
});

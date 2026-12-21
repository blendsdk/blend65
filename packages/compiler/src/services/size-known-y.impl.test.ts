import { describe, expect, it } from "vitest";
import {
  selectFeasibleBalancedCandidate,
  selectOptimizationCandidate,
} from "../machine/optimization-cost.js";
import type {
  OptimizationCandidate,
  OptimizationCycleMeasurement,
} from "../machine/optimization-cost.js";
import { knownYSelection } from "./size-known-y.js";

/** One candidate with two named cycle regions; resources are held equal. */
function candidate(
  id: string,
  startup: OptimizationCycleMeasurement,
  iteration: OptimizationCycleMeasurement,
  programBytes = 100,
): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes,
      pathCycles: [
        { pathId: "program.startup", cycles: startup },
        { pathId: "program.iteration", cycles: iteration },
      ],
      resources: [
        { kind: "standard", id: "zeroPage", value: 0 },
        { kind: "standard", id: "residentRam", value: 0 },
        { kind: "standard", id: "hardwareStack", value: 0 },
        { kind: "standard", id: "scratch", value: 0 },
      ],
    },
  };
}

const exact = (value: number): OptimizationCycleMeasurement => ({ kind: "exact", value });
const unknown: OptimizationCycleMeasurement = { kind: "unknown" };

describe("known-Y rebuild selection", () => {
  it("should not publish a rebuild while another competitor leaves the choice unresolved", () => {
    const fallback = candidate("fallback", exact(100), exact(80));
    const competitors = [candidate("other", unknown, exact(70))];
    const initial = selectOptimizationCandidate("speed", fallback, competitors);
    expect(initial.kind).toBe("none");
    const rebuilt = candidate("fallback:known-y", exact(98), exact(80));
    expect(knownYSelection("speed", fallback, competitors, initial, rebuilt)).toEqual(initial);
  });

  it("should publish a strictly cheaper rebuild of the selected winner", () => {
    const fallback = candidate("fallback", exact(100), exact(80), 120);
    const winner = candidate("winner", exact(90), exact(70), 110);
    const initial = selectOptimizationCandidate("speed", fallback, [winner]);
    expect(initial).toMatchObject({ kind: "selected", candidateId: "winner" });
    const rebuilt = candidate("winner:known-y", exact(88), exact(70), 106);
    expect(knownYSelection("speed", fallback, [winner], initial, rebuilt)).toMatchObject({
      kind: "selected",
      candidateId: "winner:known-y",
    });
  });

  it("should keep the winner when the rebuild only ties it", () => {
    const fallback = candidate("fallback", exact(100), exact(80), 120);
    const winner = candidate("winner", exact(90), exact(70), 110);
    const initial = selectOptimizationCandidate("size", fallback, [winner]);
    const rebuilt = candidate("winner:known-y", exact(90), exact(70), 110);
    expect(knownYSelection("size", fallback, [winner], initial, rebuilt)).toEqual(initial);
  });

  it("should keep the winner when no rebuild was produced", () => {
    const fallback = candidate("fallback", exact(100), exact(80), 120);
    const winner = candidate("winner", exact(90), exact(70), 110);
    const initial = selectOptimizationCandidate("balanced", fallback, [winner]);
    expect(knownYSelection("balanced", fallback, [winner], initial, null)).toEqual(initial);
  });

  it("should not rebuild a balanced fallback when all alternatives fail admission", () => {
    const fallback = candidate("fallback", exact(100), exact(80));
    const competitors = [candidate("unproved", unknown, exact(70), 90)];
    const initial = selectOptimizationCandidate("balanced", fallback, competitors);
    expect(initial).toEqual({ kind: "none", incomparableComponents: ["T:program.startup"] });
    const rebuilt = candidate("fallback:known-y", exact(90), exact(70), 80);
    expect(knownYSelection("balanced", fallback, competitors, initial, rebuilt)).toEqual(initial);
  });

  it.each([
    { reason: "baseline-only", competitors: [] },
    { reason: "equal competitors", competitors: [candidate("a", exact(100), exact(80))] },
    {
      reason: "dominated competitors",
      competitors: [candidate("dominated", exact(110), exact(90), 110)],
    },
  ])("should not rebuild a selected balanced baseline with $reason", ({ competitors }) => {
    const fallback = candidate("fallback", exact(100), exact(80));
    const initial = selectOptimizationCandidate("balanced", fallback, competitors);
    expect(initial).toEqual({
      kind: "selected",
      candidateId: fallback.id,
      tieBreak: "none",
      incomparableComponents: [],
    });
    const rebuilt = candidate("fallback:known-y", exact(90), exact(70), 80);
    expect(knownYSelection("balanced", fallback, competitors, initial, rebuilt)).toEqual(initial);
  });

  it.each(["speed", "size"] as const)(
    "should keep existing baseline rebuild admission in %s",
    (mode) => {
      const fallback = candidate("fallback", exact(100), exact(80));
      const initial = selectOptimizationCandidate(mode, fallback, []);
      const rebuilt = candidate("fallback:known-y", exact(90), exact(70), 80);
      expect(knownYSelection(mode, fallback, [], initial, rebuilt)).toMatchObject({
        kind: "selected",
        candidateId: rebuilt.id,
      });
    },
  );

  it("should publish the balanced winner's cheaper sibling despite excluded alternatives", () => {
    const fallback = candidate("fallback", exact(100), exact(80));
    const winner = candidate("winner", exact(90), exact(70), 90);
    const competitors = [
      winner,
      candidate("regressing", exact(110), exact(60), 80),
      candidate("unproved", unknown, exact(60), 80),
    ];
    const initial = selectOptimizationCandidate("balanced", fallback, competitors);
    expect(initial).toMatchObject({ kind: "selected", candidateId: "winner" });
    const rebuilt = candidate("winner:known-y", exact(85), exact(65), 85);
    expect(knownYSelection("balanced", fallback, competitors, initial, rebuilt)).toEqual({
      kind: "selected",
      candidateId: rebuilt.id,
      tieBreak: "none",
      incomparableComponents: [],
    });
  });

  it("should not rebuild the balanced fallback to resolve two qualified competitors", () => {
    const fallback = candidate("fallback", exact(100), exact(80));
    const competitors = [
      candidate("smaller", exact(95), exact(75), 80),
      candidate("faster", exact(90), exact(70), 90),
    ];
    const initial = selectOptimizationCandidate("balanced", fallback, competitors);
    expect(initial).toEqual({
      kind: "none",
      incomparableComponents: ["B", "T:program.iteration", "T:program.startup"],
    });
    const rebuilt = candidate("fallback:known-y", exact(80), exact(60), 70);
    expect(knownYSelection("balanced", fallback, competitors, initial, rebuilt)).toEqual(initial);
  });

  it("should keep an exact balanced tie even if the sibling has a smaller ID", () => {
    const fallback = candidate("fallback", exact(100), exact(80));
    const winner = candidate("winner", exact(90), exact(70), 90);
    const initial = selectOptimizationCandidate("balanced", fallback, [winner]);
    const rebuilt = candidate("a", exact(90), exact(70), 90);
    expect(knownYSelection("balanced", fallback, [winner], initial, rebuilt)).toEqual(initial);
  });

  it("should preserve an unresolved unfiltered decision after none was rejected", () => {
    const surrogate = candidate("surrogate", exact(100), exact(80));
    const competitors = [
      candidate("smaller", exact(90), exact(70), 90),
      candidate("faster", exact(80), exact(60), 110),
    ];
    const initial = selectFeasibleBalancedCandidate([surrogate, ...competitors]);
    expect(initial.kind).toBe("none");
    const rebuilt = candidate("surrogate:known-y", exact(70), exact(50), 80);
    expect(knownYSelection("balanced", surrogate, competitors, initial, rebuilt, false)).toEqual(
      initial,
    );
  });

  it("should improve an unfiltered winner without imposing a new surrogate threshold", () => {
    const surrogate = candidate("surrogate", exact(100), exact(80));
    const initial = selectFeasibleBalancedCandidate([surrogate]);
    expect(initial).toMatchObject({ kind: "selected", candidateId: "surrogate" });
    const rebuilt = candidate("surrogate:known-y", exact(90), exact(70), 90);
    expect(knownYSelection("balanced", surrogate, [], initial, rebuilt, false)).toMatchObject({
      kind: "selected",
      candidateId: rebuilt.id,
    });
  });

  it("should improve overlapping surrogate ranges through unfiltered balanced ranking", () => {
    const surrogate = candidate(
      "surrogate",
      { kind: "range", minimum: 10, maximum: 20 },
      exact(80),
    );
    const initial = selectFeasibleBalancedCandidate([surrogate]);
    expect(initial).toMatchObject({ kind: "selected", candidateId: surrogate.id });
    const rebuilt = candidate(
      "surrogate:known-y",
      { kind: "range", minimum: 9, maximum: 15 },
      exact(80),
      90,
    );
    expect(knownYSelection("balanced", surrogate, [], initial, rebuilt, false)).toEqual({
      kind: "selected",
      candidateId: rebuilt.id,
      tieBreak: "none",
      incomparableComponents: [],
    });
  });
});

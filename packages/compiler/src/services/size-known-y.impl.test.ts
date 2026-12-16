import { describe, expect, it } from "vitest";
import { selectOptimizationCandidate } from "../machine/optimization-cost.js";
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
});

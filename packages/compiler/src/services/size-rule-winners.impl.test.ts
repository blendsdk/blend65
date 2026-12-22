import { describe, expect, it } from "vitest";
import type {
  OptimizationCandidate,
  OptimizationCycleMeasurement,
} from "../machine/optimization-cost.js";
import { ruleWinnerIds } from "./size-rule-winners.js";

const KNOWN = (value: number): OptimizationCycleMeasurement => ({ kind: "exact", value });
const UNKNOWN: OptimizationCycleMeasurement = { kind: "unknown" };

/** One candidate with bytes, one path and a zero-page count. */
function entrant(
  id: string,
  programBytes: number,
  cycles: OptimizationCycleMeasurement,
  zeroPage: number,
): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes,
      pathCycles: [{ pathId: "program.entry-to-return", cycles }],
      resources: [
        { kind: "standard", id: "zeroPage", value: zeroPage },
        { kind: "standard", id: "residentRam", value: programBytes },
        { kind: "standard", id: "hardwareStack", value: 2 },
        { kind: "standard", id: "scratch", value: 0 },
      ],
    },
  };
}

describe("winners of every selection rule", () => {
  // The direct build is fastest; "small" is smallest; "middle" is neither.
  const direct = entrant("p:none", 140, KNOWN(100), 0);
  const small = entrant("p:small", 100, KNOWN(150), 2);
  const middle = entrant("p:middle", 120, KNOWN(140), 2);

  it("should name the speed, size and balanced winners once each, in byte order", () => {
    // Balanced keeps the direct build: nothing is weakly no worse in every component.
    expect(ruleWinnerIds([direct, small, middle], "p:none", "p:small")).toEqual([
      "p:none",
      "p:small",
    ]);
  });

  it("should use the balanced rule over all entrants when there is no feasible direct build", () => {
    const smaller = entrant("p:smaller", 90, KNOWN(140), 2);
    expect(ruleWinnerIds([small, smaller], undefined, "p:small")).toEqual(["p:smaller"]);
  });

  it("should contribute each rule's own fallback when that rule selects nothing", () => {
    const unknownA = entrant("p:a", 100, UNKNOWN, 2);
    const unknownB = entrant("p:b", 100, UNKNOWN, 2);
    const unknownDirect = entrant("p:none", 120, UNKNOWN, 0);
    // Size and speed cannot rank two unknown builds of equal size and resources;
    // balanced cannot admit an unknown challenger against the direct build.
    expect(ruleWinnerIds([unknownDirect, unknownA, unknownB], "p:none", "p:a")).toEqual([
      "p:a",
      "p:none",
    ]);
  });

  it("should skip a rule whose baseline is not an entrant", () => {
    // Balanced names a direct build that is not offered, so only speed (the
    // faster "middle") and size (the smaller "small") contribute.
    expect(ruleWinnerIds([small, middle], "p:none", "p:small")).toEqual(["p:middle", "p:small"]);
  });
});

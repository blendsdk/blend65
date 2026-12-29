import { describe, expect, it } from "vitest";
import {
  compareKnownOptimizationCosts,
  compareOptimizationCosts,
  type OptimizationCostVector,
} from "./optimization-cost.js";

/** A file, the bytes of it that are not padding, zero page and time. */
const cost = (
  programBytes: number,
  usedBytes: number | undefined,
  zeroPage: number,
  cycles: number,
): OptimizationCostVector => ({
  programBytes,
  ...(usedBytes === undefined ? {} : { usedBytes }),
  resources: (["zeroPage", "residentRam", "hardwareStack", "scratch"] as const).map((id) => ({
    kind: "standard" as const,
    id,
    value: id === "zeroPage" ? zeroPage : 0,
  })),
  pathCycles: [{ pathId: "main", cycles: { kind: "exact", value: cycles } }],
});

describe("the order of size", () => {
  // Every step differs from the one before it in one measure, and is worse in all that follow.
  const best = [
    cost(100, 90, 9, 9),
    cost(101, 50, 9, 9),
    cost(101, 51, 1, 9),
    cost(101, 51, 2, 1),
    cost(101, 51, 2, 2),
  ];

  it("should be the file, the bytes in use, zero page and then time", () => {
    for (const [left, one] of best.entries())
      for (const [right, other] of best.entries()) {
        const expected = left < right ? "less" : left > right ? "greater" : "equal";
        expect(compareOptimizationCosts("size", one, other).kind).toBe(expected);
      }
  });

  it("should decide by the bytes in use before a time that is not known", () => {
    const unknown = {
      ...cost(101, 50, 9, 0),
      pathCycles: [{ pathId: "main", cycles: { kind: "unknown" as const } }],
    };
    expect(compareOptimizationCosts("size", unknown, best[2]!).kind).toBe("less");
    expect(compareKnownOptimizationCosts("size", unknown, best[2]!).kind).toBe("less");
  });

  it("should compare the file alone, and then zero page, without a count of the bytes in use", () => {
    const order = (left: OptimizationCostVector, right: OptimizationCostVector) =>
      compareKnownOptimizationCosts("size", left, right).kind;
    expect(order(cost(100, undefined, 9, 0), cost(101, undefined, 0, 0))).toBe("less");
    expect(order(cost(100, undefined, 9, 0), cost(100, undefined, 1, 0))).toBe("greater");
  });
});

describe("the order of the other modes", () => {
  it.each(["speed", "balanced"] as const)("should not see the bytes in use in %s", (mode) => {
    expect(compareOptimizationCosts(mode, cost(9, 5, 2, 7), cost(9, 6, 2, 7)).kind).toBe("equal");
  });
});

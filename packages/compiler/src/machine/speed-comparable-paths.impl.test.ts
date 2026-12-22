import { describe, expect, it } from "vitest";
import { compareOptimizationCosts, selectOptimizationCandidate } from "./optimization-cost.js";
import type { OptimizationCostVector, OptimizationCycleMeasurement } from "./optimization-cost.js";

const KNOWN = (value: number): OptimizationCycleMeasurement => ({ kind: "exact", value });
const UNKNOWN: OptimizationCycleMeasurement = { kind: "unknown" };

/** A complete vector: bytes, named path cycles and the zero-page count. */
function cost(
  programBytes: number,
  paths: Readonly<Record<string, OptimizationCycleMeasurement>>,
  zeroPage = 0,
): OptimizationCostVector {
  return {
    programBytes,
    pathCycles: Object.entries(paths).map(([pathId, cycles]) => ({ pathId, cycles })),
    resources: [
      { kind: "standard", id: "zeroPage", value: zeroPage },
      { kind: "standard", id: "residentRam", value: 100 },
      { kind: "standard", id: "hardwareStack", value: 2 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
  };
}

describe("speed compares only paths known on both sides", () => {
  it("should decide on the known startup when the loop is unknown on both sides", () => {
    const faster = cost(120, { startup: KNOWN(781), loop: UNKNOWN }, 0);
    const slower = cost(110, { startup: KNOWN(792), loop: UNKNOWN }, 10);
    expect(compareOptimizationCosts("speed", faster, slower).kind).toBe("less");
    expect(compareOptimizationCosts("speed", slower, faster).kind).toBe("greater");
  });

  it("should fall to resources, then bytes, when the comparable paths tie", () => {
    const fewerPage = cost(130, { startup: KNOWN(500), loop: UNKNOWN }, 0);
    const morePage = cost(100, { startup: KNOWN(500), loop: UNKNOWN }, 2);
    expect(compareOptimizationCosts("speed", fewerPage, morePage).kind).toBe("less");
    const smaller = cost(100, { startup: KNOWN(500), loop: UNKNOWN }, 2);
    expect(compareOptimizationCosts("speed", smaller, morePage).kind).toBe("equal");
    expect(
      compareOptimizationCosts("speed", cost(99, { startup: KNOWN(500) }, 2), morePage).kind,
    ).toBe("incomparable");
  });

  it("should keep a pair with no path known on both sides incomparable, not tied", () => {
    // One zero-page byte is no timing evidence.
    const left = cost(126, { program: UNKNOWN }, 0);
    const right = cost(111, { program: UNKNOWN }, 1);
    expect(compareOptimizationCosts("speed", left, right)).toEqual({
      kind: "incomparable",
      components: ["T:program"],
    });
    expect(
      selectOptimizationCandidate("speed", { id: "b", cost: right }, [{ id: "a", cost: left }]),
    ).toEqual({
      kind: "none",
      incomparableComponents: ["T:program"],
    });
  });

  it("should keep a path unknown on one side only blocking the comparison", () => {
    const known = cost(100, { startup: KNOWN(10), loop: KNOWN(5) });
    const unmeasured = cost(100, { startup: KNOWN(9), loop: UNKNOWN });
    expect(compareOptimizationCosts("speed", unmeasured, known)).toEqual({
      kind: "incomparable",
      components: ["T:loop"],
    });
  });

  it("should leave size's own cycle tie-break unchanged for paths unknown on both sides", () => {
    const left = cost(100, { startup: KNOWN(5), loop: UNKNOWN });
    const right = cost(100, { startup: KNOWN(6), loop: UNKNOWN });
    expect(compareOptimizationCosts("size", left, right).kind).toBe("incomparable");
  });
});

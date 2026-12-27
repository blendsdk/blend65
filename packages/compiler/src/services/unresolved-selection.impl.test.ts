import { describe, expect, it } from "vitest";
import type { SizeCostVector, SizeEvidenceCandidate } from "./evidence.js";
import { selectWholeProgram } from "./whole-program-selection.js";
import type { SelectionEntry, WholeProgramSelectionInput } from "./whole-program-selection.js";

/** Fully known size keys beside a deliberately unmeasured timing path. */
function cost(bytes: number, zeroPage = 0, known = false): SizeCostVector {
  return {
    programBytes: bytes,
    pathCycles: [
      { pathId: "entry", cycles: known ? { kind: "exact", value: 10 } : { kind: "unknown" } },
    ],
    resources: [
      { kind: "standard", id: "zeroPage", value: zeroPage },
      { kind: "standard", id: "residentRam", value: 100 },
      { kind: "standard", id: "hardwareStack", value: 2 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
  };
}

/**
 * Keep discovery order and the original fallback separate from later entrants. The direct build
 * carries the mark for plain lowering, as every direct build of the compiler does.
 */
function choose(
  mode: "size" | "speed" | "balanced",
  rows: readonly (readonly [string, SizeCostVector])[],
  startupGuard?: WholeProgramSelectionInput<SelectionEntry>["startupGuard"],
) {
  const feasible = new Map<string, SelectionEntry>(
    rows.map(([id, cost]) => [id, id === "p:none" ? { cost, plain: true } : { cost }]),
  );
  const evidence: SizeEvidenceCandidate[] = rows.map(([id, vector]) => ({
    id,
    feasibility: { kind: "feasible", vector },
  }));
  const result = selectWholeProgram({
    mode,
    feasible,
    evidence,
    directId: "p:none",
    directFeasible: feasible.has("p:none"),
    referenceRejected: false,
    sizeBaselineId: "p:base",
    sizeWinnerId: "p:base",
    proveRoutes: () => undefined,
    ...(startupGuard === undefined ? {} : { startupGuard }),
    startupRefusal: { kind: "semantics", detail: "startup refused", sourceSites: [] },
    scope: "main",
    sourceSites: [],
  });
  if (result.kind !== "decided") throw new Error("Expected complete eligible fallback");
  return result;
}

describe("unresolved whole-program fallbacks", () => {
  it.each(["size", "speed"] as const)(
    "should include a later smaller entrant without resolving %s",
    (mode) => {
      const result = choose(mode, [
        ["p:base", cost(100)],
        ["p:z", cost(90)],
        ["p:base:known-y", cost(90)],
      ]);
      expect(result.decision.selectedCandidateId).toBe("p:base:known-y");
      expect(result.resolved).toBe(false);
      expect(result.unresolvedComponents).toEqual(["T:entry"]);
      expect(result.decision.incomparableComponents).toEqual(["T:entry"]);
    },
  );

  it("should publish one of two smaller size ties when only one timing is unknown", () => {
    const result = choose("size", [
      ["p:base", cost(100, 0, true)],
      ["p:z", cost(90, 0, true)],
      ["p:a", cost(90)],
    ]);
    expect(result.decision.selectedCandidateId).toBe("p:a");
    expect(result.resolved).toBe(false);
    expect(result.decision.incomparableComponents).toEqual(["T:entry"]);
  });

  it.each(["size", "speed"] as const)(
    "should settle an exact known-key tie by identity in %s",
    (mode) => {
      const first = choose(mode, [
        ["p:base", cost(100)],
        ["p:z", cost(90)],
        ["p:a", cost(90)],
      ]);
      const reversed = choose(mode, [
        ["p:a", cost(90)],
        ["p:z", cost(90)],
        ["p:base", cost(100)],
      ]);
      expect(first.decision.selectedCandidateId).toBe("p:a");
      expect(reversed.decision.selectedCandidateId).toBe("p:a");
      expect(first.resolved).toBe(false);
      expect(reversed.resolved).toBe(false);
    },
  );

  it("should keep none out of speed fallback even when it wins every known size key", () => {
    const result = choose("speed", [
      ["p:base", cost(100, 2)],
      ["p:none", cost(80)],
      ["p:late", cost(90, 1)],
    ]);
    expect(result.decision.selectedCandidateId).toBe("p:late");
    expect(result.resolved).toBe(false);
  });

  it("should use resources before bytes for speed fallback", () => {
    const result = choose("speed", [
      ["p:base", cost(90, 2)],
      ["p:late", cost(100, 1)],
    ]);
    expect(result.decision.selectedCandidateId).toBe("p:late");
  });

  it("should use bytes before resources for size fallback", () => {
    const result = choose("size", [
      ["p:base", cost(100, 1)],
      ["p:late", cost(90, 2)],
    ]);
    expect(result.decision.selectedCandidateId).toBe("p:late");
  });

  it("should never publish an entrant refused by the startup guard", () => {
    const result = choose(
      "speed",
      [
        ["p:base", cost(100)],
        ["p:refused", cost(70)],
        ["p:late", cost(90)],
      ],
      () => (challenger) => challenger.cost.programBytes === 70,
    );
    expect(result.decision.selectedCandidateId).toBe("p:late");
    expect(result.decision.candidates.find(({ id }) => id === "p:refused")?.feasibility.kind).toBe(
      "rejected",
    );
    expect(result.resolved).toBe(false);
  });

  it("should recheck the startup guard against the fallback actually published", () => {
    const observed: number[] = [];
    const result = choose(
      "speed",
      [
        ["p:base", cost(100)],
        ["p:late", cost(90)],
      ],
      (baseline) => {
        observed.push(baseline.cost.programBytes);
        return undefined;
      },
    );
    expect(result.decision.selectedCandidateId).toBe("p:late");
    expect(observed.at(-1)).toBe(90);
    expect(result.resolved).toBe(false);
  });

  it("should leave the balanced fallback unchanged", () => {
    const result = choose("balanced", [
      ["p:none", cost(120)],
      ["p:base", cost(100)],
      ["p:late", cost(90)],
    ]);
    expect(result.decision.selectedCandidateId).toBe("p:none");
    expect(result.resolved).toBe(false);
  });
});

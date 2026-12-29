import { describe, expect, it } from "vitest";
import { decision } from "../artifacts/costs-decision-validator.js";
import { orderFixture, orderProfile } from "../layout/function-order-test-support.js";
import { tryC64FunctionOrder } from "../layout/c64-function-order.js";
import { laterBuildDecision } from "./evidence.js";
import type { SizeCostVector, SizeEvidenceDecision } from "./evidence.js";
import type { RouteProofRecord } from "../machine/route-proof.js";

/** A reconciled incumbent whose whole-program timing remains unknown. */
function incumbent(): SizeEvidenceDecision {
  const vector: SizeCostVector = {
    programBytes: 40,
    pathCycles: [{ pathId: "entry", cycles: { kind: "unknown" } }],
    resources: ["zeroPage", "residentRam", "hardwareStack", "scratch"].map((id) => ({
      kind: "standard",
      id: id === "zeroPage" || id === "residentRam" || id === "hardwareStack" ? id : "scratch",
      value: 0,
    })),
  };
  return {
    id: "balanced.program",
    scope: "src/game.blend::main",
    mode: "balanced",
    sourceSites: [],
    closurePoint: "postLayout",
    baselineCandidateId: "direct",
    selectedCandidateId: "direct",
    candidates: ["closed", "direct"].map((id) => ({
      id,
      feasibility: { kind: "feasible", vector },
    })),
    incomparableComponents: ["T:entry"],
    tieBreak: { kind: "stableId", candidateIds: ["closed", "direct"] },
  };
}

describe("final placement decision", () => {
  it("uses refreshed route evidence rather than the incumbent's address-dependent proof", () => {
    const original = incumbent();
    const vector: SizeCostVector = {
      programBytes: 40,
      resources: ["zeroPage", "residentRam", "hardwareStack", "scratch"].map((id) => ({
        kind: "standard",
        id: id === "zeroPage" || id === "residentRam" || id === "hardwareStack" ? id : "scratch",
        value: 0,
      })),
      pathCycles: [{ pathId: "entry", cycles: { kind: "exact", value: 100 } }],
    };
    const route = (delta: number): RouteProofRecord => ({
      inputModel: "per-input-value",
      paths: [
        {
          pathId: "entry",
          maxDelta: delta,
          leaves: [
            {
              kind: "exact",
              sourceSites: [{ path: "src/game.blend", startByte: 0, endByte: 1 }],
              delta,
            },
          ],
        },
      ],
    });
    const before: SizeEvidenceDecision = {
      ...original,
      selectedCandidateId: "closed",
      tieBreak: { kind: "none" },
      candidates: original.candidates.map((candidate) => ({
        ...candidate,
        feasibility: { kind: "feasible", vector },
      })),
      routeProof: route(-1),
    };
    const placed = tryC64FunctionOrder(orderFixture(), orderProfile())!;
    const refreshed = route(-2);
    const after = laterBuildDecision(before, ":function-order", vector, {
      functionOrder: placed.proof,
      routeProof: refreshed,
    });
    expect(after.routeProof).toBe(refreshed);
    expect(after.routeProof).not.toBe(before.routeProof);
    expect(decision(after)).toBe(true);
  });

  it("retains the original candidate and its vector, even when it was the baseline", () => {
    const before = incumbent();
    const vector = before.candidates[0]!.feasibility;
    if (vector.kind !== "feasible") throw new Error("Missing incumbent vector");
    const placed = tryC64FunctionOrder(orderFixture(), orderProfile());
    if (!placed) throw new Error("Missing strict placement improvement");
    const after = laterBuildDecision(before, ":function-order", vector.vector, {
      functionOrder: placed.proof,
    });
    expect(after.baselineCandidateId).toBe("direct");
    expect(after.selectedCandidateId).toBe("direct:function-order");
    expect(after.candidates.find(({ id }) => id === "direct")).toBe(before.candidates[1]);
    expect(after.candidates).toHaveLength(3);
    expect(after.tieBreak).toEqual({ kind: "none" });
    expect(after.functionOrder).toBe(placed.proof);
    expect(decision(after)).toBe(true);
    expect(before.selectedCandidateId).toBe("direct");
    expect(before.candidates).toHaveLength(2);
  });
});

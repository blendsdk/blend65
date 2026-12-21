import { describe, expect, it } from "vitest";
import { costsEvidenceValue } from "./costs-evidence-validator.js";

/** One minimal reconciled decision with a relative-admission explanation. */
function proof() {
  return {
    inputModel: "per-input-value",
    paths: [
      {
        pathId: "entry",
        maxDelta: -2,
        leaves: [
          {
            kind: "exact",
            delta: -2,
            sourceSites: [{ path: "src/game.blend", startByte: 0, endByte: 10 }],
          },
        ],
      },
    ],
  };
}

/** Ordinary complete evidence remains valid without the optional record. */
function document(routeProof: unknown = proof()) {
  const vector = (cycles: number) => ({
    programBytes: 0,
    pathCycles: [{ pathId: "entry", cycles: { kind: "exact", value: cycles } }],
    resources: ["zeroPage", "residentRam", "hardwareStack", "scratch"].map((id) => ({
      kind: "standard",
      id,
      value: 0,
    })),
  });
  const decision: Record<string, unknown> = {
    id: "balanced.program",
    scope: "src/game.blend::main",
    mode: "balanced",
    sourceSites: [{ path: "src/game.blend", startByte: 0, endByte: 10 }],
    closurePoint: "postLayout",
    baselineCandidateId: "none",
    selectedCandidateId: "candidate",
    candidates: [
      { id: "candidate", feasibility: { kind: "feasible", vector: vector(6) } },
      { id: "none", feasibility: { kind: "feasible", vector: vector(8) } },
    ],
    incomparableComponents: [],
    tieBreak: { kind: "none" },
    routeProof,
  };
  return {
    kind: "blend65.costs",
    schemaVersion: 1,
    mode: "balanced",
    totals: vector(6),
    entries: [
      {
        kind: "cycles",
        id: "cycles:entry",
        owner: { kind: "compiler", id: "pipeline" },
        pathId: "entry",
        cycles: { kind: "exact", value: 6 },
        traffic: [],
        sourceSites: [],
        dependencyIds: [],
      },
    ],
    decisions: [decision],
  };
}

describe("optional relative route evidence", () => {
  it("should accept a complete nonpositive selected-route proof", () => {
    expect(costsEvidenceValue(document())).toBe(true);
  });

  it("should keep ordinary decisions valid without a proof field", () => {
    const value = document();
    delete value.decisions[0]!.routeProof;
    expect(costsEvidenceValue(value)).toBe(true);
  });

  it.each([
    [
      "a positive route maximum",
      {
        ...proof().paths[0]!,
        maxDelta: 1,
        leaves: [{ ...proof().paths[0]!.leaves[0]!, delta: 1 }],
      },
    ],
    ["an unsafe maximum", { ...proof().paths[0]!, maxDelta: Number.MIN_SAFE_INTEGER - 1 }],
    ["a fractional maximum", { ...proof().paths[0]!, maxDelta: -0.5 }],
    ["a mismatched sum", { ...proof().paths[0]!, maxDelta: -3 }],
    ["missing leaves", { pathId: "entry", maxDelta: 0 }],
    ["no leaf contributions", { pathId: "entry", maxDelta: 0, leaves: [] }],
    ["an unknown path", { ...proof().paths[0]!, pathId: "other" }],
    ["an unknown path property", { ...proof().paths[0]!, extra: true }],
    [
      "an unknown leaf kind",
      {
        ...proof().paths[0]!,
        leaves: [
          {
            ...proof().paths[0]!.leaves[0]!,
            kind: "estimated",
          },
        ],
      },
    ],
    [
      "no source attribution",
      {
        ...proof().paths[0]!,
        leaves: [
          {
            ...proof().paths[0]!.leaves[0]!,
            sourceSites: [],
          },
        ],
      },
    ],
    [
      "an escaping source path",
      {
        ...proof().paths[0]!,
        leaves: [
          {
            ...proof().paths[0]!.leaves[0]!,
            sourceSites: [{ path: "../private", startByte: 0, endByte: 1 }],
          },
        ],
      },
    ],
  ])("should reject %s", (_name, path) => {
    expect(costsEvidenceValue(document({ ...proof(), paths: [path] }))).toBe(false);
  });

  it.each([
    ["missing path coverage", { ...proof(), paths: [] }],
    ["duplicate named paths", { ...proof(), paths: [...proof().paths, ...proof().paths] }],
    ["an unknown record property", { ...proof(), extra: true }],
    ["a missing input model", { paths: proof().paths }],
    ["a different input model", { ...proof(), inputModel: "same-time" }],
  ])("should reject %s", (_name, record) => {
    expect(costsEvidenceValue(document(record))).toBe(false);
  });

  it.each(["speed", "size"])("should reject relative admission in %s mode", (mode) => {
    const value = document();
    value.mode = mode;
    value.decisions[0]!.mode = mode;
    expect(costsEvidenceValue(value)).toBe(false);
  });

  it("should reject a proof attached to a retained baseline", () => {
    const value = document();
    value.decisions[0]!.selectedCandidateId = "none";
    expect(costsEvidenceValue(value)).toBe(false);
  });

  it("should permit a positive local contribution only when the complete route is nonpositive", () => {
    const path = proof().paths[0]!;
    expect(
      costsEvidenceValue(
        document({
          ...proof(),
          paths: [
            {
              ...path,
              leaves: [
                { ...path.leaves[0]!, delta: 4 },
                { ...path.leaves[0]!, kind: "opaque", delta: -6 },
              ],
            },
          ],
        }),
      ),
    ).toBe(true);
  });
});

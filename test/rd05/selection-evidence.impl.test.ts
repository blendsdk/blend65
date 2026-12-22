import { describe, expect, it } from "vitest";
import { unoptimizedPublished } from "./selection-evidence.js";

/** One path bound: an exact count, an inclusive range, or unknown. */
type Cycles =
  | { kind: "exact"; value: number }
  | { kind: "range"; minimum: number; maximum: number }
  | { kind: "unknown" };

const UNKNOWN: Cycles = { kind: "unknown" };
const range = (minimum: number, maximum: number): Cycles => ({ kind: "range", minimum, maximum });

/** A public vector shaped like the published evidence. */
function vector(bytes: number, zeroPage: number, startup: Cycles, loop: Cycles = UNKNOWN) {
  return {
    programBytes: bytes,
    resources: [
      { kind: "standard", id: "zeroPage", value: zeroPage },
      { kind: "standard", id: "residentRam", value: 7_229 },
      { kind: "standard", id: "hardwareStack", value: 1 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
    pathCycles: [
      { pathId: "steady-state.entry:main", cycles: startup },
      { pathId: "steady-state.iteration:main", cycles: loop },
    ],
  };
}

/** Boing Ball's published speed decision: the unoptimized build starts faster on equal bytes. */
function evidence(mode: "speed" | "size" = "speed") {
  const none = vector(7_167, 0, range(781, 795));
  const canonical = vector(7_167, 9, range(785, 796));
  return {
    totals: structuredClone(none),
    decisions: [
      {
        id: `${mode}.whole-program`,
        mode,
        selectedCandidateId: "p:none",
        candidates: [
          { id: "p:canonical", feasibility: { kind: "feasible", vector: canonical } },
          { id: "p:none", feasibility: { kind: "feasible", vector: none } },
        ],
      },
    ],
  };
}

type Evidence = ReturnType<typeof evidence>;
const decision = (costs: Evidence) => costs.decisions[0]!;
const candidate = (costs: Evidence, id: string) =>
  decision(costs).candidates.find((row) => row.id === id)!.feasibility.vector;

/** The evidence with one more decision row, which may be malformed on purpose. */
function withCandidate(costs: Evidence, row: Record<string, unknown>): Record<string, unknown> {
  const [first, ...rest] = costs.decisions;
  return { ...costs, decisions: [{ ...first!, candidates: [...first!.candidates, row] }, ...rest] };
}

describe("published-selection evidence for the unoptimized build", () => {
  it("should accept the unoptimized build where speed's own rule ranks it ahead", () => {
    expect(unoptimizedPublished(evidence(), "speed")).toBe(true);
    expect(unoptimizedPublished(evidence("size"), "size")).toBe(true);
  });

  it("should report an optimized selection as not unoptimized", () => {
    const costs = evidence();
    decision(costs).selectedCandidateId = "p:canonical";
    costs.totals = structuredClone(candidate(costs, "p:canonical"));
    expect(unoptimizedPublished(costs, "speed")).toBe(false);
  });

  it("should fail when an optimized candidate ranks ahead of the published unoptimized build", () => {
    const costs = evidence();
    candidate(costs, "p:canonical").pathCycles[0]!.cycles = range(700, 790);
    expect(() => unoptimizedPublished(costs, "speed")).toThrow();
  });

  it("should reject a selected identity whose vector is not the published one", () => {
    const costs = evidence();
    costs.totals = structuredClone(candidate(costs, "p:canonical"));
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/totals/u);
  });

  it("should reject totals that do not match the selected candidate", () => {
    const costs = evidence();
    costs.totals.programBytes += 1;
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/totals/u);
  });

  it("should reject a missing byte count instead of reading it as unknown", () => {
    const costs = evidence();
    delete (candidate(costs, "p:canonical") as { programBytes?: number }).programBytes;
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/program bytes/u);
  });

  it("should reject a candidate that drops a path", () => {
    const costs = evidence();
    candidate(costs, "p:canonical").pathCycles.pop();
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/different paths/u);
  });

  it("should reject a candidate that orders its profile resources differently", () => {
    const costs = evidence();
    const banks = [
      { kind: "profile", id: "bankA", value: 0 },
      { kind: "profile", id: "bankB", value: 0 },
    ];
    for (const row of [candidate(costs, "p:none"), costs.totals]) row.resources.push(...banks);
    candidate(costs, "p:canonical").resources.push(banks[1]!, banks[0]!);
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/different resources/u);
  });

  it("should reject a repeated candidate identity and a second decision", () => {
    const repeated = evidence();
    decision(repeated).candidates.push(structuredClone(decision(repeated).candidates[0]!));
    expect(() => unoptimizedPublished(repeated, "speed")).toThrow(/repeat/u);
    const twice = evidence();
    twice.decisions.push(structuredClone(decision(twice)));
    expect(() => unoptimizedPublished(twice, "speed")).toThrow(/one speed/u);
  });

  it("should reject a reversed range and an unrecognised bound", () => {
    const reversed = evidence();
    candidate(reversed, "p:canonical").pathCycles[0]!.cycles = range(800, 790);
    expect(() => unoptimizedPublished(reversed, "speed")).toThrow(/reversed/u);
    const odd = evidence();
    (candidate(odd, "p:canonical").pathCycles[0] as { cycles: unknown }).cycles = {
      kind: "symbolic",
    };
    expect(() => unoptimizedPublished(odd, "speed")).toThrow(/unrecognised/u);
  });

  it("should reject an empty resource list and a missing standard resource", () => {
    const empty = evidence();
    candidate(empty, "p:canonical").resources = [];
    expect(() => unoptimizedPublished(empty, "speed")).toThrow(/standard resource/u);
    const missing = evidence();
    candidate(missing, "p:canonical").resources.splice(2, 1);
    expect(() => unoptimizedPublished(missing, "speed")).toThrow(/standard/u);
  });

  it("should reject a standard resource published with another kind", () => {
    const costs = evidence();
    candidate(costs, "p:canonical").resources[1]!.kind = "profile";
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/standard residentRam/u);
  });

  it("should reject resources reordered the same way in every candidate", () => {
    const costs = evidence();
    const swap = (row: ReturnType<typeof vector>) => {
      const [zeroPage, residentRam, hardwareStack, scratch] = row.resources;
      row.resources = [scratch!, residentRam!, hardwareStack!, zeroPage!];
    };
    swap(candidate(costs, "p:canonical"));
    swap(candidate(costs, "p:none"));
    swap(costs.totals);
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/standard zeroPage/u);
  });

  it("should accept profile-owned resources after the standard ones", () => {
    const costs = evidence();
    for (const row of [candidate(costs, "p:canonical"), candidate(costs, "p:none"), costs.totals])
      row.resources.push({ kind: "profile", id: "cartridgeBank", value: 0 });
    expect(unoptimizedPublished(costs, "speed")).toBe(true);
  });

  it("should reject a resource after the standard ones that is not profile-owned", () => {
    const costs = evidence();
    for (const row of [candidate(costs, "p:canonical"), candidate(costs, "p:none"), costs.totals])
      row.resources.push({ kind: "standard", id: "zeroPage", value: 0 });
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/profile-owned/u);
  });

  it("should reject an unrecognised feasibility kind, even on a better competitor", () => {
    const costs = withCandidate(evidence(), {
      id: "p:faster",
      feasibility: { kind: "pending", vector: vector(7_100, 0, range(700, 710)) },
    });
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/feasibility kind/u);
  });

  it("should reject a rejected candidate without its rejection evidence", () => {
    const costs = withCandidate(evidence(), {
      id: "p:refused",
      feasibility: { kind: "rejected", reasons: [] },
    });
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/without a reason/u);
    const withReason = withCandidate(evidence(), {
      id: "p:refused",
      feasibility: {
        kind: "rejected",
        reasons: [{ kind: "layout", detail: "Does not fit", sourceSites: [] }],
      },
    });
    expect(unoptimizedPublished(withReason, "speed")).toBe(true);
  });

  it("should rank a competitor row that carries another address space", () => {
    // A reader that filtered VIC-projection rows would drop this better build.
    const costs = withCandidate(evidence(), {
      id: "p:faster",
      addressSpaceId: "cpu16-vic",
      feasibility: { kind: "feasible", vector: vector(7_100, 0, range(700, 710)) },
    });
    expect(() => unoptimizedPublished(costs, "speed")).toThrow(/not ahead of p:faster/u);
  });

  it("should not take an asymmetric unknown as a tie", () => {
    const costs = evidence();
    candidate(costs, "p:canonical").pathCycles[0]!.cycles = UNKNOWN;
    expect(() => unoptimizedPublished(costs, "speed")).toThrow();
  });

  it("should not compare on the shared path when another path is unknown on one side only", () => {
    // The unoptimized build starts faster, but its loop is known while the
    // optimized loop is not, so the speed rule cannot rank the pair.
    const costs = evidence();
    candidate(costs, "p:none").pathCycles[1]!.cycles = { kind: "exact", value: 100 };
    costs.totals.pathCycles[1]!.cycles = { kind: "exact", value: 100 };
    expect(() => unoptimizedPublished(costs, "speed")).toThrow();
  });

  it("should not take equal maxima with different ranges as an exact tie", () => {
    const costs = evidence();
    candidate(costs, "p:canonical").resources[0]!.value = 0;
    candidate(costs, "p:canonical").pathCycles[0]!.cycles = range(770, 795);
    // A later stable identity, so only the identity check can refuse the tie.
    decision(costs).candidates[0]!.id = "q:canonical";
    expect(() => unoptimizedPublished(costs, "speed")).toThrow();
  });

  it("should give an identical vector to the smaller stable identity only", () => {
    const costs = evidence();
    const none = candidate(costs, "p:none");
    decision(costs).candidates[0]!.feasibility.vector = structuredClone(none);
    expect(() => unoptimizedPublished(costs, "speed")).toThrow();
    decision(costs).candidates[0]!.id = "q:canonical";
    expect(unoptimizedPublished(costs, "speed")).toBe(true);
  });
});

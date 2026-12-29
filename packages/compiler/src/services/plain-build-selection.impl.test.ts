import { describe, expect, it } from "vitest";
import { decision as isValidDecision } from "../artifacts/costs-decision-validator.js";
import { candidateRecord, type SizeCostVector, type SizeEvidenceCandidate } from "./evidence.js";
import { REWRITE_REFUSAL, selectWholeProgram } from "./whole-program-selection.js";

describe("choosing plain lowering of the simpler program", () => {
  /** Exact clocks, or none at all, beside the bytes and the memory. */
  const cost = (
    programBytes: number,
    ram: number,
    cycles?: number,
    zeroPage = 2,
    usedBytes?: number,
  ): SizeCostVector => ({
    programBytes,
    ...(usedBytes === undefined ? {} : { usedBytes }),
    resources: [
      { kind: "standard", id: "zeroPage", value: zeroPage },
      { kind: "standard", id: "residentRam", value: ram },
      { kind: "standard", id: "hardwareStack", value: 2 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
    pathCycles: [
      {
        pathId: "main",
        cycles: cycles === undefined ? { kind: "unknown" } : { kind: "exact", value: cycles },
      },
    ],
  });

  /** Decide with the simpler program as an entrant that has to earn its place. */
  function choose(
    mode: "size" | "speed" | "balanced",
    others: readonly (readonly [string, SizeCostVector])[],
    simplified: SizeCostVector,
    [name, optional]: readonly [string, boolean] = ["p:simplified", true],
  ) {
    const rows = [...others, [name, simplified] as const];
    const evidence: SizeEvidenceCandidate[] = rows.map(([id, vector]) => ({
      id,
      feasibility: { kind: "feasible", vector },
    }));
    const result = selectWholeProgram({
      mode,
      feasible: new Map(
        rows.map(([id, vector]) => [
          id,
          { cost: vector, ...(/^p:(?:none|simplified)/u.test(id) ? { plain: true as const } : {}) },
        ]),
      ),
      optionalEntrants: new Set(optional ? [name] : []),
      evidence,
      directId: "p:none",
      directFeasible: true,
      referenceRejected: false,
      sizeBaselineId: others[0]![0],
      sizeWinnerId: others[0]![0],
      proveRoutes: () => undefined,
      startupRefusal: { kind: "semantics", detail: "not used", sourceSites: [] },
      scope: "main",
      sourceSites: [],
    });
    if (result.kind !== "decided") throw new Error("Expected a decision");
    const record = {
      ...result.decision,
      candidates: result.decision.candidates.map((row) => candidateRecord(row)),
    };
    expect(isValidDecision(JSON.parse(JSON.stringify(record)))).toBe(true);
    const { selectedCandidateId, candidates, tieBreak, incomparableComponents } = result.decision;
    const { feasibility } = candidates.find(({ id }) => id === name)!;
    return {
      selected: selectedCandidateId,
      simplified: feasibility,
      tieBreak,
      incomparableComponents,
    };
  }

  it("should not take less memory for more speed when no time is known", () => {
    const { selected, simplified } = choose(
      "speed",
      [
        ["p:closed", cost(100, 100)],
        ["p:none", cost(120, 120)],
      ],
      cost(80, 80),
    );
    expect(selected).toBe("p:closed");
    expect(simplified).toMatchObject({ kind: "rejected", reasons: [{ detail: REWRITE_REFUSAL }] });
  });

  it("should prefer it to the unoptimized build when speed has nothing else", () => {
    expect(choose("speed", [["p:none", cost(120, 120)]], cost(80, 80)).selected).toBe(
      "p:simplified",
    );
  });

  it("should take it in speed when it is known to be faster", () => {
    const closed = ["p:closed", cost(100, 100, 50)] as const;
    expect(choose("speed", [closed], cost(120, 120, 40)).selected).toBe("p:simplified");
    expect(choose("speed", [closed], cost(80, 80, 60)).selected).toBe("p:closed");
  });

  describe.each([
    ["p:simplified:predicate-return", true],
    ["p:simplified:later-image", true],
    ["p:none:later-image", true],
    // This one takes part from the start, without having to earn its place.
    ["p:none:predicate-return", false],
  ] as const)("with %s, an image of a plain build", (image, optional) => {
    const outcome = (others: Parameters<typeof choose>[1], vector: SizeCostVector) =>
      choose("speed", others, vector, [image, optional]);
    const speed = (...input: Parameters<typeof outcome>) => outcome(...input).selected;

    it("should not take less memory for more speed when no time is known", () => {
      const others = [
        ["p:closed", cost(100, 100)],
        ["p:none", cost(120, 120)],
      ] as const;
      const { selected, simplified } = outcome(others, cost(80, 80));
      expect(selected).toBe("p:closed");
      if (optional)
        expect(simplified).toMatchObject({
          kind: "rejected",
          reasons: [{ detail: REWRITE_REFUSAL }],
        });
    });

    it("should take the image when it is known to be faster", () => {
      const closed = ["p:closed", cost(100, 100, 50)] as const;
      expect(speed([closed], cost(120, 120, 40))).toBe(image);
      expect(speed([closed], cost(80, 80, 60))).toBe("p:closed");
    });

    it("should prefer the image to a larger plain build when there is nothing else", () => {
      expect(speed([["p:none", cost(120, 120)]], cost(80, 80))).toBe(image);
    });
  });

  it("should never cost balanced the build it would have chosen without it", () => {
    const others = [
      ["p:closed", cost(90, 90, 90)],
      ["p:none", cost(100, 100, 100)],
    ] as const;
    // Both improve on the unoptimized build and neither improves on the other.
    expect(choose("balanced", others, cost(95, 95, 80)).selected).toBe("p:closed");
    expect(choose("balanced", others, cost(80, 80, 80)).selected).toBe("p:simplified");
    expect(choose("balanced", others.slice(1), cost(80, 80)).selected).toBe("p:none");
  });

  describe("with less padding in a file that is as long", () => {
    /** A file of 100 bytes with this many of them in use. */
    const used = (bytes: number, cycles?: number, zeroPage = 2) =>
      cost(100, 100, cycles, zeroPage, bytes);
    const between = (other: SizeCostVector, simplified: SizeCostVector) =>
      choose("size", [["p:none", other]], simplified);

    it.each([undefined, 40])("should take it when the times are both %s", (cycles) => {
      const outcome = between(used(60, cycles), used(50, cycles));
      expect(outcome.selected).toBe("p:simplified");
      expect(outcome.tieBreak).toEqual({ kind: "none" });
      expect(outcome.incomparableComponents).toEqual([]);
    });

    it("should take it whatever it needs of zero page, and whatever is known about time", () => {
      for (const [left, right] of [
        [undefined, undefined],
        [40, 90],
        [40, undefined],
        [undefined, 40],
      ]) {
        const [lean, short] = [used(60, left, 2), used(50, right, 9)];
        expect(between(lean, short).selected).toBe("p:simplified");
        expect(between(short, lean).selected).toBe("p:none");
        // The same between two builds that both take part from the start.
        const others = [
          ["p:a", lean],
          ["p:b", short],
        ] as const;
        expect(choose("size", others, cost(120, 100, left, 2, 40)).selected).toBe("p:b");
      }
    });

    it("should still take a shorter file that has less padding in it", () => {
      expect(between(used(60), cost(99, 100, undefined, 9, 70)).selected).toBe("p:simplified");
    });

    it("should go by zero page, and then by time, when both use as many bytes", () => {
      expect(between(used(60, 40, 2), used(60, 90, 1)).selected).toBe("p:simplified");
      expect(between(used(60, 90), used(60, 40)).selected).toBe("p:simplified");
      expect(between(used(60, 40), used(60, 90)).selected).toBe("p:none");
    });

    it("should let the identity decide only between builds that are equal in all of it", () => {
      const others = [
        ["p:a", used(60, 40)],
        ["p:b", used(50, 40)],
        ["p:c", used(50, 40)],
      ] as const;
      const outcome = choose("size", others, cost(120, 100, 40, 2, 40));
      expect(outcome.selected).toBe("p:b");
      expect(outcome.tieBreak).toEqual({ kind: "stableId", candidateIds: ["p:b", "p:c"] });
    });

    it("should keep the cost of a build it leaves out, so the choice can be made again", () => {
      expect(between(used(50), used(60)).simplified).toEqual({
        kind: "rejected",
        reasons: [{ kind: "unknownCost", detail: REWRITE_REFUSAL, sourceSites: [] }],
        vector: used(60),
      });
    });
  });
});

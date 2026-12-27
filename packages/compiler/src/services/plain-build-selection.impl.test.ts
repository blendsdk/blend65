import { describe, expect, it } from "vitest";
import { decision as isValidDecision } from "../artifacts/costs-decision-validator.js";
import type { SizeCostVector, SizeEvidenceCandidate } from "./evidence.js";
import { REWRITE_REFUSAL, selectWholeProgram } from "./whole-program-selection.js";

describe("choosing plain lowering of the simpler program", () => {
  /** Exact clocks, or none at all, beside the bytes and the memory. */
  const cost = (
    programBytes: number,
    ram: number,
    cycles?: number,
    zeroPage = 2,
  ): SizeCostVector => ({
    programBytes,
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
    codeBytes: ReadonlyMap<SizeCostVector, number> = new Map(),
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
      codeBytes: ({ cost: vector }) => codeBytes.get(vector) ?? 0,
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
    expect(isValidDecision(JSON.parse(JSON.stringify(result.decision)))).toBe(true);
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
      choose("speed", others, vector, undefined, [image, optional]);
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

  describe("with less code in a file that is as long", () => {
    /** One other build and the simpler one, each with its costs and its emitted code. */
    const between = (
      mode: "size" | "speed" | "balanced",
      other: readonly [SizeCostVector, number],
      simplified: readonly [SizeCostVector, number],
    ) => choose(mode, [["p:none", other[0]]], simplified[0], new Map([other, simplified]));

    it("should take it when no time is known, and claim no tie", () => {
      const { selected, tieBreak, incomparableComponents } = between(
        "size",
        [cost(100, 100), 60],
        [cost(100, 100), 50],
      );
      expect(selected).toBe("p:simplified");
      expect(tieBreak).toEqual({ kind: "none" });
      expect(incomparableComponents).toEqual(["T:main"]);
    });

    it("should take it when the known times are equal, and claim no tie", () => {
      const outcome = between("size", [cost(100, 100, 40), 60], [cost(100, 100, 40), 50]);
      expect(outcome.selected).toBe("p:simplified");
      expect(outcome.tieBreak).toEqual({ kind: "none" });
      expect(outcome.incomparableComponents).toEqual([]);
    });

    it("should still take a build known to be faster that has more code", () => {
      const fast = [cost(100, 100, 40), 70] as const;
      const slow = [cost(100, 100, 50), 60] as const;
      expect(between("size", slow, fast).selected).toBe("p:simplified");
      expect(between("size", fast, slow).selected).toBe("p:none");
    });

    it("should not take less code for more zero page, whatever is known about time", () => {
      for (const cycles of [undefined, 40]) {
        const [lean, short] = [cost(100, 100, cycles, 2), cost(100, 100, cycles, 3)];
        expect(between("size", [lean, 60], [short, 50]).selected).toBe("p:none");
        // The same between two builds that both take part from the start.
        const others = [
          ["p:a", lean],
          ["p:b", short],
        ] as const;
        const code = new Map([
          [lean, 60],
          [short, 50],
        ]);
        expect(choose("size", others, cost(120, 100, cycles), code).selected).toBe("p:a");
      }
    });

    it("should still take less zero page or a shorter file that has more code", () => {
      const other = [cost(100, 100), 60] as const;
      expect(between("size", other, [cost(100, 100, undefined, 1), 70]).selected).toBe(
        "p:simplified",
      );
      expect(between("size", other, [cost(99, 100), 70]).selected).toBe("p:simplified");
    });

    it("should not decide by code when only one of the times is known", () => {
      expect(between("size", [cost(100, 100, 40), 60], [cost(100, 100), 50]).selected).toBe(
        "p:none",
      );
      expect(between("size", [cost(100, 100), 60], [cost(100, 100, 40), 50]).selected).toBe(
        "p:none",
      );
    });

    it("should leave speed and balanced as they are", () => {
      const [other, simplified] = [
        [cost(100, 100), 60],
        [cost(100, 100), 50],
      ] as const;
      expect(between("speed", other, simplified).selected).toBe("p:none");
      expect(between("balanced", other, simplified).selected).toBe("p:none");
    });

    it("should let the identity decide only between builds with equally little code", () => {
      const tied = [cost(100, 100, 40), cost(100, 100, 40), cost(100, 100, 40)] as const;
      const others = [
        ["p:a", tied[0]],
        ["p:b", tied[1]],
        ["p:c", tied[2]],
      ] as const;
      const code = new Map([
        [tied[0], 60],
        [tied[1], 50],
        [tied[2], 50],
      ]);
      const outcome = choose("size", others, cost(120, 100, 40), code);
      expect(outcome.selected).toBe("p:b");
      expect(outcome.tieBreak).toEqual({ kind: "stableId", candidateIds: ["p:b", "p:c"] });
    });
  });
});

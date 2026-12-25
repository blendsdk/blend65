import { describe, expect, it } from "vitest";
import type { SizeCostVector, SizeEvidenceCandidate } from "./evidence.js";
import {
  OPEN_DECISION_REFUSAL,
  cyclesMeasured,
  firstAttempts,
  needsOwnAttempt,
  refuseOpenRetries,
} from "./size-retry-admission.js";

const DIRECT = "source:profile:none";
const FIRST = "source:profile:closed:original:full";
const OTHER = "source:profile:closed:split:full";
const SEPARATE = `${FIRST}:separate-reference`;
const ORDERED = `${FIRST}:ordered-reference`;

/** Cost of one build; its cycles are unknown when none are given. */
function cost(programBytes: number, cycles?: number, residentRam = 100): SizeCostVector {
  const values = { zeroPage: 2, residentRam, hardwareStack: 4, scratch: 0 };
  return {
    programBytes,
    pathCycles: [
      {
        pathId: "main",
        cycles: cycles === undefined ? { kind: "unknown" } : { kind: "exact", value: cycles },
      },
    ],
    resources: (["zeroPage", "residentRam", "hardwareStack", "scratch"] as const).map((id) => ({
      kind: "standard",
      id,
      value: values[id],
    })),
  };
}

/** Cost of a build of 900 bytes with a main path and an interrupt path. */
const paths = (main?: number, irq?: number): SizeCostVector => ({
  ...cost(900),
  pathCycles: [...cost(900, main).pathCycles, { ...cost(900, irq).pathCycles[0]!, pathId: "irq" }],
});

/** Apply the rule to these builds and return what is left, with the decision rows. */
function decide(mode: "size" | "balanced" | "speed", builds: Record<string, SizeCostVector>) {
  const feasible = new Map(Object.entries(builds).map(([id, vector]) => [id, { cost: vector }]));
  const evidence = Object.entries(builds).map(
    ([id, vector]): SizeEvidenceCandidate => ({ id, feasibility: { kind: "feasible", vector } }),
  );
  refuseOpenRetries(mode, DIRECT, feasible, evidence);
  return { left: [...feasible.keys()], evidence };
}

describe("a recipe that may need no second attempt with the wider lives", () => {
  const needs = (mode: "size" | "balanced" | "speed", id: string, vector: SizeCostVector) =>
    needsOwnAttempt(mode, { id }, vector);

  it("should be built that way when speed cannot judge the retried build", () => {
    expect(needs("speed", SEPARATE, cost(900))).toBe(true);
    expect(needs("speed", SEPARATE, paths(1000))).toBe(true);
  });

  it("should not cost a build where nothing can step back", () => {
    expect(needs("speed", SEPARATE, cost(900, 1000))).toBe(false);
    expect(needs("speed", FIRST, cost(900))).toBe(false);
    expect(needs("speed", ORDERED, cost(900))).toBe(false);
    expect(needs("size", SEPARATE, cost(900))).toBe(false);
    expect(needs("balanced", SEPARATE, cost(900))).toBe(false);
  });
});

describe("builds that need no second attempt", () => {
  const builds = new Map(
    [DIRECT, SEPARATE, ORDERED, FIRST, `${SEPARATE}:function-order`].map((id) => [
      id,
      { cost: cost(900, 1000) },
    ]),
  );

  it("should leave out the unoptimized build and every build that kept values apart", () => {
    expect(firstAttempts(builds, DIRECT).map(([id]) => id)).toEqual([ORDERED, FIRST]);
  });

  it("should be none when only values kept apart made the recipes close", () => {
    const only = new Map([...builds].filter(([id]) => id === DIRECT || id.startsWith(SEPARATE)));
    expect(firstAttempts(only, DIRECT)).toEqual([]);
  });
});

describe("cycles of a build compared with those of another", () => {
  it.each([
    ["speed", 1000, undefined, false],
    ["speed", undefined, undefined, true],
    ["speed", undefined, 1000, true],
    ["speed", 1000, 1200, true],
    ["size", 1000, undefined, true],
    ["balanced", 1000, undefined, true],
  ] as const)("should in %s for %s against %s be measured: %s", (mode, base, own, expected) => {
    expect(cyclesMeasured(mode, cost(900, base), cost(800, own))).toBe(expected);
  });

  it("should be judged for each path on its own", () => {
    expect(cyclesMeasured("speed", paths(1000), paths(1000))).toBe(true);
    expect(cyclesMeasured("speed", paths(1000), paths(undefined, 50))).toBe(false);
    expect(cyclesMeasured("speed", paths(undefined, 50), paths(1000))).toBe(false);
  });
});

describe("a build that kept values apart beside one that needed no second attempt", () => {
  it("should not compete in speed with unknown cycles against known ones, however small", () => {
    const { left, evidence } = decide("speed", { [FIRST]: cost(900, 1000), [SEPARATE]: cost(500) });
    expect(left).toEqual([FIRST]);
    expect(evidence).toEqual([
      { id: FIRST, feasibility: { kind: "feasible", vector: cost(900, 1000) } },
      {
        id: SEPARATE,
        feasibility: {
          kind: "rejected",
          reasons: [{ kind: "unknownCost", detail: OPEN_DECISION_REFUSAL, sourceSites: [] }],
        },
      },
    ]);
  });

  it.each([
    [899, true],
    [900, true],
    [901, false],
  ])(
    "should with unknown cycles on both sides and %i against 900 bytes compete: %s",
    (own, may) => {
      // It needs less memory, so without the rule about bytes speed would take it in every case.
      const { left } = decide("speed", {
        [FIRST]: cost(900),
        [SEPARATE]: cost(own, undefined, 90),
      });
      expect(left).toEqual(may ? [FIRST, SEPARATE] : [FIRST]);
    },
  );

  it("should not hide an unknown interrupt behind a main path that is unknown on both sides", () => {
    const retried = { ...paths(), programBytes: 800 };
    expect(decide("speed", { [FIRST]: paths(undefined, 50), [SEPARATE]: retried }).left).toEqual([
      FIRST,
    ]);
    expect(decide("speed", { [FIRST]: paths(), [SEPARATE]: retried }).left).toEqual([
      FIRST,
      SEPARATE,
    ]);
  });

  it("should be compared with every such build, not only with the first", () => {
    const { left } = decide("speed", {
      [FIRST]: cost(900),
      [OTHER]: cost(800, 1000),
      [SEPARATE]: cost(700),
    });
    expect(left).toEqual([FIRST, OTHER]);
  });

  it("should compete in speed when its cycles are known, also when it is larger", () => {
    const builds = { [FIRST]: cost(900, 1000), [SEPARATE]: cost(950, 980) };
    expect(decide("speed", builds).left).toEqual([FIRST, SEPARATE]);
  });

  it("should compete in size whatever is known about cycles", () => {
    const builds = { [FIRST]: cost(900, 1000), [SEPARATE]: cost(890) };
    expect(decide("size", builds).left).toEqual([FIRST, SEPARATE]);
  });

  it("should not leave a balanced decision open", () => {
    const builds = { [FIRST]: cost(900), [SEPARATE]: cost(890) };
    expect(decide("balanced", builds).left).toEqual([FIRST]);
  });

  it("should not be measured against the unoptimized build, which the mode itself does", () => {
    const builds = { [DIRECT]: cost(900, 1000), [SEPARATE]: cost(890) };
    expect(decide("speed", builds).left).toEqual([DIRECT, SEPARATE]);
  });
});

describe("a build made again only to keep the order", () => {
  it.each(["size", "balanced", "speed"] as const)("should not be touched in %s", (mode) => {
    const { left } = decide(mode, { [FIRST]: cost(900, 1000), [ORDERED]: cost(950) });
    expect(left).toEqual([FIRST, ORDERED]);
  });
});

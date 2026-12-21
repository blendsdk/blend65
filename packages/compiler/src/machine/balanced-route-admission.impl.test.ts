import { describe, expect, it } from "vitest";
import { compareOptimizationCosts, selectOptimizationCandidate } from "./optimization-cost.js";
import type { OptimizationCandidate, OptimizationCycleMeasurement } from "./optimization-cost.js";

type Measurement = OptimizationCycleMeasurement;
const exact = (value: number): Measurement => ({ kind: "exact", value });
const range = (minimum: number, maximum: number): Measurement => ({
  kind: "range",
  minimum,
  maximum,
});
const symbolic = (expression: string, maximum = 10): Measurement => ({
  kind: "symbolic",
  expression,
  variables: [{ name: "n", minimum: 0, maximum }],
});

/** Give each fixture a complete resource vector and the same named semantic path. */
function candidate(id: string, cycles: Measurement, programBytes = 20): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes,
      pathCycles: [{ pathId: "main", cycles }],
      resources: [
        { kind: "standard", id: "zeroPage", value: 1 },
        { kind: "standard", id: "residentRam", value: 1 },
        { kind: "standard", id: "hardwareStack", value: 1 },
        { kind: "standard", id: "scratch", value: 1 },
      ],
    },
  };
}

describe("route-safe baseline admission", () => {
  it.each([
    { name: "equal non-exact intervals", before: range(10, 20), after: range(10, 20) },
    { name: "endpoint dominance", before: range(10, 20), after: range(9, 15) },
    { name: "crossing intervals", before: range(10, 20), after: range(5, 25) },
    { name: "unknown baseline", before: { kind: "unknown" }, after: exact(9) },
    { name: "unknown candidate", before: exact(10), after: { kind: "unknown" } },
    { name: "changed symbolic formula", before: symbolic("n"), after: symbolic("10 - n") },
    { name: "changed symbolic domain", before: symbolic("n"), after: symbolic("n", 11) },
    { name: "symbolic domains mistaken for bounds", before: symbolic("100 - n"), after: exact(5) },
  ] satisfies readonly { name: string; before: Measurement; after: Measurement }[])(
    "should refuse a byte win with $name",
    ({ before, after }) => {
      const base = candidate("none", before);
      const alternative = candidate("small", after, 10);
      expect(selectOptimizationCandidate("balanced", base, [alternative])).toEqual({
        kind: "none",
        incomparableComponents: ["T:main"],
      });
    },
  );

  it.each([
    { name: "equal exact clocks", before: exact(10), after: exact(10) },
    { name: "strictly separated ranges", before: range(10, 20), after: range(3, 9) },
    { name: "touching separated ranges", before: range(10, 20), after: range(3, 10) },
    { name: "a weakly no-worse path", before: exact(10), after: range(3, 10) },
    {
      name: "identical formula and domains",
      before: symbolic("100 - n"),
      after: symbolic("100 - n"),
    },
  ])("should admit a byte win with $name", ({ before, after }) => {
    expect(
      selectOptimizationCandidate("balanced", candidate("none", before), [
        candidate("small", after, 10),
      ]),
    ).toEqual({
      kind: "selected",
      candidateId: "small",
      tieBreak: "none",
      incomparableComponents: [],
    });
  });

  it("should accept a strictly better worst case when the exact candidate touches the baseline", () => {
    for (const [baselineId, alternativeId] of [
      ["a", "z"],
      ["z", "a"],
    ]) {
      expect(
        selectOptimizationCandidate("balanced", candidate(baselineId!, range(9, 10)), [
          candidate(alternativeId!, exact(9)),
        ]),
      ).toEqual({
        kind: "selected",
        candidateId: alternativeId,
        tieBreak: "none",
        incomparableComponents: [],
      });
    }
  });

  it("should not call a weak one-way bound a strict improvement or a stable-id tie", () => {
    expect(
      selectOptimizationCandidate("balanced", candidate("z", exact(10)), [
        candidate("a", range(3, 10)),
      ]),
    ).toEqual({ kind: "none", incomparableComponents: ["T:main"] });
  });

  it("should keep a weakly no-worse baseline without inventing a tradeoff", () => {
    expect(
      selectOptimizationCandidate("balanced", candidate("z", range(3, 10)), [
        candidate("a", exact(10)),
      ]),
    ).toEqual({
      kind: "selected",
      candidateId: "z",
      tieBreak: "none",
      incomparableComponents: [],
    });
  });

  it("should prove a separated baseline range better in the reverse direction", () => {
    expect(
      selectOptimizationCandidate("balanced", candidate("none", range(3, 9)), [
        candidate("slower", range(10, 20)),
      ]),
    ).toEqual({
      kind: "selected",
      candidateId: "none",
      tieBreak: "none",
      incomparableComponents: [],
    });
  });

  it("should report both sides of a reverse range tradeoff beside a missing proof", () => {
    const base = candidate("none", range(3, 9));
    const alternative = candidate("small", range(10, 20), 10);
    const opaque = { pathId: "opaque", cycles: { kind: "unknown" as const } };
    expect(
      selectOptimizationCandidate(
        "balanced",
        { ...base, cost: { ...base.cost, pathCycles: [...base.cost.pathCycles, opaque] } },
        [
          {
            ...alternative,
            cost: { ...alternative.cost, pathCycles: [...alternative.cost.pathCycles, opaque] },
          },
        ],
      ),
    ).toEqual({ kind: "none", incomparableComponents: ["B", "T:main", "T:opaque"] });
  });

  it.each(["baseline", "candidate"])(
    "should refuse duplicate main entries in the %s even with every other id covered",
    (duplicate) => {
      const base = candidate("none", exact(20));
      const alternative = candidate("small", exact(10), 10);
      /** Keep complete path coverage while varying only the duplicate occurrence. */
      const paths = (value: OptimizationCandidate, duplicated: boolean) => [
        ...value.cost.pathCycles,
        ...(duplicated ? [{ pathId: "main", cycles: exact(9) }] : []),
        { pathId: "irq", cycles: exact(20) },
      ];
      expect(
        selectOptimizationCandidate(
          "balanced",
          { ...base, cost: { ...base.cost, pathCycles: paths(base, duplicate === "baseline") } },
          [
            {
              ...alternative,
              cost: {
                ...alternative.cost,
                pathCycles: paths(alternative, duplicate === "candidate"),
              },
            },
          ],
        ),
      ).toEqual({ kind: "none", incomparableComponents: ["T:irq", "T:main"] });
    },
  );

  it("should check every named path even after finding a proved improvement", () => {
    const base = candidate("none", exact(20));
    const alternative = candidate("small", exact(10), 10);
    const baseline = {
      ...base,
      cost: {
        ...base.cost,
        pathCycles: [...base.cost.pathCycles, { pathId: "irq", cycles: range(10, 20) }],
      },
    };
    const improved = {
      ...alternative,
      cost: {
        ...alternative.cost,
        pathCycles: [...alternative.cost.pathCycles, { pathId: "irq", cycles: range(9, 15) }],
      },
    };
    expect(selectOptimizationCandidate("balanced", baseline, [improved])).toEqual({
      kind: "none",
      incomparableComponents: ["T:irq"],
    });
  });

  it("should keep an unsafe peer out of the admitted frontier", () => {
    const base = candidate("none", range(100, 200));
    const safe = candidate("safe", range(20, 40), 19);
    const unsafe = candidate("unsafe", range(90, 190), 1);
    for (const alternatives of [
      [safe, unsafe],
      [unsafe, safe],
    ])
      expect(selectOptimizationCandidate("balanced", base, alternatives)).toEqual({
        kind: "selected",
        candidateId: "safe",
        tieBreak: "none",
        incomparableComponents: [],
      });
  });

  it("should retain the existing stable-id ranking among admitted equal-range candidates", () => {
    const base = candidate("none", range(874, 876), 200);
    const first = candidate("a", range(246, 248), 119);
    const second = candidate("b", range(246, 248), 119);
    for (const alternatives of [
      [first, second],
      [second, first],
    ])
      expect(selectOptimizationCandidate("balanced", base, alternatives)).toEqual({
        kind: "selected",
        candidateId: "a",
        tieBreak: "stableId",
        incomparableComponents: [],
      });
  });

  it.each(["speed", "size"] as const)("should leave %s endpoint ranking unchanged", (mode) => {
    const base = candidate("none", range(10, 20));
    const alternative = candidate("small", range(9, 15), 10);
    expect(selectOptimizationCandidate(mode, base, [alternative])).toEqual({
      kind: "selected",
      candidateId: "small",
      tieBreak: "none",
      incomparableComponents: [],
    });
    expect(compareOptimizationCosts("balanced", alternative.cost, base.cost)).toEqual({
      kind: "less",
    });
  });
});

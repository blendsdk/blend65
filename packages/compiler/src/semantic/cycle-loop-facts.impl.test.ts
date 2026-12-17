import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveFixedLoopFacts } from "./fixed-loop-facts.js";

/** The same checked source is queried separately for costing and lowering. */
function facts(start: number, bound: number, step: number, type: "byte" | "word" = "word") {
  const input = effectFixture(
    `module Game; function main(): void {
    for(let i: ${type} = ${start}; i < ${bound}; i += ${step}) {
      poke($C100, byte(i)); if(peek($C200) == 1) { break; }
    }
  }`,
    "none",
    false,
  );
  return {
    costing: deriveFixedLoopFacts(input.checked.program, undefined, "cycle-accounting"),
    lowering: deriveFixedLoopFacts(input.checked.program),
    program: input.reference.shared.layout.program,
  };
}

describe("costing-only unsigned loop facts", () => {
  it("should not use a parent's minimum initializer to admit a possibly wrapping child", () => {
    const derive = (start: number, bound: number, childBound: number) => {
      const input = effectFixture(
        `module Game; function main():void {
        for(let outer:word=${start}; outer<${bound}; outer+=1) {
          for(let inner:word=outer+1; inner<${childBound}; inner+=2) {
            poke($C100,1); if(peek($C200)==1) { break; }
          }
        }
      }`,
        "none",
        false,
      );
      return deriveFixedLoopFacts(input.checked.program, undefined, "cycle-accounting");
    };
    // The minimum start 65531 lands on 65535, but start 65532 wraps to zero.
    expect(derive(65530, 65535, 65535)).toHaveLength(1);
    expect(derive(0, 3, 10)).toHaveLength(2);
  });

  it.each([
    [0, 255, 5, "byte", 51],
    [255, 255, 5, "byte", 0],
    [65530, 65535, 5, "word", 1],
  ] as const)(
    "should retain a width-safe terminal for %i..<%i step %i %s",
    (start, bound, step, type, trips) => {
      expect(facts(start, bound, step, type).costing[0]).toMatchObject({
        step,
        tripDomain: { maximum: trips },
      });
    },
  );

  it.each([
    [0, 0, 1, 0],
    [1, 1, 1, 0],
    [9, 8, 1, 0],
    [0, 1, 1, 1],
    [254, 257, 1, 3],
    [0, 10, 8, 2],
    [0, 8000, 320, 25],
    [0, 65535, 1, 65535],
  ])("should derive ceil trips for %i..<%i step %i", (start, bound, step, trips) => {
    const f = facts(start, bound, step);
    expect(f.costing).toHaveLength(1);
    expect(f.costing[0]).toMatchObject({ step, tripDomain: { maximum: trips } });
    expect(f.program.cycleLoops).toHaveLength(1);
  });

  it("should bound the last failed header load by the overshooting update", () => {
    const f = facts(0, 10, 8).costing[0]!;
    const load = f.header.operations.find((o) => o.kind === "load");
    if (load?.kind !== "load") throw new Error("Expected the real header load");
    expect(f.valueBounds.get(load.result)).toBe(17n);
    const inactive = facts(30, 10, 8).costing[0]!;
    const inactiveLoad = inactive.header.operations.find((o) => o.kind === "load");
    if (inactiveLoad?.kind !== "load") throw new Error("Expected the real inactive header load");
    expect(inactive.valueBounds.get(inactiveLoad.result)).toBe(30n);
  });

  it("should admit a finite byte counter but never widen lowering eligibility", () => {
    const f = facts(254, 255, 1, "byte");
    expect(f.costing[0]).toMatchObject({ step: 1, tripDomain: { maximum: 1 } });
    expect(f.lowering).toHaveLength(0);
    expect(facts(0, 10, 8, "byte").costing[0]).toMatchObject({
      step: 8,
      tripDomain: { maximum: 2 },
    });
    expect(facts(0, 10, 8).lowering).toHaveLength(0);
    expect(facts(0, 8, 2).lowering).toHaveLength(0);
    expect(facts(0, 9, 1).lowering).toHaveLength(0);
    expect(facts(0, 8, 1, "byte").lowering).toHaveLength(0);
    expect(facts(0, 8, 1).lowering).toHaveLength(1);
  });

  it.each([
    [65530, 65535, 8, "word"],
    [254, 255, 2, "byte"],
  ] as const)("should refuse potentially wrapping %i..<%i step %i %s", (start, bound, step, type) =>
    expect(facts(start, bound, step, type).costing).toHaveLength(0),
  );

  it("should reject a zero stride even when a runtime escape makes the source legal", () => {
    expect(facts(0, 10, 0).costing).toHaveLength(0);
  });
});

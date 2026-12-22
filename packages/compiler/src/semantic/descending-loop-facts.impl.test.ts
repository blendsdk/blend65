import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveFixedLoopFacts } from "./fixed-loop-facts.js";

/** Query real checked source without changing the optimization query's eligibility. */
function facts(loop: string) {
  const input = effectFixture(
    `module Game; function main(): void {
      ${loop} {
        poke($C100, byte(i));
        if(peek($C200) == 1) { break; }
      }
    }`,
    "none",
    false,
  );
  return {
    costing: deriveFixedLoopFacts(input.checked.program, undefined, "cycle-accounting"),
    lowering: deriveFixedLoopFacts(input.checked.program),
    raw: deriveFixedLoopFacts(input.checked.program, undefined, true),
  };
}

describe("descending costing-only induction facts", () => {
  it.each([
    [31, 0, 1, "byte", 31],
    [0, 0, 1, "byte", 0],
    [1, 2, 1, "byte", 0],
    [10, 3, 4, "byte", 2],
    [255, 0, 5, "byte", 51],
    [257, 254, 1, "word", 3],
    [8000, 0, 320, "word", 25],
    [65535, 0, 1, "word", 65535],
  ] as const)(
    "should derive nonwrapping %i > %i subtract %i %s",
    (start, bound, step, type, trips) => {
      const f = facts(`for(let i:${type}=${start}; i>${bound}; i-=${step})`);
      expect(f.costing).toHaveLength(1);
      expect(f.costing[0]).toMatchObject({
        step: -step,
        comparison: { operator: ">" },
        increment: { operator: "-" },
        tripDomain: { minimum: 0, maximum: trips },
        exactIterations: null,
        bodyDomain: trips === 0 ? null : { minimum: bound + 1, maximum: start },
      });
      expect(f.lowering).toHaveLength(0);
      expect(f.raw).toHaveLength(0);
    },
  );

  it("should bound header and body loads by the initial maximum, not the lower bound", () => {
    const fact = facts("for(let i:word=8000; i>0; i-=320)").costing[0]!;
    expect(fact).toBeDefined();
    for (const block of [fact.header, fact.body])
      for (const operation of block.operations)
        if (operation.kind === "load" && operation.place.root === fact.counter)
          expect(fact.valueBounds.get(operation.result)).toBe(8000n);
  });

  it.each([
    "for(let i:byte=10; i>0; i-=4)",
    "for(let i:word=65535; i>0; i-=2)",
    "for(let i:byte=10; i>0; i-=0)",
    "for(let i:word=10; i>0; i+=1)",
    "for(let i:word=0; i<10; i-=1)",
    "for(let i:word=10; i>0; i=1-i)",
    "for(let i:word=10; i>0; i-=word(peek($C201)))",
  ])("should refuse a wrapping, nonconstant or mismatched recurrence: %s", (loop) => {
    expect(facts(loop).costing).toHaveLength(0);
  });

  it("should retain the exact normal count without an abrupt source exit", () => {
    const input = effectFixture(
      "module Game; function main():void { for(let i:byte=31;i>0;i-=1) { poke($C100,i); } }",
      "none",
      false,
    );
    expect(
      deriveFixedLoopFacts(input.checked.program, undefined, "cycle-accounting")[0],
    ).toMatchObject({ exactIterations: 31, tripDomain: { minimum: 31, maximum: 31 } });
  });
});

import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { EntryPathAnalysis } from "./entry-path-analysis.js";
import { deriveCountedCycleControls, deriveCycleLoopBoundaries } from "./entry-path-cycles.js";
import { collectRouteSegments } from "./route-segments.js";
import { proveRouteAdmission } from "./route-admission.js";

/** Real source and final storage, with one observed mutable input for invalidation. */
function fixture(count: number) {
  const payload = { value: 7 };
  const source = `module Game;
struct Pair { left:byte; right:byte; }
function pair():Pair { return { left:7, right:9 }; }
function main():void { asm_sei(); let item:Pair=pair(); poke($C102,item.left);
${Array.from(
  { length: count },
  (_, i) => `for(let i${i}:byte=0;i${i}<2;i${i}+=1){poke($C100,i${i});}`,
).join("\n")}
}`;
  const placed = effectFixture(source, "none", false).reference.shared.layout.program;
  return { program: Object.assign({ ...placed }, { payload }), payload };
}

describe("counted analysis publication", () => {
  it("should refuse route collection and admission rather than publish an empty failed analysis", () => {
    const { program, payload } = fixture(2);
    expect(deriveCountedCycleControls(program)?.size).toBe(2);
    expect(collectRouteSegments(program)).toBeDefined();
    expect(proveRouteAdmission(program, program)).toBeDefined();
    payload.value = 8;
    expect(deriveCountedCycleControls(program)).toBeUndefined();
    expect(deriveCycleLoopBoundaries(program)).toBeUndefined();
    expect(collectRouteSegments(program)).toBeUndefined();
    expect(proveRouteAdmission(program, program)).toBeUndefined();
  });

  it("should retain earlier loops past the cap but discard them when a shared input changes", () => {
    const { program, payload } = fixture(38);
    expect(program.cycleLoops).toHaveLength(38);
    const analysis = new EntryPathAnalysis(program);
    const controls = analysis.controls();
    expect(controls).toBeDefined();
    expect(controls?.size).toBeGreaterThan(0);
    expect(controls?.size).toBeLessThan(38);
    expect([...(controls?.values() ?? [])].every((control) => control.trips === 2)).toBe(true);
    expect(analysis.measure()).toEqual({ kind: "unknown" });
    expect(analysis.controls()?.size).toBe(controls?.size);
    payload.value = 8;
    expect(analysis.controls()).toBeUndefined();
    expect(analysis.boundaries()).toBeUndefined();
    expect(analysis.routeRecord()).toBeUndefined();
  });
});

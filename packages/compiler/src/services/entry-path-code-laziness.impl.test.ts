import { afterEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { EntryPathAnalysis } from "./entry-path-analysis.js";
import * as context from "./entry-execution-context.js";

afterEach(() => vi.restoreAllMocks());

describe("lazy path-code proof", () => {
  it("should not recover the new analysis context when the path is already unknown", () => {
    const program = effectFixture(
      `module Game;
function main(): void { asm_sei(); while (peek($C100) != 0) { poke($C101, 1); } }`,
      "none",
      false,
    ).reference.shared.layout.program;
    expect(program.cycleLoops).toHaveLength(0);
    const recover = vi.spyOn(context, "closedLoopExecutionContext");
    const analysis = new EntryPathAnalysis(program);
    expect(recover).not.toHaveBeenCalled();
    expect(analysis.measure()).toEqual({ kind: "unknown" });
    expect(recover).not.toHaveBeenCalled();
  });

  it("should recover once for known regions and retain their prepaid final validation", () => {
    const program = effectFixture(
      "module Game; function main(): void { asm_sei(); while (true) {} }",
      "none",
      false,
    ).reference.shared.layout.program;
    const recover = vi.spyOn(context, "closedLoopExecutionContext");
    const analysis = new EntryPathAnalysis(program);
    expect(recover).not.toHaveBeenCalled();
    const first = analysis.measureSteady(program.cycleRegions!.anchor);
    expect(first[1]).toEqual({ kind: "exact", value: 3 });
    expect(recover).toHaveBeenCalledTimes(1);
    expect(analysis.measureSteady(program.cycleRegions!.anchor)).toEqual(first);
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it("should share one code proof between an independent region and the program paths", () => {
    const program = effectFixture(
      "module Game; function main(): void { asm_sei(); poke($C100, 1); while (true) {} }",
      "none",
      false,
    ).reference.shared.layout.program;
    const recover = vi.spyOn(context, "closedLoopExecutionContext");
    const analysis = new EntryPathAnalysis(program);
    const anchor = program.cycleRegions!.anchor;
    expect(analysis.region(program.startup.blocks[0]!.label, anchor)).toBeDefined();
    expect(analysis.measureSteady(anchor)[1]).toEqual({ kind: "exact", value: 3 });
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it("should keep the next timing query unknown when the late code check cannot be paid for", () => {
    const program = effectFixture(
      "module Game; function main(): void { asm_sei(); while (true) {} }",
      "none",
      false,
    ).reference.shared.layout.program;
    const analysis = new EntryPathAnalysis(program);
    // The path walk itself fits. Only one unit remains for the late, complete
    // code check; the real recovery must debit this same analysis allowance.
    const budget = analysis["controlBudget"];
    budget.remaining = 1;
    const anchor = program.cycleRegions!.anchor;
    expect(analysis.measureSteady(anchor)).toEqual([{ kind: "unknown" }, { kind: "unknown" }]);
    expect(budget.remaining).toBeLessThan(0);
    expect(analysis.measureSteady(anchor)).toEqual([{ kind: "unknown" }, { kind: "unknown" }]);
  });
});

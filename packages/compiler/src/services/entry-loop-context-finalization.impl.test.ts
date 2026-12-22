import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { identityBoundMachineProgramContent } from "../machine/lowering-provenance.js";
import {
  beginLoopContextAnalysis,
  validateLoopContextAnalysis,
  closedLoopExecutionContext,
  closedExecutionContext,
} from "./entry-execution-context.js";
import { EntryPathAnalysis } from "./entry-path-analysis.js";
import type { EntryCycleDifferences } from "./entry-cycle-differences.js";
import { captureContextReuse } from "./entry-context-reuse.js";

/** Charge one exact analysis allowance, including failed reservations. */
function ledger(remaining = 2_000_000) {
  const state = { remaining, used: 0 };
  const charge = (amount: number) => {
    state.used += Math.min(amount, Math.max(0, state.remaining) + 1);
    state.remaining -= amount;
    return state.remaining >= 0;
  };
  return { state, charge };
}

/** Give real loop analysis a controlled mutable dependency inside its observation. */
function fixture() {
  const payload = { value: 7 };
  const program = Object.assign(
    {
      ...effectFixture(
        `module Game;
struct Pair { left:byte; right:byte; }
function pair():Pair { return { left:7, right:9 }; }
function main():void {
  asm_sei();
  let item:Pair = pair();
  poke($C102,item.left);
  for(let i:byte=0;i<2;i+=1) { poke($C100,i); }
  for(let j:byte=0;j<2;j+=1) { poke($C101,j); }
}`,
        "none",
        false,
      ).reference.shared.layout.program,
    },
    { payload },
  );
  return { program, payload, source: program.cycleSource! };
}

describe("analysis-final context validation", () => {
  it("should leave later registrations constant-cost and check mutable dependencies at completion", () => {
    const f = fixture();
    const meter = ledger();
    beginLoopContextAnalysis(f.program, meter.state);
    const context = closedLoopExecutionContext(f.program, meter.charge, f.source, meter.state);
    expect(context).not.toBeNull();
    expect(closedLoopExecutionContext(f.program, meter.charge, f.source, meter.state)).toBe(
      context,
    );
    const before = meter.state.used;
    for (let index = 0; index < 20; index++)
      expect(closedLoopExecutionContext(f.program, meter.charge, f.source, meter.state)).toBe(
        context,
      );
    expect(meter.state.used - before).toBe(20);
    f.payload.value = 8;
    expect(validateLoopContextAnalysis(meter.state)).toBe(false);
    expect(closedLoopExecutionContext(f.program, meter.charge, f.source, meter.state)).toBeNull();
  });

  it("should discard all public results when the final input check fails during the walk", () => {
    const f = fixture();
    let changed = false;
    const zero = { maximum: 0, leaves: [] };
    const differences: EntryCycleDifferences = {
      instructions: () => zero,
      edge: () => zero,
      control: () => zero,
      returned: (block) => {
        if (f.program.startup.blocks.includes(block)) {
          f.payload.value = 8;
          changed = true;
        }
        return zero;
      },
    };
    const analysis = new EntryPathAnalysis(f.program, [], differences);
    expect(analysis.measure()).toEqual({ kind: "unknown" });
    expect(changed).toBe(true);
    expect(analysis.controls()).toBeUndefined();
    expect(analysis.boundaries()).toBeUndefined();
    expect(analysis.routeRecord()).toBeUndefined();
  });

  it("should retain the prepaid final check when later work exhausts the allowance", () => {
    const f = fixture();
    const meter = ledger();
    beginLoopContextAnalysis(f.program, meter.state);
    expect(
      closedLoopExecutionContext(f.program, meter.charge, f.source, meter.state),
    ).not.toBeNull();
    expect(
      closedLoopExecutionContext(f.program, meter.charge, f.source, meter.state),
    ).not.toBeNull();
    meter.state.remaining = 0;
    expect(validateLoopContextAnalysis(meter.state)).toBe(true);
  });

  it("should refuse capture without final-validation credit and retain no reusable context", () => {
    const f = fixture();
    // Standalone capture pays the same validation and snapshot costs, without prepayment.
    const captured = ledger();
    expect(
      closedLoopExecutionContext(f.program, captured.charge, f.source, captured.state),
    ).not.toBeNull();
    const snapshot = captureContextReuse(
      identityBoundMachineProgramContent(f.program),
      ledger().charge,
    );
    expect(snapshot).not.toBeNull();
    const finalPrice = 1 + snapshot!.work;
    const allowance = captured.state.used + finalPrice - 1;
    const meter = ledger(allowance);
    const charges: number[] = [];
    beginLoopContextAnalysis(f.program, meter.state);
    expect(
      closedLoopExecutionContext(
        f.program,
        (amount) => {
          charges.push(amount);
          return meter.charge(amount);
        },
        f.source,
        meter.state,
      ),
    ).toBeNull();
    expect(charges.at(-1)).toBe(finalPrice);
    expect(charges.slice(0, -1).reduce((sum, amount) => sum + amount, 0)).toBe(captured.state.used);
    expect(meter.state.remaining).toBe(-1);
    // A refilled retry must pay for a fresh capture, not reuse the refused one for one unit.
    meter.state.remaining = allowance + 1;
    const before = meter.state.used;
    expect(
      closedLoopExecutionContext(f.program, meter.charge, f.source, meter.state),
    ).not.toBeNull();
    expect(meter.state.used - before).toBeGreaterThan(finalPrice);
  });

  it.each(["controls", "boundaries", "routeRecord"] as const)(
    "should reject %s when a shared dependency changes before publication",
    (method) => {
      const f = fixture();
      const analysis = new EntryPathAnalysis(f.program);
      f.payload.value = 8;
      const result = analysis[method]();
      expect(result).toBeUndefined();
      expect(analysis.measure()).toEqual({ kind: "unknown" });
      expect(analysis.controls()).toBeUndefined();
    },
  );

  it("should not let an earlier publication hide a later dependency change", () => {
    const f = fixture();
    const analysis = new EntryPathAnalysis(f.program);
    expect(analysis.controls()?.size).toBe(2);
    f.payload.value = 8;
    expect(analysis.controls()).toBeUndefined();
    expect(analysis.measure()).toEqual({ kind: "unknown" });
    expect(analysis.boundaries()).toBeUndefined();
  });

  it("should refuse a region and all other results when its final check fails", () => {
    const f = fixture();
    const facts = f.program.cycleLoops!;
    const fn = f.program.functions.find((fn) => fn.sourceFunction === facts[0].function.id)!;
    const labels = new Map(fn.cycleBlocks!.map(([block, labels]) => [block.id, labels]));
    const start = labels.get(facts[0].preheader.id)![0];
    const join = labels.get(facts[1].exit.id)![0];
    expect(new EntryPathAnalysis(f.program).region(start, join)).toBeDefined();
    let changed = false;
    const zero = { maximum: 0, leaves: [] };
    const differences: EntryCycleDifferences = {
      instructions: () => zero,
      edge: () => zero,
      returned: () => zero,
      control: () => {
        changed = true;
        f.payload.value = 8;
        return zero;
      },
    };
    const analysis = new EntryPathAnalysis(f.program, [], differences);
    expect(analysis.region(start, join)).toBeUndefined();
    expect(changed).toBe(true);
    expect(analysis.measure()).toEqual({ kind: "unknown" });
    expect(analysis.controls()).toBeUndefined();
    expect(analysis.boundaries()).toBeUndefined();
    expect(analysis.routeRecord()).toBeUndefined();
  });

  it("should retain a validated context without caching an unsupported structural snapshot", () => {
    const f = fixture();
    let value = 7;
    const array = [7];
    Object.defineProperty(array, 0, { enumerable: true, get: () => value });
    Object.freeze(array);
    const program = Object.assign({ ...f.program }, { extra: array });
    const meter = ledger();
    expect(closedLoopExecutionContext(program, meter.charge, f.source, meter.state)).not.toBeNull();
    const before = meter.state.used;
    expect(closedLoopExecutionContext(program, meter.charge, f.source, meter.state)).not.toBeNull();
    expect(meter.state.used - before).toBeGreaterThan(1);
    value = 8;
    expect(closedLoopExecutionContext(program, meter.charge, f.source, meter.state)).toBeNull();
  });

  it("should not treat snapshot budget exhaustion as an unsupported structural shape", () => {
    const f = fixture();
    const full = ledger();
    expect(closedExecutionContext(f.program, full.charge, f.source, full.state)).not.toBeNull();
    const references = identityBoundMachineProgramContent(f.program).references.length;
    const meter = ledger(full.state.used + references + 2);
    expect(closedLoopExecutionContext(f.program, meter.charge, f.source, meter.state)).toBeNull();
    expect(meter.state.remaining).toBeLessThan(0);
  });
});

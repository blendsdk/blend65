import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { retainResultBackingCertificate } from "../storage/result-backings.js";
import { closedLoopExecutionContext } from "./entry-execution-context.js";

/** Each real analysis owns a separate finite allowance. */
function ledger() {
  const state = { remaining: 2_000_000, used: 0 };
  const charge = (amount: number) => {
    state.used += Math.min(amount, Math.max(0, state.remaining) + 1);
    state.remaining -= amount;
    return state.remaining >= 0;
  };
  return { state, charge };
}

/** Include a genuine closure-owned result relation rather than a copied certificate. */
function fixture() {
  return effectFixture(
    `module Game;
struct Pair { left: byte; right: byte; }
let observed: byte;
function pair(): Pair { return { left: 7, right: 9 }; }
function main(): void { asm_sei(); let item: Pair = pair(); observed = item.left; }`,
    "none",
    false,
  ).reference.shared.layout.program;
}

describe("loop-analysis-owned context validation", () => {
  it("should pay the complete validation once and revalidate dependencies on reuse", () => {
    const program = fixture();
    const source = program.cycleSource!;
    const meter = ledger();
    const first = closedLoopExecutionContext(program, meter.charge, source, meter.state);
    expect(first?.interruptsClosed).toBe(true);
    const initial = meter.state.used;
    expect(closedLoopExecutionContext(program, meter.charge, source, meter.state)).toBe(first);
    const repeated = meter.state.used - initial;
    expect(repeated).toBeGreaterThan(0);
    expect(repeated).toBeLessThan(initial / 2);
    meter.state.remaining = 0;
    expect(closedLoopExecutionContext(program, meter.charge, source, meter.state)).toBeNull();
  });

  it("should not share validation payments across another budget or program", () => {
    const program = fixture();
    const source = program.cycleSource!;
    const first = ledger();
    expect(closedLoopExecutionContext(program, first.charge, source, first.state)).not.toBeNull();
    const start = first.state.used;
    expect(closedLoopExecutionContext(program, first.charge, source, first.state)).not.toBeNull();
    const repeated = first.state.used - start;
    const second = ledger();
    expect(closedLoopExecutionContext(program, second.charge, source, second.state)).not.toBeNull();
    expect(second.state.used).toBeGreaterThan(repeated * 2);
    const before = first.state.used;
    expect(
      closedLoopExecutionContext({ ...program }, first.charge, source, first.state),
    ).not.toBeNull();
    expect(first.state.used - before).toBeGreaterThan(repeated * 2);
  });

  it("should refuse changed nested input contents after the complete validation was paid", () => {
    const payload = { value: 7 };
    const program = Object.assign({ ...fixture() }, { payload });
    const source = program.cycleSource!;
    const meter = ledger();
    expect(closedLoopExecutionContext(program, meter.charge, source, meter.state)).not.toBeNull();
    payload.value = 8;
    expect(closedLoopExecutionContext(program, meter.charge, source, meter.state)).toBeNull();
  });

  it("should refuse a renewed private certificate association even with the same source", () => {
    const program = fixture();
    const source = program.cycleSource!;
    const meter = ledger();
    expect(closedLoopExecutionContext(program, meter.charge, source, meter.state)).not.toBeNull();
    retainResultBackingCertificate(program.cycleStorage!, source);
    expect(closedLoopExecutionContext(program, meter.charge, source, meter.state)).toBeNull();
  });

  it("should not reuse a valid source's context for a copied source identity", () => {
    const program = fixture();
    const source = program.cycleSource!;
    const meter = ledger();
    expect(closedLoopExecutionContext(program, meter.charge, source, meter.state)).not.toBeNull();
    expect(
      closedLoopExecutionContext(program, meter.charge, { ...source }, meter.state),
    ).toBeNull();
  });
});

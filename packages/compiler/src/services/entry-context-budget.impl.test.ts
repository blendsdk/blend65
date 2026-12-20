import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { placedLoopFixture } from "../../test-support/entry-loop-control-fixture.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { evaluateLoopControl } from "./entry-loop-cycles.js";
import type { LoopControlRegion } from "./entry-loop-cycles.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { zeroClockEndpoint } from "./entry-cycle-edges.js";

const LIMIT = 2_000_000;

/** One object owns a finite budget; failed charges still consume work. */
function budget(remaining = LIMIT) {
  const state = { remaining, used: 0 };
  const charge = (amount: number): boolean => {
    if (amount > state.remaining) {
      state.used += Math.max(0, state.remaining) + 1;
      state.remaining = -1;
      return false;
    }
    state.remaining -= amount;
    state.used += amount;
    return true;
  };
  return { state, charge };
}

const plain = effectFixture("module Game; function main(): void {}", "none", false).reference.shared
  .layout.program;

describe("analysis-owned context recovery charges", () => {
  it("should charge recovery once and debit every lookup in one budget", () => {
    const meter = budget();
    expect(
      closedExecutionContext(plain, meter.charge, undefined, meter.state)?.interruptsClosed,
    ).toBe(true);
    const first = meter.state.used;
    expect(
      closedExecutionContext(plain, meter.charge, undefined, meter.state)?.interruptsClosed,
    ).toBe(true);
    const repeated = meter.state.used - first;
    expect(repeated).toBeGreaterThan(0);
    expect(repeated).toBeLessThan(first);
  });

  it("should not share a recovery payment with another budget or program identity", () => {
    const first = budget();
    const second = budget();
    expect(closedExecutionContext(plain, first.charge, undefined, first.state)).not.toBeNull();
    expect(closedExecutionContext(plain, second.charge, undefined, second.state)).not.toBeNull();
    expect(second.state.used).toBe(first.state.used);
    const before = first.state.used;
    expect(
      closedExecutionContext({ ...plain }, first.charge, undefined, first.state),
    ).not.toBeNull();
    expect(first.state.used - before).toBeGreaterThan(1);
  });

  it("should keep separate source identities and retain each already paid recovery", () => {
    const source = plain.cycleSource;
    if (!source) throw new Error("Expected actual source evidence");
    const another = { ...source };
    const meter = budget();
    expect(closedExecutionContext(plain, meter.charge, source, meter.state)).not.toBeNull();
    const first = meter.state.used;
    expect(closedExecutionContext(plain, meter.charge, another, meter.state)).not.toBeNull();
    const second = meter.state.used - first;
    expect(second).toBeGreaterThan(1);
    const before = meter.state.used;
    expect(closedExecutionContext(plain, meter.charge, source, meter.state)).not.toBeNull();
    expect(meter.state.used - before).toBeGreaterThan(0);
    expect(meter.state.used - before).toBeLessThan(first);
  });

  it("should not record an unpaid recovery after a failed charge", () => {
    const paid = budget();
    expect(closedExecutionContext(plain, paid.charge, undefined, paid.state)).not.toBeNull();
    const meter = budget(paid.state.used - 1);
    expect(closedExecutionContext(plain, meter.charge, undefined, meter.state)).toBeNull();
    meter.state.remaining = LIMIT;
    const before = meter.state.used;
    expect(closedExecutionContext(plain, meter.charge, undefined, meter.state)).not.toBeNull();
    expect(meter.state.used - before).toBeGreaterThan(1);
  });

  it("should use the budget object rather than the debit callback as payment identity", () => {
    const first = budget();
    const second = budget();
    let active = first;
    const charge = (amount: number) => active.charge(amount);
    expect(closedExecutionContext(plain, charge, undefined, first.state)).not.toBeNull();
    active = second;
    expect(closedExecutionContext(plain, charge, undefined, second.state)).not.toBeNull();
    expect(second.state.used).toBe(first.state.used);
    const before = second.state.used;
    expect(
      closedExecutionContext(plain, (amount) => second.charge(amount), undefined, second.state),
    ).not.toBeNull();
    expect(second.state.used - before).toBeGreaterThan(0);
    expect(second.state.used - before).toBeLessThan(first.state.used);
  });

  it("should pay recovery independently when the caller supplies no budget identity", () => {
    const meter = budget();
    expect(closedExecutionContext(plain, meter.charge)).not.toBeNull();
    const first = meter.state.used;
    expect(closedExecutionContext(plain, meter.charge)).not.toBeNull();
    expect(meter.state.used - first).toBe(first);
  });

  it("should refuse a lookup when its entry debit does not fit", () => {
    const meter = budget();
    expect(closedExecutionContext(plain, meter.charge, undefined, meter.state)).not.toBeNull();
    meter.state.remaining = 0;
    const before = meter.state.used;
    expect(closedExecutionContext(plain, meter.charge, undefined, meter.state)).toBeNull();
    expect(meter.state.used).toBeGreaterThan(before);
  });

  it("should retain every per-loop charge when the shared recovery is already paid", () => {
    const fixture = placedLoopFixture(0, 4, 1, "none", "word", "asm_nop();");
    const blocks = new Map(
      [fixture.program.startup, ...fixture.program.functions].flatMap((fn) =>
        fn.blocks.map((block) => [block.label, block] as const),
      ),
    );
    const meter = { remaining: LIMIT, used: 0 };
    const evaluate = () =>
      evaluateLoopControl(fixture.region, fixture.fact, blocks, fixture.program, true, meter);
    expect(evaluate()).not.toBeNull();
    const first = meter.used;
    expect(evaluate()).not.toBeNull();
    const repeated = meter.used - first;
    expect(repeated).toBeGreaterThan(1);
    expect(repeated).toBeLessThan(first);
    meter.remaining = repeated - 1;
    expect(evaluate()).toBeNull();
    expect(meter.remaining).toBe(-1);
    meter.remaining = 0;
    expect(evaluate()).toBeNull();
    expect(meter.remaining).toBe(-1);
  });

  it("should revalidate changed nested machine content after recovery has been paid", () => {
    const program = effectFixture(
      `module Game;
struct Pair { left: byte; right: byte; }
let observed: byte;
function pair(): Pair { return { left: 7, right: 9 }; }
function main(): void { asm_sei(); let item: Pair = pair(); observed = item.left; }`,
      "none",
      false,
    ).reference.shared.layout.program;
    expect(program.cycleStorage?.resultBackings?.length).toBeGreaterThan(0);
    const target = program.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .find((instruction) => instruction.operand?.kind === "immediate");
    if (target?.operand?.kind !== "immediate") throw new Error("Expected an actual immediate");
    const operand: { kind: "immediate"; value: number } = { ...target.operand };
    const mutable = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((instruction) =>
            instruction === target ? { ...instruction, operand } : instruction,
          ),
        })),
      })),
    };
    const meter = budget();
    expect(closedExecutionContext(mutable, meter.charge, undefined, meter.state)?.codeStable).toBe(
      true,
    );
    const before = meter.state.used;
    operand.value ^= 1;
    expect(closedExecutionContext(mutable, meter.charge, undefined, meter.state)).toBeNull();
    expect(meter.state.used).toBeGreaterThan(before);
    operand.value ^= 1;
    meter.state.remaining = 1;
    expect(closedExecutionContext(mutable, meter.charge, undefined, meter.state)).toBeNull();
    meter.state.remaining = LIMIT;
    const block = mutable.functions
      .flatMap((fn) => fn.blocks)
      .find((candidate) =>
        candidate.instructions.some((instruction) => instruction.operand === operand),
      );
    if (!block) throw new Error("Missing the actual mutable instruction");
    const index = block.instructions.findIndex((instruction) => instruction.operand === operand);
    const original = block.instructions[index]!;
    block.instructions[index] = {
      ...original,
      operand: { ...operand },
    };
    expect(closedExecutionContext(mutable, meter.charge, undefined, meter.state)).toBeNull();
    block.instructions[index] = original;
    expect(closedExecutionContext(mutable, meter.charge, undefined, meter.state)).not.toBeNull();
    const certificate = mutable.cycleStorage;
    if (!certificate) throw new Error("Missing the original result certificate");
    // A fresh machine identity has no cached reference comparison to reject the
    // replacement first. Only the original certificate association can admit it.
    const copiedCertificate = { ...mutable, cycleStorage: { ...certificate } };
    expect(
      closedExecutionContext(copiedCertificate, meter.charge, undefined, meter.state),
    ).toBeNull();
  });

  it("should price several counted loops when their identical recovery fits only once", () => {
    const count = 20;
    const loops = Array.from(
      { length: count },
      (_, index) =>
        `for (let index${index}: word = 0; index${index} < 4; index${index} += 1) { asm_nop(); }`,
    ).join("\n");
    const program = effectFixture(
      `module Game; function main(): void { asm_sei(); ${loops} }`,
      "none",
      false,
    ).reference.shared.layout.program;
    const charges: number[] = [];
    expect(
      closedExecutionContext(program, (amount) => {
        charges.push(amount);
        return true;
      })?.interruptsClosed,
    ).toBe(true);
    const recovery = Math.max(...charges);
    expect(program.cycleLoops).toHaveLength(count);
    expect(recovery).toBeLessThan(LIMIT);
    expect(recovery * count).toBeGreaterThan(LIMIT);
    const blocks = new Map(
      [program.startup, ...program.functions].flatMap((fn) =>
        fn.blocks.map((block) => [block.label, block] as const),
      ),
    );
    const meter = { remaining: LIMIT, used: 0 };
    for (const fact of program.cycleLoops ?? []) {
      const owner = program.functions.find((fn) => fn.sourceFunction === fact.function.id);
      if (!owner) throw new Error("Missing actual counted-loop owner");
      const mapping = new Map(owner.cycleBlocks?.map(([block, labels]) => [block.id, labels]));
      const labels = (id: string) => mapping.get(id) ?? [id];
      const region: LoopControlRegion = {
        seed: labels(fact.preheader.id).at(-1)!,
        header: labels(fact.header.id)[0]!,
        headers: new Set(labels(fact.header.id)),
        body: zeroClockEndpoint(labels(fact.body.id)[0], blocks)!,
        exit: zeroClockEndpoint(labels(fact.exit.id)[0], blocks)!,
        update: new Set(labels(fact.update.id)),
        members: new Set([...fact.members].flatMap(labels)),
        bottom: false,
        trips: 4,
      };
      // Four successful 17-clock tests and 41-clock updates, then a 15-clock
      // failed test. Only its taken branch may add a placed page-cross clock.
      const control = evaluateLoopControl(region, fact, blocks, program, true, meter);
      expect(control).toMatchObject({
        first: 17,
        last: 191,
      });
      expect([247, 248]).toContain(control?.normal);
    }
    expect(meter.remaining).toBeGreaterThan(0);
    // Two existing indexed stack-save/restore loads retain their conservative
    // one-clock ranges. The loop controls themselves above are all exact.
    expect(deriveEntryPathCycles(program)).toEqual({
      kind: "range",
      minimum: 5459,
      maximum: 5461,
    });
  });
});

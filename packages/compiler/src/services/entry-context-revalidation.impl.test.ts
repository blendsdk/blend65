import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { evaluateLoopControl } from "./entry-loop-cycles.js";
import type { LoopControlRegion } from "./entry-loop-cycles.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { zeroClockEndpoint } from "./entry-cycle-edges.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import {
  identityBoundMachineProgramContent,
  machineProgramContent,
} from "../machine/lowering-provenance.js";
import {
  createImmutableArray,
  createImmutableRecord,
  isSealedData,
} from "../internal/sealed-data.js";
import {
  retainResultBackingCertificate,
  validResultBackingCertificate,
} from "../storage/result-backings.js";

const LIMIT = 2_000_000;

/** Record every actual debit, including a failed finite reservation. */
function ledger() {
  const state = { remaining: LIMIT, used: 0 };
  const charges: number[] = [];
  const charge = (amount: number) => {
    charges.push(amount);
    if (amount > state.remaining) {
      state.used += Math.max(0, state.remaining) + 1;
      state.remaining = -1;
      return false;
    }
    state.remaining -= amount;
    state.used += amount;
    return true;
  };
  return { state, charge, charges };
}

/** Retain a real caller-owned result relation beside independently counted loops. */
function backedProgram(count = 0) {
  const loops = Array.from(
    { length: count },
    (_, index) =>
      `for (let index${index}: word = 0; index${index} < 4; index${index} += 1) { asm_nop(); }`,
  ).join("\n");
  return effectFixture(
    `module Game;
struct Pair { left: byte; right: byte; }
let observed: byte;
function pair(): Pair { return { left: 7, right: 9 }; }
function main(): void { asm_sei(); let item: Pair = pair(); observed = item.left; ${loops} }`,
    "none",
    false,
  ).reference.shared.layout.program;
}

describe("metered context revalidation", () => {
  it("should charge the same visits for small and large sealed leaves", () => {
    const program = backedProgram();
    const smallLeaf = createImmutableArray([7]).value;
    const largeLeaf = createImmutableArray(Array.from({ length: 5_000 }, () => 7)).value;
    expect(isSealedData(smallLeaf)).toBe(true);
    expect(isSealedData(largeLeaf)).toBe(true);
    const small = Object.assign({ ...program }, { payload: smallLeaf });
    const large = Object.assign({ ...program }, { payload: largeLeaf });
    const a = ledger();
    const b = ledger();
    expect(closedExecutionContext(small, a.charge, undefined, a.state)).not.toBeNull();
    expect(closedExecutionContext(large, b.charge, undefined, b.state)).not.toBeNull();
    expect(b.state.used).toBe(a.state.used);
  });

  it("should continue charging every visible unsealed leaf member", () => {
    const program = backedProgram();
    const small = Object.assign({ ...program }, { payload: [7] });
    const large = Object.assign(
      { ...program },
      { payload: Array.from({ length: 5_000 }, () => 7) },
    );
    const a = ledger();
    const b = ledger();
    expect(closedExecutionContext(small, a.charge, undefined, a.state)).not.toBeNull();
    expect(closedExecutionContext(large, b.charge, undefined, b.state)).not.toBeNull();
    expect(b.state.used - a.state.used).toBe(4_999);
  });

  it("should reject a changed sealed member identity after a paid recovery", () => {
    const holder: { part: Readonly<{ value: number }> } = {
      part: createImmutableRecord({ value: 7 }).value,
    };
    const program = Object.assign({ ...backedProgram() }, { payload: holder });
    const meter = ledger();
    const before = identityBoundMachineProgramContent(program);
    expect(closedExecutionContext(program, meter.charge, undefined, meter.state)).not.toBeNull();
    holder.part = createImmutableRecord({ value: 9 }).value;
    const after = identityBoundMachineProgramContent(program);
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(after.references).toHaveLength(before.references.length);
    expect(closedExecutionContext(program, meter.charge, undefined, meter.state)).toBeNull();
  });

  it("should debit the fresh full certificate observation on every paid reuse", () => {
    const program = backedProgram();
    const meter = ledger();
    expect(closedExecutionContext(program, meter.charge, undefined, meter.state)).not.toBeNull();
    meter.charges.length = 0;
    expect(closedExecutionContext(program, meter.charge, undefined, meter.state)).not.toBeNull();
    // Entry, current machine observation, full certificate check, cached-reference check.
    expect(meter.charges).toHaveLength(4);
    expect(meter.charges[2]).toBeGreaterThan(1);
    meter.state.remaining = meter.charges[0]! + meter.charges[1]!;
    expect(closedExecutionContext(program, meter.charge, undefined, meter.state)).toBeNull();
  });

  it("should refuse an accessor without invoking it and charge the failed observation", () => {
    const payload = { value: 7 };
    const program = Object.assign({ ...backedProgram() }, { payload });
    const meter = ledger();
    expect(closedExecutionContext(program, meter.charge, undefined, meter.state)).not.toBeNull();
    const before = meter.state.used;
    let invoked = 0;
    Object.defineProperty(payload, "value", {
      enumerable: true,
      get() {
        invoked++;
        return 7;
      },
    });
    expect(closedExecutionContext(program, meter.charge, undefined, meter.state)).toBeNull();
    expect(meter.state.used - before).toBeGreaterThan(1);
    expect(invoked).toBe(0);
  });

  it.each([false, true])(
    "should debit only the validator's fallback walk with sealed leaf %s",
    (sealed) => {
      const program = backedProgram();
      const {
        cycleSource,
        cycleLoops: _loops,
        storageSelection: _selection,
        ...fallback
      } = program;
      const certificate = fallback.cycleStorage;
      if (!cycleSource || !certificate) throw new Error("Missing actual result evidence");
      const current = identityBoundMachineProgramContent(fallback);
      const missing = ledger();
      expect(closedExecutionContext(fallback, missing.charge, undefined, missing.state)).toBeNull();
      expect(missing.charges).toHaveLength(2);
      const scanned = [1, missing.charges[1]! + current.references.length];

      /** Isolate the validator debit by leaving no budget after the source-identity scan. */
      const validatorDebit = (length: number): number => {
        const values = Array.from({ length }, () => 7);
        const source = Object.assign(
          { ...cycleSource },
          { payload: sealed ? createImmutableArray(values).value : values },
        );
        // Associate the real certificate with this fixture source before measuring.
        // The extra payload changes observation work, not the storage relations.
        retainResultBackingCertificate(certificate, source);
        expect(current.references).not.toContain(source);
        let reservations = 0;
        const reserve = (content: ReturnType<typeof machineProgramContent>) => {
          reservations++;
          expect(content.references).toContain(source.payload);
          return true;
        };
        expect(validResultBackingCertificate(certificate, source, reserve)).toBe(true);
        expect(reservations).toBe(1);

        const denied = ledger();
        denied.state.remaining = scanned[0]! + scanned[1]!;
        expect(closedExecutionContext(fallback, denied.charge, source, denied.state)).toBeNull();
        expect(denied.charges).toHaveLength(3);
        expect(denied.charges.slice(0, 2)).toEqual(scanned);
        expect(denied.state.remaining).toBe(-1);
        expect(denied.charges[2]).toBeGreaterThan(current.references.length);

        const copied = { ...source };
        expect(validResultBackingCertificate(certificate, copied, reserve)).toBe(false);
        expect(reservations).toBe(1);
        const refused = ledger();
        expect(closedExecutionContext(fallback, refused.charge, copied, refused.state)).toBeNull();
        expect(refused.charges).toEqual(scanned);
        return denied.charges[2]!;
      };
      const small = validatorDebit(1);
      const large = validatorDebit(5_000);
      expect(large - small).toBe(4_999);
    },
  );

  it("should refuse new observed evidence when its paid proof had no content capture", () => {
    const backed = backedProgram();
    const source = backed.cycleSource;
    if (!source || !backed.cycleStorage?.resultBackings) throw new Error("Missing result evidence");
    const plain = effectFixture("module Game; function main(): void {}", "none", false).reference
      .shared.layout.program;
    const mutable = { ...plain, cycleSource: source };
    const meter = ledger();
    expect(closedExecutionContext(mutable, meter.charge, source, meter.state)).not.toBeNull();
    mutable.cycleStorage = backed.cycleStorage;
    expect(closedExecutionContext(mutable, meter.charge, source, meter.state)).toBeNull();
  });

  it("should price all twelve counted loops with real result backings under the unchanged cap", () => {
    const count = 12;
    const program = backedProgram(count);
    expect(program.cycleStorage?.resultBackings?.length).toBeGreaterThan(0);
    expect(program.cycleLoops).toHaveLength(count);
    const blocks = new Map(
      [program.startup, ...program.functions].flatMap((fn) =>
        fn.blocks.map((block) => [block.label, block] as const),
      ),
    );
    const budget = { remaining: LIMIT, used: 0 };
    const priced = [];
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
      const control = evaluateLoopControl(region, fact, blocks, program, true, budget);
      if (control !== null) priced.push(control);
    }
    expect(priced).toHaveLength(count);
    for (const control of priced) {
      expect(control).toMatchObject({ first: 17, last: 191 });
      expect([247, 248]).toContain(control.normal);
    }
    expect(budget.remaining).toBeGreaterThan(0);
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  });
});

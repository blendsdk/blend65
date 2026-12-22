import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { identityBoundMachineProgramContent } from "../machine/lowering-provenance.js";
import { createImmutableRecord } from "../internal/sealed-data.js";
import { captureContextReuse } from "./entry-context-reuse.js";

/** Give each observation a separate finite ledger, including failed reservations. */
function ledger(remaining = 2_000_000) {
  const state = { remaining, used: 0 };
  const charge = (amount: number) => {
    state.used += Math.min(amount, Math.max(0, state.remaining) + 1);
    state.remaining -= amount;
    return state.remaining >= 0;
  };
  return { state, charge };
}

/** Observe an actual placed program plus one controlled mutable evidence dependency. */
function fixture<T extends object>(payload: T) {
  const program = Object.assign(
    {
      ...effectFixture("module Game; function main(): void {}", "none", false).reference.shared
        .layout.program,
    },
    { payload },
  );
  const meter = ledger();
  const capture = captureContextReuse(identityBoundMachineProgramContent(program), meter.charge);
  expect(capture).not.toBeNull();
  return { capture: capture!, meter };
}

describe("bounded execution-context reuse", () => {
  it("should reuse unchanged content while paying for each mutable dependency", () => {
    const { capture, meter } = fixture({ value: 7 });
    const first = meter.state.used;
    expect(capture(meter.charge)).toBe(true);
    const repeated = meter.state.used - first;
    expect(repeated).toBeGreaterThan(0);
    expect(repeated).toBeLessThan(first);
  });

  it.each(["value", "identity", "addition", "accessor"] as const)(
    "should refuse a changed mutable record dependency: %s",
    (damage) => {
      const payload: { value: number; part: Readonly<{ value: number }>; extra?: number } = {
        value: 7,
        part: createImmutableRecord({ value: 9 }).value,
      };
      const { capture, meter } = fixture(payload);
      let invoked = 0;
      if (damage === "value") payload.value = 8;
      if (damage === "identity") payload.part = createImmutableRecord({ value: 9 }).value;
      if (damage === "addition") payload.extra = 1;
      if (damage === "accessor")
        Object.defineProperty(payload, "value", {
          enumerable: true,
          get() {
            invoked++;
            return 7;
          },
        });
      expect(capture(meter.charge)).toBe(false);
      expect(invoked).toBe(0);
    },
  );

  it.each([
    "map-value",
    "map-key",
    "map-order",
    "set-value",
    "array-value",
    "array-length",
  ] as const)("should refuse a changed collection dependency: %s", (damage) => {
    const first = {};
    const second = {};
    const payload = {
      map: new Map([
        [first, 7],
        [second, 9],
      ]),
      set: new Set([first]),
      array: [7, 9],
    };
    const { capture, meter } = fixture(payload);
    if (damage === "map-value") payload.map.set(first, 8);
    if (damage === "map-key") {
      payload.map.delete(first);
      payload.map.set({}, 7);
    }
    if (damage === "map-order") {
      payload.map.delete(first);
      payload.map.set(first, 7);
    }
    if (damage === "set-value") {
      payload.set.delete(first);
      payload.set.add({});
    }
    if (damage === "array-value") payload.array[0] = 8;
    if (damage === "array-length") payload.array.length = 5;
    expect(capture(meter.charge)).toBe(false);
  });

  it("should fail closed when capture or repeated validation cannot be paid", () => {
    const program = effectFixture("module Game; function main(): void {}", "none", false).reference
      .shared.layout.program;
    const denied = ledger(0);
    expect(
      captureContextReuse(identityBoundMachineProgramContent(program), denied.charge),
    ).toBeNull();
    const { capture } = fixture({ value: 7 });
    const exhausted = ledger(0);
    expect(capture(exhausted.charge)).toBe(false);
  });

  it.each(["map", "set"] as const)(
    "should still check native %s entries when the collection object is frozen",
    (kind) => {
      const map = Object.freeze(new Map([[1, 7]]));
      const set = Object.freeze(new Set([7]));
      const { capture, meter } = fixture({ map, set });
      expect(capture(meter.charge)).toBe(true);
      if (kind === "map") map.set(1, 9);
      else {
        set.delete(7);
        set.add(9);
      }
      expect(capture(meter.charge)).toBe(false);
    },
  );

  it("should refuse a frozen array whose getter can still observe mutable state", () => {
    const array = [7];
    Object.defineProperty(array, 0, { enumerable: true, get: () => 7 });
    Object.freeze(array);
    const program = Object.assign(
      {
        ...effectFixture("module Game; function main():void {}", "none", false).reference.shared
          .layout.program,
      },
      { payload: array },
    );
    expect(
      captureContextReuse(identityBoundMachineProgramContent(program), ledger().charge),
    ).toBeNull();
  });

  it("should refuse a record accessor installed and frozen after the authenticated observation", () => {
    const payload = { value: 7 };
    const program = Object.assign(
      {
        ...effectFixture("module Game; function main():void {}", "none", false).reference.shared
          .layout.program,
      },
      { payload },
    );
    const content = identityBoundMachineProgramContent(program);
    let invoked = 0;
    Object.defineProperty(payload, "value", {
      enumerable: true,
      get() {
        invoked++;
        return 7;
      },
    });
    Object.freeze(payload);
    expect(captureContextReuse(content, ledger().charge)).toBeNull();
    expect(invoked).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import {
  assertSealedDataRegistrationForTests,
  createImmutableArray,
  createImmutableMap,
  createImmutableRecord,
  createImmutableSet,
  enableSealedDataObservationTrackingForTests,
  isSealedData,
} from "./sealed-data.js";
import { machineProgramContent } from "../machine/lowering-provenance.js";
import { selectTargetProfile } from "../target/profile.js";

/** Put arbitrary internal data on a structurally valid machine without casting its type. */
function observe(payload: unknown) {
  return machineProgramContent(
    Object.assign(
      { functions: [], data: [], startup: { id: "startup", blocks: [] }, requiredStorage: [] },
      { payload },
    ),
  );
}

describe("construction-owned immutable observation data", () => {
  it("should register constructed children before their parent without replacing child identities", () => {
    const leaf = createImmutableRecord({ value: 7 });
    const array = createImmutableArray([leaf.value, leaf.value]);
    const parent = createImmutableRecord({ array: array.value });
    for (const built of [leaf, array, parent]) {
      expect(built.sealed).toBe(true);
      expect(built.refusal).toBeNull();
      expect(isSealedData(built.value)).toBe(true);
      expect(Object.isFrozen(built.value)).toBe(true);
    }
    expect(array.value[0]).toBe(leaf.value);
    expect(array.value[1]).toBe(leaf.value);
    expect(parent.value.array).toBe(array.value);
    expect(() => Object.assign(leaf.value, { value: 8 })).toThrow(TypeError);
    expect(Reflect.set(leaf.value, "value", 8)).toBe(false);
    expect(() => Array.prototype.push.call(array.value, leaf.value)).toThrow(TypeError);
  });

  it("should explicitly refuse borrowed children even when they are already frozen", () => {
    const borrowed = Object.freeze({ nested: Object.freeze({ value: 7 }) });
    const parent = createImmutableRecord({ borrowed });
    expect(parent.sealed).toBe(false);
    expect(parent.refusal).toBe("unregistered-child");
    expect(parent.value.borrowed).toBe(borrowed);
    expect(isSealedData(parent.value)).toBe(false);
    expect(isSealedData(borrowed)).toBe(false);
    expect(() => assertSealedDataRegistrationForTests(borrowed)).toThrow(/not constructed/);
  });

  it("should leave borrowed mutable children untouched and fully observable", () => {
    const borrowed = { value: 7 };
    const parent = createImmutableRecord({ borrowed });
    const before = observe(parent.value);
    expect(parent.sealed).toBe(false);
    expect(Object.isFrozen(borrowed)).toBe(false);
    borrowed.value = 9;
    expect(observe(parent.value).fingerprint).not.toBe(before.fingerprint);
    expect(parent.value.borrowed).toBe(borrowed);
  });

  it("should ignore private carriers and non-enumerable fields without invoking their getters", () => {
    const privateKey = Symbol("private-proof");
    const carrier = new Map([["proof", { mutable: true }]]);
    let getterCalls = 0;
    const fields = { visible: 7, [privateKey]: carrier };
    Object.defineProperty(fields, "privateGetter", {
      get: () => {
        getterCalls++;
        return carrier;
      },
    });
    const built = createImmutableRecord(fields);
    expect(built.sealed).toBe(true);
    expect(built.value[privateKey]).toBe(carrier);
    expect(getterCalls).toBe(0);
    expect(Object.isFrozen(carrier)).toBe(false);
    const before = observe(built.value);
    carrier.set("proof", { mutable: false });
    expect(observe(built.value)).toEqual(before);
    expect(getterCalls).toBe(0);
  });

  it("should preserve a permitted null prototype without adopting the input record", () => {
    const fields = { value: 7 };
    Object.setPrototypeOf(fields, null);
    const built = createImmutableRecord(fields);
    expect(Object.getPrototypeOf(built.value)).toBeNull();
    expect(built.sealed).toBe(true);
    expect(isSealedData(fields)).toBe(false);
    expect(Object.isFrozen(fields)).toBe(false);
  });

  it("should reject unsupported prototypes and typed arrays before freezing the input", () => {
    class Other {
      value = 7;
    }
    for (const fields of [new Other(), new Uint8Array([7]), new Date(0)]) {
      expect(() => createImmutableRecord(fields)).toThrow(/prototype/);
      expect(Object.isFrozen(fields)).toBe(false);
      expect(isSealedData(fields)).toBe(false);
    }
  });

  it("should reject visible record accessors without running them", () => {
    let calls = 0;
    const fields = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => {
        calls++;
        return 7;
      },
    });
    expect(() => createImmutableRecord(fields)).toThrow(/data properties/);
    expect(calls).toBe(0);
    expect(Object.isFrozen(fields)).toBe(false);
  });

  it("should reject sparse arrays and indexed accessors before freezing their inputs", () => {
    const sparse = new Array<number>(2);
    const accessor = [7];
    Object.defineProperty(accessor, "0", {
      get: () => {
        throw new Error("must not run");
      },
    });
    expect(() => createImmutableArray(sparse)).toThrow(/dense/);
    expect(() => createImmutableArray(accessor)).toThrow(/data properties/);
    expect(Object.isFrozen(sparse)).toBe(false);
    expect(Object.isFrozen(accessor)).toBe(false);
  });

  it("should follow only dense array indices, not extra properties", () => {
    const members = Object.assign([7, 9], { ignored: new Map([["mutable", true]]) });
    const built = createImmutableArray(members);
    expect(built.sealed).toBe(true);
    expect([...built.value]).toEqual([7, 9]);
    expect(Object.isFrozen(members.ignored)).toBe(false);
  });

  it("should preserve Map/Set order and exact membership while blocking every ordinary writer", () => {
    const first: Readonly<{ value: number }> = createImmutableRecord({ value: 7 }).value;
    const second: Readonly<{ value: number }> = createImmutableRecord({ value: 9 }).value;
    const map = createImmutableMap([
      [first, second],
      [second, first],
    ]);
    const set = createImmutableSet([second, first]);
    expect(map.sealed).toBe(true);
    expect(set.sealed).toBe(true);
    expect(map.value).toBeInstanceOf(Map);
    expect(set.value).toBeInstanceOf(Set);
    expect([...map.value.keys()][0]).toBe(first);
    expect([...map.value.values()][0]).toBe(second);
    expect([...set.value][0]).toBe(second);
    expect(Object.isFrozen(Object.getPrototypeOf(map.value))).toBe(true);
    expect(Object.isFrozen(Object.getPrototypeOf(set.value))).toBe(true);
    expect(() => Reflect.apply(Map.prototype.set, map.value, [first, second])).not.toThrow();
    // The native-prototype bypass above is deliberately outside the writer contract.
    const mapSet: unknown = Reflect.get(map.value, "set");
    const mapDelete: unknown = Reflect.get(map.value, "delete");
    const mapClear: unknown = Reflect.get(map.value, "clear");
    const setAdd: unknown = Reflect.get(set.value, "add");
    const setDelete: unknown = Reflect.get(set.value, "delete");
    const setClear: unknown = Reflect.get(set.value, "clear");
    for (const [writer, receiver, args] of [
      [mapSet, map.value, [first, second]],
      [mapDelete, map.value, [first]],
      [mapClear, map.value, []],
      [setAdd, set.value, [first]],
      [setDelete, set.value, [first]],
      [setClear, set.value, []],
    ] as const) {
      if (typeof writer !== "function") throw new Error("Missing native-compatible writer");
      expect(() => Reflect.apply(writer, receiver, args)).toThrow(TypeError);
    }
    expect(map.value.get(first)).toBe(second);
    expect(map.value.get(second)).toBe(first);
    expect([...set.value][1]).toBe(first);
  });

  it("should refuse native collection adoption and leave their nested values unregistered", () => {
    const nested = { value: 7 };
    for (const borrowed of [new Map([["value", nested]]), new Set([nested])]) {
      Object.freeze(borrowed);
      expect(() => assertSealedDataRegistrationForTests(borrowed)).toThrow(/not constructed/);
      expect(isSealedData(borrowed)).toBe(false);
      expect(isSealedData(nested)).toBe(false);
    }
    expect(Object.isFrozen(nested)).toBe(false);
  });

  it("should refuse a borrowed cycle and every constructed ancestor above it", () => {
    const cycle: { next?: object } = {};
    cycle.next = cycle;
    const child = createImmutableRecord({ cycle });
    const parent = createImmutableArray([child.value]);
    expect(child.sealed).toBe(false);
    expect(parent.sealed).toBe(false);
    expect(Object.isFrozen(cycle)).toBe(false);
    expect(isSealedData(cycle)).toBe(false);
    expect(observe(parent.value).references).toContain(cycle);
  });

  it("should refuse registration after first observation without changing the borrowed object", () => {
    const restore = enableSealedDataObservationTrackingForTests();
    try {
      const borrowed = { value: 7 };
      observe(borrowed);
      expect(() => assertSealedDataRegistrationForTests(borrowed)).toThrow(/already observed/);
      expect(Object.isFrozen(borrowed)).toBe(false);
      expect(isSealedData(borrowed)).toBe(false);
    } finally {
      restore();
    }
  });

  it("should allow an already registered identity to remain registered after observation", () => {
    const restore = enableSealedDataObservationTrackingForTests();
    try {
      const built = createImmutableRecord({ value: 7 });
      observe(built.value);
      expect(() => assertSealedDataRegistrationForTests(built.value)).not.toThrow();
      expect(isSealedData(built.value)).toBe(true);
    } finally {
      restore();
    }
  });

  it("should track borrowed profile objects and fully walk an unregistered sink's changed content", () => {
    const restore = enableSealedDataObservationTrackingForTests();
    try {
      const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
      if (selected.kind !== "complete") throw new Error("Missing test profile");
      const actual = selected.profile.interrupts.sinks[0]!;
      observe(selected.profile);
      expect(() => assertSealedDataRegistrationForTests(actual)).toThrow(/already observed/);
      expect(isSealedData(actual)).toBe(false);
      const borrowed = { ...actual };
      const route = createImmutableRecord({ sink: borrowed });
      expect(route.sealed).toBe(false);
      const before = observe(route.value);
      expect(before.references).toContain(borrowed);
      borrowed.capability += ".changed";
      const after = observe(route.value);
      expect(after.fingerprint).not.toBe(before.fingerprint);
      expect(after.references.length).toBe(before.references.length);
      before.references.forEach((value, index) => {
        // The outer machine wrapper is new; the original payload and sink are not.
        if (value === route.value || value === borrowed)
          expect(after.references[index]).toBe(value);
      });
    } finally {
      restore();
    }
  });

  it("should reject visible symbols rather than hiding an unsupported observation member", () => {
    expect(() => createImmutableRecord({ value: Symbol("unsupported") })).toThrow(/member/);
  });

  it("should build a deep projection bottom-up without a recursive adoption walk", () => {
    let value: object = createImmutableRecord({ value: 7 }).value;
    for (let depth = 0; depth < 12_000; depth++) value = createImmutableRecord({ value }).value;
    expect(isSealedData(value)).toBe(true);
    expect(Object.isFrozen(value)).toBe(true);
  });

  it("should treat functions as opaque identities rather than freezing their closure state", () => {
    let current = 7;
    const action = () => current;
    const built = createImmutableRecord({ action });
    expect(built.sealed).toBe(true);
    expect(Object.isFrozen(action)).toBe(false);
    current = 9;
    expect(built.value.action()).toBe(9);
  });
});

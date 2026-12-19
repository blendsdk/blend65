import { createHash, Hash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { machineProgramContent } from "./lowering-provenance.js";
import type { MachineContentObservation } from "./lowering-provenance.js";
import type { MachineProgram } from "./machine-types.js";

type LegacyWork =
  | { readonly kind: "value"; readonly value: unknown }
  | { readonly kind: "marker"; readonly value: string };

/**
 * Retain the original unbatched walker as an implementation-equivalence oracle.
 * In particular, its two separate UTF-8 updates per marker must not be changed
 * together with the production walker.
 */
function legacyObservation(values: readonly unknown[]): MachineContentObservation {
  const hash = createHash("sha256");
  const references: object[] = [];
  const seen = new Map<object, number>();
  const work: LegacyWork[] = values
    .map((value): LegacyWork => ({ kind: "value", value }))
    .reverse();
  const marker = (value: string): void => {
    hash.update(value);
    hash.update(";");
  };
  while (work.length > 0) {
    const item = work.pop()!;
    if (item.kind === "marker") {
      marker(item.value);
      continue;
    }
    const value = item.value;
    if (value === null) {
      marker("null");
      continue;
    }
    if (typeof value === "undefined") {
      marker("undefined");
      continue;
    }
    if (typeof value === "string") {
      marker(`string:${JSON.stringify(value)}`);
      continue;
    }
    if (typeof value === "boolean") {
      marker(`boolean:${value}`);
      continue;
    }
    if (typeof value === "number") {
      marker(`number:${Object.is(value, -0) ? "-0" : String(value)}`);
      continue;
    }
    if (typeof value === "bigint") {
      marker(`bigint:${value.toString()}`);
      continue;
    }
    if (typeof value !== "object" && typeof value !== "function")
      throw new Error("Unsupported selected-machine evidence member");
    const known = seen.get(value);
    if (known !== undefined) {
      marker(`reference:${known}`);
      continue;
    }
    const index = references.length;
    seen.set(value, index);
    references.push(value);
    if (typeof value === "function") {
      marker(`function:${index}`);
      continue;
    }
    if (value instanceof Map) {
      const entries: readonly (readonly [unknown, unknown])[] = [...value.entries()];
      marker(`map:${index}:${entries.length}`);
      work.push({ kind: "marker", value: "end-map" });
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        work.push({ kind: "value", value: entries[i]![1] });
        work.push({ kind: "value", value: entries[i]![0] });
      }
      continue;
    }
    if (value instanceof Set) {
      const entries: readonly unknown[] = [...value.values()];
      marker(`set:${index}:${entries.length}`);
      work.push({ kind: "marker", value: "end-set" });
      for (let i = entries.length - 1; i >= 0; i -= 1)
        work.push({ kind: "value", value: entries[i] });
      continue;
    }
    if (Array.isArray(value)) {
      marker(`array:${index}:${value.length}`);
      work.push({ kind: "marker", value: "end-array" });
      for (let i = value.length - 1; i >= 0; i -= 1) work.push({ kind: "value", value: value[i] });
      continue;
    }
    const keys = Object.keys(value).sort();
    marker(`object:${index}:${keys.length}`);
    work.push({ kind: "marker", value: "end-object" });
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i]!;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || descriptor.get !== undefined || descriptor.set !== undefined)
        throw new Error("Selected-machine evidence must contain data properties");
      const member: unknown = descriptor.value;
      work.push({ kind: "value", value: member });
      work.push({ kind: "marker", value: `key:${JSON.stringify(key)}` });
    }
  }
  return Object.freeze({
    fingerprint: hash.digest("hex"),
    references: Object.freeze(references),
  });
}

/** Attach arbitrary internal evidence to a structurally typed machine root without a cast. */
function programFor(payload: unknown): MachineProgram {
  const program: MachineProgram = {
    functions: [],
    data: [],
    startup: { id: "startup", blocks: [] },
    requiredStorage: [],
  };
  return Object.assign(program, { payload });
}

/** Compare digest bytes and exact reference order, not merely deep structural equality. */
function expectLegacyObservation(program: MachineProgram): void {
  const previous = legacyObservation([program]);
  const current = machineProgramContent(program);
  expect(current.fingerprint).toBe(previous.fingerprint);
  expect(Buffer.from(current.fingerprint, "hex")).toEqual(Buffer.from(previous.fingerprint, "hex"));
  expect(current.references).toHaveLength(previous.references.length);
  for (const [index, reference] of previous.references.entries())
    expect(current.references[index]).toBe(reference);
}

/** Prove that neither machine root can reach the other root or its mutable payload. */
function disjointProgramFixture() {
  const boundPayload = { nested: { value: 7 } };
  const layoutPayload = { nested: { value: 9 } };
  const bound = programFor(boundPayload);
  const layout = programFor(layoutPayload);
  const boundContent = machineProgramContent(bound);
  const layoutContent = machineProgramContent(layout);
  expect(boundContent.references).toContain(boundPayload.nested);
  expect(layoutContent.references).toContain(layoutPayload.nested);
  for (const reference of [layout, layoutPayload, layoutPayload.nested])
    expect(boundContent.references).not.toContain(reference);
  for (const reference of [bound, boundPayload, boundPayload.nested])
    expect(layoutContent.references).not.toContain(reference);
  return { bound, layout, boundPayload, layoutPayload };
}

describe("batched machine-content observation", () => {
  it("should preserve scalar encodings, sorted property order and unusual UTF-8 values", () => {
    expectLegacyObservation(
      programFor({
        z: [
          undefined,
          null,
          false,
          true,
          0,
          -0,
          NaN,
          Infinity,
          -Infinity,
          1e-100,
          Number.MAX_VALUE,
        ],
        a: [0n, -(1n << 150n), "", "\0;:\n", "é汉🙂", "\ud800", "\udc00", "\ud800;\udc00"],
        "🙂": { "\ud800": "high", "\udc00": "low", "": "empty key" },
      }),
    );
  });

  it("should preserve shared objects, callable identities and Map/Set insertion order", () => {
    const shared = { value: 7 };
    const callable = () => undefined;
    expectLegacyObservation(
      programFor([
        shared,
        shared,
        callable,
        callable,
        new Map<unknown, unknown>([
          [shared, callable],
          ["last", shared],
        ]),
        new Set<unknown>([shared, callable, "last"]),
      ]),
    );
  });

  it("should preserve supported cycles and reference numbering without recursion", () => {
    const array: unknown[] = [];
    const map = new Map<unknown, unknown>();
    const set = new Set<unknown>();
    const record = { array, map, set };
    array.push(record, array);
    map.set(record, map);
    set.add(record).add(set);
    expectLegacyObservation(programFor(record));
  });

  it("should observe two roots jointly with shared membership and the original marker stream", () => {
    const shared = { values: new Map([["value", 7]]) };
    const bound = programFor(shared);
    const layout = programFor({ bound, shared });
    for (const second of [layout, bound]) {
      const expected = legacyObservation([bound, second]);
      const current = machineProgramContent(bound, second);
      expect(current.fingerprint).toBe(expected.fingerprint);
      expect(current.references).toHaveLength(expected.references.length);
      for (const [index, reference] of expected.references.entries())
        expect(current.references[index]).toBe(reference);
      expect(current.references.filter((reference) => reference === shared)).toHaveLength(1);
    }
    const original = machineProgramContent(bound, layout);
    shared.values.set("value", 9);
    expect(machineProgramContent(bound, layout).fingerprint).not.toBe(original.fingerprint);
    expect(() => machineProgramContent(bound, programFor(Symbol("unsupported")))).toThrow(
      "Unsupported selected-machine evidence member",
    );
    expectLegacyObservation(bound);
    expectLegacyObservation(layout);
  });

  it.each(["bound", "layout"] as const)(
    "should change the joint fingerprint after an in-place mutation reachable only from %s",
    (side) => {
      const { bound, layout, boundPayload, layoutPayload } = disjointProgramFixture();
      const payload = side === "bound" ? boundPayload : layoutPayload;
      const other = side === "bound" ? layout : bound;
      const original = machineProgramContent(bound, layout);
      const unchanged = machineProgramContent(other);
      expect(Object.isFrozen(payload.nested)).toBe(false);
      expect(Reflect.set(payload.nested, "value", 23)).toBe(true);
      expect(payload.nested.value).toBe(23);
      const current = machineProgramContent(bound, layout);
      expect(current.fingerprint).not.toBe(original.fingerprint);
      expect(current.fingerprint).toBe(legacyObservation([bound, layout]).fingerprint);
      expect(machineProgramContent(other)).toEqual(unchanged);
    },
  );

  it.each(["bound", "layout"] as const)(
    "should fail joint reference equality after a same-shape replacement reachable only from %s",
    (side) => {
      const { bound, layout, boundPayload, layoutPayload } = disjointProgramFixture();
      const payload = side === "bound" ? boundPayload : layoutPayload;
      const other = side === "bound" ? layout : bound;
      const original = machineProgramContent(bound, layout);
      const unchanged = machineProgramContent(other);
      const previous = payload.nested;
      const replacement = { value: previous.value };
      expect(Object.isFrozen(payload)).toBe(false);
      expect(Reflect.set(payload, "nested", replacement)).toBe(true);
      expect(payload.nested).toBe(replacement);
      const current = machineProgramContent(bound, layout);
      expect(current.fingerprint).toBe(original.fingerprint);
      expect(current.references).toHaveLength(original.references.length);
      expect(current.references).toContain(replacement);
      expect(current.references).not.toContain(previous);
      expect(
        original.references.every((reference, index) => current.references[index] === reference),
      ).toBe(false);
      expect(machineProgramContent(other)).toEqual(unchanged);
    },
  );

  it("should preserve large arrays, sparse positions and repeated batch flushes", () => {
    const shared = { text: "repeat" };
    const large = Array.from({ length: 30_000 }, (_, i) => (i % 3 === 0 ? shared : i));
    const sparse = new Array<unknown>(100);
    sparse[80] = large;
    expectLegacyObservation(programFor([large, sparse]));
  });

  it.each([65_535, 65_536, 65_537, 131_100])(
    "should preserve an ASCII string marker of exactly %i code units",
    (markerUnits) => {
      const text = "x".repeat(markerUnits - 9);
      expect(`string:${JSON.stringify(text)}`).toHaveLength(markerUnits);
      expectLegacyObservation(programFor(text));
    },
  );

  it("should flush when complete pending markers reach exactly 65,536 code units", () => {
    const update = vi.spyOn(Hash.prototype, "update");
    try {
      legacyObservation([programFor("")]);
      const stringIndex = update.mock.calls.findIndex(([value]) => value === 'string:""');
      expect(stringIndex).toBeGreaterThan(0);
      const prefixUnits = update.mock.calls.slice(0, stringIndex).reduce((sum, [value]) => {
        if (typeof value !== "string") throw new Error("Expected text markers");
        return sum + value.length;
      }, 0);
      const program = programFor("x".repeat(65_536 - prefixUnits - 10));
      update.mockClear();
      machineProgramContent(program);
      expect(update.mock.calls[0]?.[0]).toHaveLength(65_536);
      expect(update.mock.calls).toHaveLength(2);
      expectLegacyObservation(program);
    } finally {
      update.mockRestore();
    }
  });

  it("should skip non-enumerable and symbol-keyed evidence without reading accessors", () => {
    const getter = vi.fn(() => {
      throw new Error("Must not be read");
    });
    const payload = { visible: 7, [Symbol("private")]: Symbol("ignored") };
    Object.defineProperty(payload, "hidden", {
      get: getter,
      enumerable: false,
    });
    expectLegacyObservation(programFor(payload));
    expect(getter).not.toHaveBeenCalled();
  });

  it("should retain unsupported-value errors even after a pending batch has filled", () => {
    const program = programFor(["x".repeat(100_000), Symbol("unsupported")]);
    for (const observe of [
      () => legacyObservation([program]),
      () => machineProgramContent(program),
    ])
      expect(observe).toThrow("Unsupported selected-machine evidence member");
  });

  it("should reject enumerable accessors without invoking them", () => {
    const getter = vi.fn(() => 7);
    const payload = {};
    Object.defineProperty(payload, "value", { get: getter, enumerable: true });
    const program = programFor(payload);
    for (const observe of [
      () => legacyObservation([program]),
      () => machineProgramContent(program),
    ])
      expect(observe).toThrow("Selected-machine evidence must contain data properties");
    expect(getter).not.toHaveBeenCalled();
  });

  it("should leave subsequent observations unchanged after a mid-walk error", () => {
    const program = programFor({ value: 7 });
    const before = machineProgramContent(program);
    expect(() =>
      machineProgramContent(programFor(["x".repeat(100_000), 9, Symbol("unsupported")])),
    ).toThrow("Unsupported selected-machine evidence member");
    expect(machineProgramContent(program)).toEqual(before);
    expectLegacyObservation(program);
  });

  it("should keep nested observations independent of the outer traversal", () => {
    const inner = programFor({ nested: ["🙂", 7] });
    const expected = legacyObservation([inner]);
    const observations: MachineContentObservation[] = [];
    const payload = new Proxy(
      { value: 9 },
      {
        ownKeys(target) {
          observations.push(machineProgramContent(inner));
          return Reflect.ownKeys(target);
        },
      },
    );
    expectLegacyObservation(programFor(payload));
    expect(observations).toHaveLength(2);
    for (const observation of observations) expect(observation).toEqual(expected);
  });

  it("should reobserve mutable nested data and retain exact membership after a substitution", () => {
    const child = { value: 7 };
    const payload = { child, values: new Set([child]) };
    const program = programFor(payload);
    const original = machineProgramContent(program);
    child.value = 9;
    expect(machineProgramContent(program).fingerprint).not.toBe(original.fingerprint);
    expectLegacyObservation(program);
    child.value = 7;
    const replacement = { value: 7 };
    payload.child = replacement;
    payload.values = new Set([replacement]);
    const substituted = machineProgramContent(program);
    expect(substituted.fingerprint).toBe(original.fingerprint);
    expect(substituted.references).toContain(replacement);
    expect(substituted.references).not.toContain(child);
    expectLegacyObservation(program);
  });

  it("should reduce real hash-update calls without replacing the hash implementation", () => {
    const program = programFor(Array.from({ length: 20_000 }, (_, index) => index));
    const update = vi.spyOn(Hash.prototype, "update");
    try {
      machineProgramContent(program);
      expect(update.mock.calls.length).toBeGreaterThan(0);
      expect(update.mock.calls.length).toBeLessThan(32);
    } finally {
      update.mockRestore();
    }
  });

  it("should preserve UTF-8 text and JSON-escaped lone surrogates in the original byte stream", () => {
    const program = programFor([
      "🙂".repeat(65_536),
      "\ud800;\udc00",
      -0,
      NaN,
      new Set(["\0", "é汉"]),
    ]);
    const update = vi.spyOn(Hash.prototype, "update");
    const bytes = () =>
      Buffer.concat(
        update.mock.calls.map(([value]) => {
          if (typeof value !== "string") throw new Error("Expected the walker's UTF-8 text update");
          return Buffer.from(value, "utf8");
        }),
      );
    try {
      legacyObservation([program]);
      const original = bytes();
      update.mockClear();
      machineProgramContent(program);
      expect(bytes()).toEqual(original);
    } finally {
      update.mockRestore();
    }
  });
});

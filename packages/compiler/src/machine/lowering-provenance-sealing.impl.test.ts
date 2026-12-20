import { describe, expect, it } from "vitest";
import {
  createImmutableMap,
  createImmutableRecord,
  enableSealedDataIntegrityForTests,
  isSealedData,
} from "../internal/sealed-data.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageBinder, StorageInventory } from "../storage/storage-types.js";
import { selectTargetProfile } from "../target/profile.js";
import type { TargetProfile } from "../target/profile.js";
import { createLoweringProducer, machineProgramContent } from "./lowering-provenance.js";
import type { MachineContentObservation } from "./lowering-provenance.js";
import type { MachineProgram } from "./machine-types.js";

/** Match both actual evidence owners: a digest alone never establishes object membership. */
function sameContent(left: MachineContentObservation, right: MachineContentObservation) {
  return (
    left.fingerprint === right.fingerprint &&
    left.references.length === right.references.length &&
    left.references.every((value, index) => value === right.references[index])
  );
}

/** Retain the real shared profile rather than registering or manufacturing its borrowed facts. */
function selectedProfile(): TargetProfile {
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing test target");
  return selected.profile;
}

/** Give arbitrary internal data a typed machine owner without copying that data or using casts. */
function machine(payload: unknown): MachineProgram {
  return Object.assign(
    { functions: [], data: [], startup: { id: "startup", blocks: [] }, requiredStorage: [] },
    { payload },
  );
}

/** Isolate receipt/identity behavior; ordinary lowering and authority have separate real fixtures. */
function fixture(payload: object, profile = selectedProfile()) {
  const source: WholeProgram = {
    semantic: {
      main: { sourceId: "game.blend", span: { sourceId: "game.blend", start: 0, end: 1 } },
      globals: [],
      functions: [],
      assets: [],
      loadUnits: [],
      initializerOrder: [],
    },
    roots: [],
    callGraph: [],
    effects: [],
    lifetimes: [],
    reachableFunctions: [],
    reachableAssets: [],
    reachableLoadUnits: [],
  };
  const inventory: StorageInventory = { program: source, requests: [], results: [] };
  const binder: StorageBinder = { candidateRequestIds: [], helperCalls: [], discover: () => [] };
  const producer = createLoweringProducer(() => ({
    kind: "complete",
    program: machine(payload),
    binder,
    inventory,
    diagnostics: [],
  }));
  const input = Object.assign({ program: source, profile, logicalStorage: inventory }, { payload });
  const produced = producer.produce(input);
  if (produced.kind !== "complete") throw new Error(produced.reason);
  const symbolic = produced.program;
  const bound = { ...symbolic },
    layout = { ...symbolic };
  const capture = () => machineProgramContent(bound, layout, symbolic);
  const expected = capture();
  return {
    producer,
    symbolic,
    bound,
    layout,
    binder,
    inventory,
    profile,
    capture,
    expected,
    check: (related = true) =>
      producer.matches(
        symbolic,
        binder,
        inventory,
        profile,
        related
          ? { programs: [bound, layout], matches: (content) => sameContent(expected, content) }
          : undefined,
      ),
    checkProfile: (target: TargetProfile) => producer.matches(symbolic, binder, inventory, target),
  };
}

/** Construct the same shape twice without interning either record identity. */
function graph(value: number) {
  const leaf = createImmutableRecord({ value }).value;
  return { leaf, root: createImmutableRecord({ leaf }).value };
}

describe("identity-bound sealed projection cut-offs", () => {
  it("should stop the paired walk at a registered root but leave ordinary content reads full", () => {
    const data = graph(7);
    const current = fixture({ part: data.root });
    expect(current.check()).toBe(true);
    expect(current.expected.references).toContain(data.root);
    expect(current.expected.references).not.toContain(data.leaf);
    expect(machineProgramContent(current.bound, current.layout).references).toContain(data.leaf);
  });

  it.each([false, true])(
    "should reject same-content sealed replacement with related mode %s",
    (related) => {
      const original = graph(7);
      const holder = { part: original.root };
      const current = fixture(holder);
      expect(current.check(related)).toBe(true);
      holder.part = graph(7).root;
      const changed = current.capture();
      expect(changed.fingerprint).toBe(current.expected.fingerprint);
      expect(changed.references).toHaveLength(current.expected.references.length);
      expect(sameContent(changed, current.expected)).toBe(false);
      expect(current.check(related)).toBe(false);
      holder.part = original.root;
      expect(current.check(related)).toBe(true);
    },
  );

  it("should retain the identity of a child also reached outside a cut-off parent", () => {
    const original = graph(7);
    const holder = { alias: original.leaf, part: original.root };
    const current = fixture(holder);
    expect(current.expected.references).toContain(original.root);
    expect(current.expected.references).toContain(original.leaf);
    holder.alias = graph(7).leaf;
    const changed = current.capture();
    expect(changed.fingerprint).toBe(current.expected.fingerprint);
    expect(sameContent(changed, current.expected)).toBe(false);
    expect(current.check()).toBe(false);
  });

  it("should keep an unsealed Map fully walked and detect content-only changes and restoration", () => {
    const map = new Map([["value", 7]]);
    const current = fixture({ map });
    expect(current.expected.references).toContain(map);
    expect(isSealedData(map)).toBe(false);
    map.set("value", 9);
    const changed = current.capture();
    expect(changed.fingerprint).not.toBe(current.expected.fingerprint);
    expect(changed.references).toHaveLength(current.expected.references.length);
    changed.references.forEach((value, index) =>
      expect(value).toBe(current.expected.references[index]),
    );
    expect(current.check()).toBe(false);
    expect(current.check(false)).toBe(false);
    map.set("value", 7);
    expect(current.check()).toBe(true);
  });

  it("should leave unregistered frozen parents and their mutable borrowed children full", () => {
    const borrowed = { value: 7 };
    const parent = Object.freeze({ borrowed, own: graph(11).root });
    const current = fixture({ parent });
    expect(isSealedData(parent)).toBe(false);
    expect(current.expected.references).toContain(parent);
    expect(current.expected.references).toContain(borrowed);
    borrowed.value = 9;
    expect(current.check()).toBe(false);
    borrowed.value = 7;
    expect(current.check()).toBe(true);
  });

  it("should keep every intended root on or above a borrowed cycle fully observed", () => {
    const cycle: { next?: object; value: number } = { value: 7 };
    cycle.next = cycle;
    const ancestor = createImmutableRecord({ cycle });
    const current = fixture({ ancestor: ancestor.value });
    expect(ancestor.sealed).toBe(false);
    expect(current.expected.references).toContain(ancestor.value);
    expect(current.expected.references).toContain(cycle);
    cycle.value = 9;
    expect(current.check()).toBe(false);
  });

  it("should retain a borrowed profile sink in the paired receipt and detect its actual mutation", () => {
    const base = selectedProfile();
    const sink = { ...base.interrupts.sinks[0]! };
    const profile = { ...base, interrupts: { ...base.interrupts, sinks: [sink] } };
    const current = fixture({ route: { sink } }, profile);
    expect(isSealedData(sink)).toBe(false);
    expect(current.expected.references).toContain(sink);
    expect(current.check()).toBe(true);
    const original = sink.capability;
    sink.capability += ".changed";
    expect(current.check()).toBe(false);
    expect(current.check(false)).toBe(false);
    sink.capability = original;
    expect(current.check()).toBe(true);
  });

  it("should never cut off fingerprint-only profile comparisons, even for independently sealed members", () => {
    const base = selectedProfile();
    const original = createImmutableRecord({ ...base.serializer, extra: 7 }).value;
    const same = createImmutableRecord({ ...base.serializer, extra: 7 }).value;
    const different = createImmutableRecord({ ...base.serializer, extra: 9 }).value;
    const current = fixture({}, { ...base, serializer: original });
    expect(isSealedData(original)).toBe(true);
    expect(isSealedData(same)).toBe(true);
    expect(isSealedData(different)).toBe(true);
    expect(current.checkProfile({ ...base, serializer: same })).toBe(true);
    expect(current.checkProfile({ ...base, serializer: different })).toBe(false);
  });

  it.each(["content", "identity"] as const)(
    "should recheck native Map bypass %s against the registration baseline on every receipt check",
    (changed) => {
      const restore = enableSealedDataIntegrityForTests();
      try {
        const original = createImmutableRecord({ value: 7 }).value;
        const map = createImmutableMap([["value", original]]).value;
        const current = fixture({ map });
        expect(current.check()).toBe(true);
        expect(current.check()).toBe(true);
        const replacement = createImmutableRecord({ value: changed === "content" ? 9 : 7 }).value;
        Map.prototype.set.call(map, "value", replacement);
        expect(current.check()).toBe(false);
        expect(current.check(false)).toBe(false);
        Map.prototype.set.call(map, "value", original);
        expect(current.check()).toBe(true);
      } finally {
        restore();
      }
    },
  );
});

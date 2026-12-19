import { describe, expect, it, vi } from "vitest";
import { createLoweringProducer, machineProgramContent } from "./lowering-provenance.js";
import type { MachineContentObservation, RelatedMachineCheck } from "./lowering-provenance.js";
import type { MachineProgram } from "./machine-types.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageBinder, StorageInventory } from "../storage/storage-types.js";
import { selectTargetProfile } from "../target/profile.js";

/** Arbitrary internal data belongs to the test's machine root, without a type cast. */
function machine(payload: unknown): MachineProgram {
  return Object.assign(
    { functions: [], data: [], startup: { id: "startup", blocks: [] }, requiredStorage: [] },
    { payload },
  );
}

/** Use the same digest, length and strict reference comparison as both evidence owners. */
function sameObservation(left: MachineContentObservation, right: MachineContentObservation) {
  return (
    left.fingerprint === right.fingerprint &&
    left.references.length === right.references.length &&
    left.references.every((reference, index) => reference === right.references[index])
  );
}

/** Exercise producer authority with typed data; source lowering itself is not this fixture's task. */
function relatedFixture() {
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing test target");
  const profile = selected.profile;
  const source: WholeProgram = {
    semantic: {
      main: { sourceId: "game.blend", span: { sourceId: "game.blend", start: 0, end: 1 } },
      globals: [],
      functions: [],
      loadUnits: [],
      assets: [],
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
  const binder: StorageBinder = {
    candidateRequestIds: [],
    helperCalls: [],
    discover: () => [],
  };
  const receiptOnly = { nested: { value: 7 } };
  const boundOnly = { nested: { value: 11 } };
  const layoutOnly = { nested: { value: 13 } };
  const input = Object.assign(
    { program: source, profile, logicalStorage: inventory },
    {
      receiptOnly,
      padding: "marker".repeat(20_000),
    },
  );
  const implementation = () => ({
    kind: "complete" as const,
    inventory,
    binder,
    program: machine(undefined),
    diagnostics: [],
  });
  const producer = createLoweringProducer(implementation);
  const produced = producer.produce(input);
  if (produced.kind !== "complete") throw new Error(produced.reason);
  const symbolic = produced.program;
  const bound = Object.assign({ ...symbolic, cycleSource: source }, { payload: boundOnly });
  const layout = Object.assign({ ...symbolic, cycleSource: source }, { payload: layoutOnly });
  const expected = machineProgramContent(bound, layout, symbolic);
  const related: RelatedMachineCheck = {
    programs: [bound, layout],
    matches: (current) => sameObservation(expected, current),
  };
  const check = () => producer.matches(symbolic, binder, inventory, profile, related);
  const receiptView = machineProgramContent(machine([input, inventory, binder, symbolic]));
  for (const reference of [boundOnly, boundOnly.nested, layoutOnly, layoutOnly.nested])
    expect(receiptView.references).not.toContain(reference);
  expect(machineProgramContent(bound, layout).references).not.toContain(receiptOnly);
  expect(machineProgramContent(bound).references).not.toContain(layoutOnly);
  expect(machineProgramContent(layout).references).not.toContain(boundOnly);
  expect(producer.matches(symbolic, binder, inventory, profile)).toBe(true);
  expect(check()).toBe(true);
  return {
    producer,
    implementation,
    input,
    inventory,
    binder,
    profile,
    symbolic,
    bound,
    layout,
    receiptOnly,
    boundOnly,
    layoutOnly,
    expected,
    related,
    check,
  };
}

describe("related machine and original lowering observations", () => {
  it("should capture exactly the same stream and identities as a separate owner observation", () => {
    const fixture = relatedFixture();
    let captured: MachineContentObservation | undefined;
    expect(
      fixture.producer.matches(
        fixture.symbolic,
        fixture.binder,
        fixture.inventory,
        fixture.profile,
        {
          programs: [fixture.bound, fixture.layout],
          matches: (content) => {
            captured = content;
            return true;
          },
        },
      ),
    ).toBe(true);
    if (captured === undefined) throw new Error("Missing authenticated capture");
    expect(sameObservation(fixture.expected, captured)).toBe(true);
    expect(Object.isFrozen(captured.references)).toBe(true);
  });

  it("should freeze complete reference membership once without a separate prefix snapshot", () => {
    const fixture = relatedFixture();
    const freeze = vi.spyOn(Object, "freeze");
    try {
      const accepted = fixture.check();
      const memberships = freeze.mock.calls
        .map(([value]) => value)
        .filter((value) => Array.isArray(value) && value.includes(fixture.receiptOnly));
      expect(accepted).toBe(true);
      expect(memberships).toHaveLength(1);
    } finally {
      freeze.mockRestore();
    }
  });

  it.each(["bound", "layout", "receipt"] as const)(
    "should reject a nested change confined to the %s side and accept its restoration",
    (side) => {
      const fixture = relatedFixture();
      const node =
        side === "bound"
          ? fixture.boundOnly
          : side === "layout"
            ? fixture.layoutOnly
            : fixture.receiptOnly;
      const original = node.nested.value;
      const machineBefore = machineProgramContent(fixture.bound, fixture.layout);
      expect(Object.isFrozen(node.nested)).toBe(false);
      expect(Reflect.set(node.nested, "value", 29)).toBe(true);
      expect(node.nested.value).toBe(29);
      expect(fixture.check()).toBe(false);
      expect(
        fixture.producer.matches(
          fixture.symbolic,
          fixture.binder,
          fixture.inventory,
          fixture.profile,
        ),
      ).toBe(side !== "receipt");
      if (side === "receipt")
        expect(machineProgramContent(fixture.bound, fixture.layout)).toEqual(machineBefore);
      expect(Reflect.set(node.nested, "value", original)).toBe(true);
      expect(fixture.check()).toBe(true);
    },
  );

  it.each(["bound", "layout", "receipt"] as const)(
    "should reject same-shape identity replacement confined to the %s side",
    (side) => {
      const fixture = relatedFixture();
      const node =
        side === "bound"
          ? fixture.boundOnly
          : side === "layout"
            ? fixture.layoutOnly
            : fixture.receiptOnly;
      const original = node.nested;
      const replacement = { ...original };
      expect(Object.isFrozen(node)).toBe(false);
      expect(Reflect.set(node, "nested", replacement)).toBe(true);
      const current = machineProgramContent(fixture.bound, fixture.layout, fixture.symbolic);
      expect(current.fingerprint).toBe(fixture.expected.fingerprint);
      expect(current.references).toHaveLength(fixture.expected.references.length);
      expect(sameObservation(current, fixture.expected)).toBe(false);
      expect(fixture.check()).toBe(false);
      expect(Reflect.set(node, "nested", original)).toBe(true);
      expect(fixture.check()).toBe(true);
    },
  );

  it("should not rebase the original receipt onto a later capture", () => {
    const fixture = relatedFixture();
    fixture.receiptOnly.nested.value = 31;
    const later = machineProgramContent(fixture.bound, fixture.layout, fixture.symbolic);
    expect(
      fixture.producer.matches(
        fixture.symbolic,
        fixture.binder,
        fixture.inventory,
        fixture.profile,
        {
          programs: [fixture.bound, fixture.layout],
          matches: (current) => sameObservation(later, current),
        },
      ),
    ).toBe(false);
  });

  it("should not let the additional owner waive an invalid original receipt", () => {
    const fixture = relatedFixture();
    const matches = vi.fn(() => true);
    fixture.receiptOnly.nested.value = 37;
    expect(
      fixture.producer.matches(
        fixture.symbolic,
        fixture.binder,
        fixture.inventory,
        fixture.profile,
        { programs: [fixture.bound, fixture.layout], matches },
      ),
    ).toBe(false);
    expect(matches).not.toHaveBeenCalled();
  });

  it("should retain factory authority, binder, inventory and profile checks", () => {
    const fixture = relatedFixture();
    const other = createLoweringProducer(fixture.implementation);
    expect(
      other.matches(
        fixture.symbolic,
        fixture.binder,
        fixture.inventory,
        fixture.profile,
        fixture.related,
      ),
    ).toBe(false);
    expect(
      fixture.producer.matches(
        fixture.symbolic,
        { ...fixture.binder },
        fixture.inventory,
        fixture.profile,
        fixture.related,
      ),
    ).toBe(false);
    expect(
      fixture.producer.matches(
        fixture.symbolic,
        fixture.binder,
        { ...fixture.inventory, program: { ...fixture.inventory.program } },
        fixture.profile,
        fixture.related,
      ),
    ).toBe(false);
    expect(
      fixture.producer.matches(
        fixture.symbolic,
        fixture.binder,
        fixture.inventory,
        {
          ...fixture.profile,
          storage: {
            ...fixture.profile.storage,
            hardwareStackReserve: (fixture.profile.storage.hardwareStackReserve ?? 0) + 1,
          },
        },
        fixture.related,
      ),
    ).toBe(false);
  });

  it("should retain false-on-error behavior for the additional machine graph", () => {
    const fixture = relatedFixture();
    expect(Reflect.set(fixture.bound, "payload", Symbol("unsupported"))).toBe(true);
    expect(fixture.check()).toBe(false);
  });
});

import { Hash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createLoweringProducer } from "./lowering-provenance.js";
import {
  VOID,
  selectedProfile,
  semanticBlock,
  semanticFunction,
  wholeProgramFor,
} from "./lowering-test-support.js";
import { inventoryStorage } from "../storage/inventory.js";
import type { StorageBinder } from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";

/** Exercise the real receipt checker without unrelated machine selection or placement work. */
function profileFixture() {
  const profile = selectedProfile();
  const source = wholeProgramFor([
    semanticFunction(1, "main", [], VOID, [
      semanticBlock("entry", [], { kind: "return", value: null }),
    ]),
  ]);
  const inventory = inventoryStorage(source);
  const binder: StorageBinder = {
    candidateRequestIds: [],
    helperCalls: [],
    discover: () => [],
  };
  const producer = createLoweringProducer(() => ({
    kind: "complete",
    inventory,
    binder,
    program: {
      functions: [],
      data: [],
      startup: { id: "startup", blocks: [] },
      requiredStorage: [],
    },
    diagnostics: [],
  }));
  const produced = producer.produce({ program: source, profile, logicalStorage: inventory });
  if (produced.kind !== "complete") throw new Error(produced.reason);
  return {
    profile,
    check: (target: TargetProfile) => producer.matches(produced.program, binder, inventory, target),
  };
}

describe("profile member identity before full content comparison", () => {
  it.each(["cpu", "machine", "serializer", "packager", "interrupts"] as const)(
    "should avoid observing identical %s members but still fully compare a same-content clone",
    (member) => {
      const fixture = profileFixture();
      const update = vi.spyOn(Hash.prototype, "update");
      try {
        expect(fixture.check({ ...fixture.profile })).toBe(true);
        const sharedUpdates = update.mock.calls.length;
        update.mockClear();
        expect(
          fixture.check({ ...fixture.profile, [member]: { ...fixture.profile[member] } }),
        ).toBe(true);
        expect(update.mock.calls.length).toBeGreaterThan(sharedUpdates);
      } finally {
        update.mockRestore();
      }
    },
  );

  it.each(["cpu", "machine", "serializer", "packager", "interrupts"] as const)(
    "should reject different %s content even when its replacement root is frozen",
    (member) => {
      const fixture = profileFixture();
      const replacement = Object.freeze({
        ...fixture.profile[member],
        unexpectedProfileMember: true,
      });
      expect(fixture.check({ ...fixture.profile, [member]: replacement })).toBe(false);
    },
  );

  it("should retain the profile identity, resource budget and allowed zero-page derivation checks", () => {
    const fixture = profileFixture();
    expect(fixture.check(fixture.profile)).toBe(true);
    expect(
      fixture.check({
        ...fixture.profile,
        storage: {
          ...fixture.profile.storage,
          hardwareStackReserve: (fixture.profile.storage.hardwareStackReserve ?? 0) + 1,
        },
      }),
    ).toBe(false);
    expect(
      fixture.check({
        ...fixture.profile,
        storage: { ...fixture.profile.storage, zeroPage: [] },
      }),
    ).toBe(false);
  });
});

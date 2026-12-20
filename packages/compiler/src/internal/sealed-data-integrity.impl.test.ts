import { describe, expect, it } from "vitest";
import {
  canCutOffSealedData,
  createImmutableMap,
  createImmutableRecord,
  createImmutableSet,
  enableSealedDataIntegrityForTests,
} from "./sealed-data.js";
import "../machine/lowering-provenance.js";

describe("test-only sealed projection integrity", () => {
  it("should fully check a cut-off Map at every check, not reuse an earlier successful check", () => {
    const restore = enableSealedDataIntegrityForTests();
    try {
      const map = createImmutableMap([["value", 7]]).value;
      expect(canCutOffSealedData(map)).toBe(true);
      expect(canCutOffSealedData(map)).toBe(true);
      Map.prototype.set.call(map, "value", 9);
      expect(() => canCutOffSealedData(map)).toThrow(/integrity/);
      Map.prototype.set.call(map, "value", 7);
      expect(canCutOffSealedData(map)).toBe(true);
    } finally {
      restore();
    }
  });

  it("should detect same-content identity replacement even when its full digest is unchanged", () => {
    const restore = enableSealedDataIntegrityForTests();
    try {
      const original = createImmutableRecord({ value: 7 }).value;
      const map = createImmutableMap([["value", original]]).value;
      expect(canCutOffSealedData(map)).toBe(true);
      const replacement = createImmutableRecord({ value: 7 }).value;
      Map.prototype.set.call(map, "value", replacement);
      expect(() => canCutOffSealedData(map)).toThrow(/integrity/);
    } finally {
      restore();
    }
  });

  it("should detect a native Set bypass beneath a registered parent", () => {
    const restore = enableSealedDataIntegrityForTests();
    try {
      const set = createImmutableSet([7]).value;
      const parent = createImmutableRecord({ set }).value;
      expect(canCutOffSealedData(parent)).toBe(true);
      Set.prototype.add.call(set, 9);
      expect(() => canCutOffSealedData(parent)).toThrow(/integrity/);
    } finally {
      restore();
    }
  });

  it("should never mistake an unregistered frozen replacement for a registered object", () => {
    const original = createImmutableRecord({ value: 7 }).value;
    expect(canCutOffSealedData(original)).toBe(true);
    expect(canCutOffSealedData(Object.freeze({ ...original }))).toBe(false);
  });
});

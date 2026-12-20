import { describe, expect, it } from "vitest";
import {
  assertSealedDataRegistrationForTests,
  enableSealedDataObservationTrackingForTests,
} from "./sealed-data.js";
import { machineProgramContent } from "../machine/lowering-provenance.js";

/** Observe test data through the real walker, not a synthetic registry write. */
function observe(payload: object): void {
  machineProgramContent(
    Object.assign(
      { functions: [], data: [], startup: { id: "startup", blocks: [] }, requiredStorage: [] },
      { payload },
    ),
  );
}

describe("opt-in first-observation tracking", () => {
  it("should not retain consumer observations by default in a test process", () => {
    const borrowed = { value: 7 };
    observe(borrowed);
    expect(() => assertSealedDataRegistrationForTests(borrowed)).toThrow(/not constructed/);
  });

  it("should leave failed observations untracked when tracking is disabled", () => {
    const borrowed = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => 7,
    });
    expect(() => observe(borrowed)).toThrow(/data properties/);
    expect(() => assertSealedDataRegistrationForTests(borrowed)).toThrow(/not constructed/);
  });

  it("should stop tracking new observations after restoring the test scope", () => {
    const borrowed = { value: 7 };
    const restore = enableSealedDataObservationTrackingForTests();
    try {
      observe(borrowed);
      expect(() => assertSealedDataRegistrationForTests(borrowed)).toThrow(/already observed/);
    } finally {
      restore();
    }
    observe(borrowed);
    expect(() => assertSealedDataRegistrationForTests(borrowed)).toThrow(/not constructed/);
  });

  it("should restore the enclosing temporal scope after a nested scope", () => {
    const outer = { value: 7 };
    const inner = { value: 9 };
    const restore = enableSealedDataObservationTrackingForTests();
    try {
      observe(outer);
      const restoreInner = enableSealedDataObservationTrackingForTests();
      try {
        observe(inner);
        expect(() => assertSealedDataRegistrationForTests(inner)).toThrow(/already observed/);
      } finally {
        restoreInner();
      }
      expect(() => assertSealedDataRegistrationForTests(outer)).toThrow(/already observed/);
      expect(() => assertSealedDataRegistrationForTests(inner)).toThrow(/not constructed/);
    } finally {
      restore();
    }
  });

  it("should track visited objects even when an opted-in observation fails", () => {
    const borrowed = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => 7,
    });
    const restore = enableSealedDataObservationTrackingForTests();
    try {
      expect(() => observe(borrowed)).toThrow(/data properties/);
      expect(() => assertSealedDataRegistrationForTests(borrowed)).toThrow(/already observed/);
    } finally {
      restore();
    }
  });
});

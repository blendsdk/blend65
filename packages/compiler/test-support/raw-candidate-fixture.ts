import { vi } from "vitest";
import { effectFixture } from "./size-observer-effects-fixture.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
} from "../src/services/size-selection.js";
import { deriveOptimizationFacts } from "../src/machine/optimization-facts.js";
import * as observers from "../src/services/size-observers.js";
import type { FinalObserverInput } from "../src/services/size-observers.js";

/**
 * Capture the real input to the whole observer after the ordinary size recipe closes.
 * The real observer still runs; this supplies neither a proof nor a replacement result.
 * @param source Complete source shared by the independent reference and candidate.
 * @returns The genuine observer input and the actual recipe-closure result.
 * @example const { input, result } = rawCandidateFixture(source);
 */
export function rawCandidateFixture(source: string) {
  const seed = effectFixture(source, "size", false, "original");
  const optimizationFacts = deriveOptimizationFacts({ checked: seed.checked, mode: "size" });
  const storage = closeCanonicalStorage(seed.checked, optimizationFacts);
  if (storage.kind !== "complete") throw new Error("Missing actual size reference storage");
  const reference = closeCanonicalReference(storage.value);
  if (reference.kind !== "feasible") throw new Error("Missing actual size reference layout");
  const plan = [...sizeSelectionPlans({ checked: seed.checked })].find(
    (plan) =>
      plan.nonLoopBundle === "closed" &&
      plan.loopPolicy === "original" &&
      plan.startupPolicy === "full",
  );
  if (!plan) throw new Error("Missing ordinary full-entry recipe");
  const observe = observers.validateSizeObservers;
  let input: FinalObserverInput | undefined;
  const spy = vi.spyOn(observers, "validateSizeObservers").mockImplementation((actual) => {
    input = actual;
    return observe(actual);
  });
  try {
    const result = closeSizeCandidate({
      checked: seed.checked,
      reference,
      plan,
      optimizationFacts,
    });
    if (!input) throw new Error(`Recipe did not reach its observer: ${result.kind}`);
    return { input, result };
  } finally {
    spy.mockRestore();
  }
}

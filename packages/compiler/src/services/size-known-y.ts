import { closeSizeCandidate } from "./size-selection.js";
import type { SizeCandidateInput, SizeCandidateResult } from "./size-selection.js";

/** Candidate identity suffix for a winner rebuilt with known-Y reuse. */
export const KNOWN_Y_SUFFIX = "known-y";

/**
 * Rebuild one selected size candidate with known-Y reuse switched on.
 *
 * Reusing a Y index across blocks is only proved when the whole final program
 * is checked again, so it is never applied to the proof reference or to the
 * ordinary candidate search: there, a Y value carried from one compared window
 * into the next would make proved windows look unsafe. Instead the winner is
 * rebuilt once through the real lowering, storage, layout and every observer
 * against the unchanged reference. The caller ranks a completed rebuild as an
 * ordinary entrant, unless it is the same build as its seed.
 * @param input Exact construction that produced the selected candidate.
 * @returns The rebuilt candidate or its refusal; null when the input already reuses Y
 *   or has no optimization facts to extend.
 * @example const sibling = tryKnownYCandidate(winnerInput);
 */
export function tryKnownYCandidate(input: SizeCandidateInput): SizeCandidateResult | null {
  const facts = input.optimizationFacts;
  if (facts === undefined || facts.knownYIndex === true) return null;
  return closeSizeCandidate({
    ...input,
    plan: Object.freeze({ ...input.plan, id: `${input.plan.id}:${KNOWN_Y_SUFFIX}` }),
    optimizationFacts: Object.freeze({ ...facts, knownYIndex: true as const }),
  });
}

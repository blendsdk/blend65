import type { SemanticOperation } from "../src/semantic/operations.js";
import { validateResidualEffects as checkResidualEffects } from "../src/services/size-observer-effects.js";
import { provedFillRegions } from "../src/services/size-observer-fill-events.js";
import {
  finalPrivacy,
  protectedWriteFailure as checkProtectedWrites,
} from "../src/services/size-observer-protected-writes.js";
import { failure } from "../src/services/size-observer-raw-layout.js";
import type {
  ResidualEffectsResult,
  ResidualFailure,
} from "../src/services/size-observer-raw-layout.js";
import type { FinalObserverInput } from "../src/services/size-observers.js";

/**
 * The residual-effects check as the final observer runs it: the candidate's
 * fills are proved first, and a refused fill proof refuses the candidate.
 * @param input Checked source with its reference and candidate.
 * @returns The residual-effects verdict, or the fill proof's refusal.
 * @example expect(validateResidualEffects(input).kind).toBe("complete");
 */
export function validateResidualEffects(input: FinalObserverInput): ResidualEffectsResult {
  const fills = provedFillRegions(input, finalPrivacy(input, input.candidate.shared));
  if ("kind" in fills) return failure("rejected", fills.detail, fills.site);
  return checkResidualEffects(input, fills);
}

/**
 * The protected-write comparison as the final observer runs it, with the
 * candidate's fills proved first.
 * @param input Checked source with its reference and candidate.
 * @param unknownReads Accesses whose address is not proved in range.
 * @returns A rejection, the fill proof's refusal, or null when the proof closes.
 * @example expect(protectedWriteFailure(input, reads)).toBeNull();
 */
export function protectedWriteFailure(
  input: FinalObserverInput,
  unknownReads: ReadonlySet<SemanticOperation>,
): ResidualFailure | null {
  const fills = provedFillRegions(input, finalPrivacy(input, input.candidate.shared));
  if ("kind" in fills) return failure("rejected", fills.detail, fills.site);
  return checkProtectedWrites(input, unknownReads, fills);
}

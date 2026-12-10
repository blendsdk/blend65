import { actorPublicationShape } from "../machine/actor-publication-shape.js";
import { suffixSpriteReservation } from "./shared-storage.js";
import {
  closeSizeCandidate,
  trySuffixSpriteCandidate,
  validateApplicationCandidateStartup,
} from "./size-selection.js";
import type {
  ClosedSizeCandidate,
  SizeCandidateInput,
  SizeCandidateResult,
} from "./size-selection.js";

/** Reclose the actual saved-guard incumbent with one optional actor body and its layout sibling. */
export function tryActorPublicationCandidates(
  base: ClosedSizeCandidate,
  checked: SizeCandidateInput["checked"],
  reference: SizeCandidateInput["reference"],
  optimizationFacts: NonNullable<SizeCandidateInput["optimizationFacts"]>,
): readonly SizeCandidateResult[] {
  if (
    base.plan.sourceFacts.inputGuardFunctions === undefined ||
    !base.observers.originalSpriteLayout
  )
    return [];
  const source = checked.program.semantic.functions.find(
    (fn) => actorPublicationShape(base.pipeline.program, fn) !== undefined,
  );
  if (source === undefined) return [];
  const input: SizeCandidateInput = {
    checked,
    reference,
    optimizationFacts,
    plan: Object.freeze({
      ...base.plan,
      id: `${base.plan.id.replace(/:sprite-before-suffix$/u, "")}:direct-actor-publication`,
      sourceFacts: Object.freeze({ ...base.plan.sourceFacts, actorPublication: source }),
    }),
  };
  const ordinary = validateApplicationCandidateStartup(base.shared, closeSizeCandidate(input));
  if (ordinary.kind !== "complete" || !ordinary.value.observers.originalSpriteLayout)
    return [ordinary];
  const suffix = suffixSpriteReservation(ordinary.value.shared.layout, checked.profile);
  if (suffix === undefined) return [ordinary];
  return [
    ordinary,
    validateApplicationCandidateStartup(
      base.shared,
      trySuffixSpriteCandidate(input, ordinary.value, suffix.reservation, suffix.suffixId),
    ),
  ];
}

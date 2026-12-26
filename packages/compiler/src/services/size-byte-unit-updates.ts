import { isDeepStrictEqual } from "node:util";
import { byteUnitContinuationsClose, selectByteUnitUpdates } from "../machine/byte-unit-updates.js";
import { isPalKernalPrg } from "../target/profile.js";
import { suffixSpriteReservation } from "./shared-storage.js";
import { admittedRawRam, lentZeroPage } from "./size-observer-raw-layout.js";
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

/** Reclose the actual actor winner and price its unchanged and earlier art placements. */
export function tryByteUnitUpdateCandidates(
  base: ClosedSizeCandidate,
  checked: SizeCandidateInput["checked"],
  reference: SizeCandidateInput["reference"],
  optimizationFacts: NonNullable<SizeCandidateInput["optimizationFacts"]>,
): readonly SizeCandidateResult[] {
  if (
    base.plan.sourceFacts.actorPublication === undefined ||
    !isPalKernalPrg(checked.profile) ||
    !base.observers.originalSpriteLayout
  )
    return [];
  const original = base.pipeline.lowered.program;
  // Lowering's program, where zero-page bytes already have their addresses.
  const updates = selectByteUnitUpdates(
    base.pipeline.program,
    original.functions,
    checked.profile.cpu,
  );
  if (updates.sites.length === 0) return [];
  const owners = new Set(updates.sites.map(({ operand }) => operand));
  const input: SizeCandidateInput = {
    checked,
    reference,
    optimizationFacts,
    plan: Object.freeze({
      ...base.plan,
      id: `${base.plan.id.replace(/:sprite-before-suffix$/u, "")}:byte-unit-updates`,
      sourceFacts: Object.freeze({ ...base.plan.sourceFacts, byteUnitUpdates: true }),
    }),
  };
  /** Recheck the exact symbolic changes, resolved RAM, and final machine continuation. */
  const validate = (trial: SizeCandidateResult): SizeCandidateResult => {
    const result = validateApplicationCandidateStartup(base.shared, trial);
    if (result.kind !== "complete") return result;
    const { plan, pipeline, shared } = result.value;
    // Every owner is a plain module byte; it must also be placed in ordinary
    // RAM above the stock screen or in the lent zero page.
    const ramIsOrdinary = [base.shared, shared].every(({ layout }) =>
      [...owners].every((id) =>
        layout.intervals.some(
          (interval) =>
            interval.id === id &&
            interval.kind === "bss" &&
            interval.start === interval.end &&
            ((interval.start >= checked.profile.machine.spritePointerBase + 8 &&
              admittedRawRam(interval)) ||
              lentZeroPage(checked.profile.storage.zeroPage, interval)),
        ),
      ),
    );
    if (
      result.value.observers.originalSpriteLayout &&
      isDeepStrictEqual(pipeline.lowered.program.functions, updates.functions) &&
      isDeepStrictEqual(pipeline.lowered.program.requiredStorage, original.requiredStorage) &&
      ramIsOrdinary &&
      byteUnitContinuationsClose(shared.layout.program, updates.sites)
    )
      return result;
    return Object.freeze({
      kind: "rejected",
      plan,
      rejectionKind: "semantics",
      reason: "Byte unit updates lack the exact ordinary-RAM and machine continuation proof",
      source: checked.program.semantic.main.span,
      objectId: null,
    });
  };
  const ordinary = validate(closeSizeCandidate(input));
  if (ordinary.kind !== "complete") return [ordinary];
  const suffix = suffixSpriteReservation(ordinary.value.shared.layout, checked.profile);
  if (suffix === undefined) return [ordinary];
  return [
    ordinary,
    validate(trySuffixSpriteCandidate(input, ordinary.value, suffix.reservation, suffix.suffixId)),
  ];
}

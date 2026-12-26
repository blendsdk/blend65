import { isDeepStrictEqual } from "node:util";
import { serializeAcme } from "../src/artifacts/acme-serializer.js";
import { actorPublicationShape } from "../src/machine/actor-publication-shape.js";
import { deriveOptimizationFacts } from "../src/machine/optimization-facts.js";
import { inputGuardShape } from "../src/machine/input-guard-shape.js";
import { deriveFixedLoopFacts } from "../src/semantic/fixed-loop-facts.js";
import {
  heldRawRows,
  orderedScreenFills,
  rawOrdinalRows,
} from "../src/semantic/ordered-raw-writes.js";
import type { TargetProfile } from "../src/target/profile.js";
import { suffixSpriteReservation } from "../src/services/shared-storage.js";
import { tryByteUnitUpdateCandidates } from "../src/services/size-byte-unit-updates.js";
import { tryFrameDeliveryCandidates } from "../src/services/size-frame-delivery.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
  trySuffixSpriteCandidate,
} from "../src/services/size-selection.js";
import type { SizeCandidateResult } from "../src/services/size-selection.js";
import { effectFixture } from "./size-observer-effects-fixture.js";

/** Unwrap the actual closure; a missing contender must fail before cost comparison. */
function complete(result: SizeCandidateResult) {
  if (result.kind !== "complete") throw new Error(JSON.stringify(result));
  return result.value;
}

/** Provide the real serialized candidate and placement costs for independent assembly. */
function serializedFixture(candidate: ReturnType<typeof complete>, profile: TargetProfile) {
  const { layout, certificate } = candidate.shared;
  const serialized = serializeAcme({ layout, certificate: certificate.certificate, profile });
  if (serialized.kind !== "complete") throw new Error(serialized.diagnostic);
  const fill = layout.intervals
    .filter(({ kind }) => kind === "fill")
    .reduce((total, { start, end }) => total + end - start + 1, 0);
  return { asm: serialized.source, programBytes: candidate.cost.programBytes, fill };
}

/**
 * Close real alternatives for one room source. Production publishes only the
 * winner, so the integration test uses these assemblies to reconcile loser costs.
 * @param room The unchanged room module supplied by the integration test.
 * @returns Ten closed assemblies, with no tool invocation or publication.
 */
export function spriteSuffixCostFixture(room: string) {
  // The existing in-memory fixture expects Game; that name does not change the workload.
  const { checked } = effectFixture(room.replace(/^module Room;/mu, "module Game;"));
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const canonical = closeCanonicalStorage(checked, facts);
  if (canonical.kind !== "complete") throw new Error("Missing canonical storage");
  const reference = closeCanonicalReference(canonical.value);
  if (reference.kind !== "feasible") throw new Error("Missing canonical layout");
  const optimizationFacts = {
    ...facts,
    deadHomes: reference.checked.deadHomes,
    unreadBytes: reference.checked.unreadBytes ?? new Set<string>(),
  };
  const base = sizeSelectionPlans({ checked }).find(
    (plan) =>
      plan.nonLoopBundle === "direct" &&
      plan.loopPolicy === "original" &&
      plan.startupPolicy === "full",
  );
  if (base === undefined) throw new Error("Missing Direct full-entry recipe");
  const loops = deriveFixedLoopFacts(checked.program, checked.loopNesting, true);
  const sourceFacts = {
    ...base.sourceFacts,
    omitDeadRestore: true as const,
    spriteCoordinates: true as const,
    spritePointers: true as const,
    rawOrdinalRows: rawOrdinalRows(loops),
    orderedScreenFills: orderedScreenFills(checked.program, loops),
  };
  const input = {
    checked,
    reference,
    optimizationFacts,
    plan: { ...base, id: "absolute", sourceFacts },
  };
  const absolute = complete(closeSizeCandidate(input));
  const suffix = suffixSpriteReservation(absolute.shared.layout, checked.profile);
  if (suffix === undefined) throw new Error("Missing earlier sprite reservation");
  const pointersInput = {
    ...input,
    plan: {
      ...input.plan,
      id: "pointers",
      sourceFacts: { ...sourceFacts, orderedScreenFillUsesPointers: true as const },
    },
  };
  const pointers = complete(closeSizeCandidate(pointersInput));
  const earlierAbsolute = complete(
    trySuffixSpriteCandidate(input, absolute, suffix.reservation, suffix.suffixId),
  );
  const earlierPointers = complete(
    trySuffixSpriteCandidate(pointersInput, pointers, suffix.reservation, suffix.suffixId),
  );
  // Price this specific recipe directly, without using the public winner selector.
  const playFrame = checked.program.semantic.functions.find(
    ({ name }) => name === "Game.playFrame",
  );
  if (playFrame === undefined) throw new Error("Missing Room frame update");
  const comparisonInput = {
    ...pointersInput,
    plan: {
      ...pointersInput.plan,
      id: "pointers-comparison-tail",
      sourceFacts: { ...pointersInput.plan.sourceFacts, comparisonTailReturns: [playFrame] },
    },
  };
  const comparison = complete(closeSizeCandidate(comparisonInput));
  const comparisonSuffix = suffixSpriteReservation(comparison.shared.layout, checked.profile);
  if (comparisonSuffix === undefined) throw new Error("Missing comparison-tail sprite reservation");
  const earlierComparison = complete(
    trySuffixSpriteCandidate(
      comparisonInput,
      comparison,
      comparisonSuffix.reservation,
      comparisonSuffix.suffixId,
    ),
  );
  const rowsInput = {
    ...comparisonInput,
    plan: {
      ...comparisonInput.plan,
      id: "pointers-comparison-tail-held-rows",
      sourceFacts: {
        ...comparisonInput.plan.sourceFacts,
        heldRawRows: heldRawRows(sourceFacts.rawOrdinalRows),
      },
    },
  };
  const rows = complete(closeSizeCandidate(rowsInput));
  const rowSuffix = suffixSpriteReservation(rows.shared.layout, checked.profile);
  if (rowSuffix === undefined) throw new Error("Missing held-row sprite reservation");
  const earlierRows = complete(
    trySuffixSpriteCandidate(rowsInput, rows, rowSuffix.reservation, rowSuffix.suffixId),
  );
  const guardInput = {
    ...rowsInput,
    plan: {
      ...rowsInput.plan,
      id: "pointers-comparison-tail-held-rows-saved-input",
      sourceFacts: {
        ...rowsInput.plan.sourceFacts,
        inputGuardFunctions: checked.program.semantic.functions.filter(
          (fn) => inputGuardShape(fn) !== undefined,
        ),
      },
    },
  };
  const guards = complete(closeSizeCandidate(guardInput));
  const guardSuffix = suffixSpriteReservation(guards.shared.layout, checked.profile);
  if (guardSuffix === undefined) throw new Error("Missing saved-input sprite reservation");
  const earlierGuards = complete(
    trySuffixSpriteCandidate(guardInput, guards, guardSuffix.reservation, guardSuffix.suffixId),
  );
  const actorPublication = checked.program.semantic.functions.find(
    (fn) => actorPublicationShape(checked.program, fn) !== undefined,
  );
  if (actorPublication === undefined) throw new Error("Missing the checked sprite publication");
  const actorInput = {
    ...guardInput,
    plan: {
      ...guardInput.plan,
      id: `${guardInput.plan.id}:direct-actor-publication`,
      sourceFacts: { ...guardInput.plan.sourceFacts, actorPublication },
    },
  };
  const actors = complete(closeSizeCandidate(actorInput));
  /** Close the retained byte-update entrant once for its own pin and the next trial. */
  const closeUpdates = () => {
    const updates = tryByteUnitUpdateCandidates(actors, checked, reference, optimizationFacts).find(
      (trial) =>
        (trial.kind === "complete" ? trial.value.plan : trial.plan).id.endsWith(
          ":sprite-before-suffix",
        ),
    );
    if (updates === undefined) throw new Error("Missing packed byte unit updates");
    return complete(updates);
  };
  let updates: ReturnType<typeof closeUpdates> | undefined;
  let frames: ReturnType<typeof tryFrameDeliveryCandidates> | undefined;
  /** Close the frame alternatives once. */
  const frameTrials = () =>
    (frames ??= tryFrameDeliveryCandidates(
      (updates ??= closeUpdates()),
      actors,
      checked,
      reference,
      optimizationFacts,
    ));
  /** The closed frame-stage candidate whose recipe identity ends with `suffix`. */
  const frameCandidate = (suffix: string) => {
    const selected = frameTrials().find((trial) =>
      (trial.kind === "complete" ? trial.value.plan : trial.plan).id.endsWith(suffix),
    );
    if (selected === undefined) throw new Error(`Missing frame entrant ${suffix}`);
    return complete(selected);
  };
  /**
   * One complete build of a recipe, wherever its sprite sheet landed. For tests of the recipe
   * itself: which sheet positions are offered depends on every byte in front of them.
   */
  const frameRecipe = (recipe: string) => {
    const [first, ...others] = frameTrials().flatMap((trial) =>
      trial.kind === "complete" &&
      trial.value.plan.id
        .replace(/:later-equal-fill|:sprite-(?:before-suffix|between-bodies)$/gu, "")
        .endsWith(recipe)
        ? [trial.value]
        : [],
    );
    if (first === undefined) throw new Error(`Missing complete frame recipe ${recipe}`);
    const different = others.find(
      ({ pipeline }) => !isDeepStrictEqual(pipeline.lowered, first.pipeline.lowered),
    );
    if (different !== undefined)
      throw new Error(
        `Frame recipe ${recipe} fits builds with different code: ${first.plan.id} and ${different.plan.id}`,
      );
    // The builds differ only in where the sheet is, so any of them shows the same code.
    return first;
  };
  const frameEntrant = (suffix: string) =>
    serializedFixture(frameCandidate(suffix), checked.profile);
  return {
    checked,
    reference,
    frameCandidate,
    frameRecipe,
    ordinary: serializedFixture(pointers, checked.profile),
    packed: serializedFixture(earlierAbsolute, checked.profile),
    composed: serializedFixture(earlierPointers, checked.profile),
    comparison: serializedFixture(earlierComparison, checked.profile),
    rows: serializedFixture(earlierRows, checked.profile),
    guards: serializedFixture(earlierGuards, checked.profile),
    actors: serializedFixture(actors, checked.profile),
    byteUpdates() {
      return serializedFixture((updates ??= closeUpdates()), checked.profile);
    },
    frameDelivery() {
      return frameEntrant(":frame-compact-prefix:sprite-before-suffix");
    },
    frameRegisters() {
      return frameEntrant(":frame-register-state");
    },
    /** The tight bodies; no earlier sheet position saves padding here. */
    tightBodies() {
      return frameEntrant(":frame-register-state:tight-bodies");
    },
    bodyPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:sprite-between-bodies",
      );
    },
    callFirstPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:sprite-between-bodies",
      );
    },
    heldValuePlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:held-value-forms:sprite-between-bodies",
      );
    },
    publicationReadsPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:sprite-between-bodies",
      );
    },
    /** The winner after hot module bytes moved into released zero-page bytes. */
    zeroPageResidentsPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:sprite-between-bodies",
      );
    },
    privateByteArgumentsPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:private-byte-arguments:sprite-between-bodies",
      );
    },
    guardedSupportPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:private-byte-arguments:guarded-support:sprite-before-suffix",
      );
    },
    /** The narrow initializer stores; their ordinary sheet position already needs no padding. */
    residentInitializerPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:private-byte-arguments:guarded-support",
      );
    },
    /** The closed candidate with both bounded in-place column updates. */
    guardedColumnPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-byte-arguments:guarded-support:sprite-between-bodies",
      );
    },
    /** The closed held-tile candidate at its first split. */
    heldDrawingTilePlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:held-drawing-tile:private-byte-arguments:guarded-support:sprite-between-bodies",
      );
    },
    /** The closed private floor predicate at the earliest minimum-fill split. */
    privateFloorCarryPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:private-byte-arguments:guarded-support:sprite-between-bodies",
      );
    },
    /** The closed combined drawing refinement, including its earliest sprite placement. */
    drawingBiasFillPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-byte-arguments:guarded-support:sprite-between-bodies",
      );
    },
    /** The private Boolean transitions at their independently closed sprite split. */
    privateBooleanTransitionsPlacement() {
      return frameEntrant(
        ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies",
      );
    },
  };
}

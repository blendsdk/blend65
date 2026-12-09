import { isDeepStrictEqual } from "node:util";
import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import { byteUnitContinuationsClose, selectByteUnitUpdates } from "../machine/byte-unit-updates.js";
import { compactFramePrefix } from "../machine/frame-prefix.js";
import { selectFrameSampleDelivery } from "../machine/frame-sample-delivery.js";
import type { MachineInstruction, MachineSourceFacts } from "../machine/machine-types.js";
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

/** Reclose direct sample delivery against the independently feasible byte-update winner. */
export function tryFrameDeliveryCandidates(
  base: ClosedSizeCandidate,
  beforeUpdates: ClosedSizeCandidate,
  checked: SizeCandidateInput["checked"],
  reference: SizeCandidateInput["reference"],
  optimizationFacts: NonNullable<SizeCandidateInput["optimizationFacts"]>,
): readonly SizeCandidateResult[] {
  if (base.plan.sourceFacts.byteUnitUpdates !== true || !base.observers.originalSpriteLayout)
    return [];
  const { program, inventory } = base.pipeline.lowered;
  const updates = selectByteUnitUpdates(
    checked.program,
    beforeUpdates.pipeline.lowered.program.functions,
    checked.profile.cpu,
  );
  if (!isDeepStrictEqual(updates.functions, program.functions)) return [];
  const delivery = selectFrameSampleDelivery(
    program,
    base.plan.sourceFacts,
    inventory,
    checked.profile,
  );
  if (delivery === undefined) return [];
  const originalFrame = base.shared.layout.program.functions.find(
    ({ id }) => id === delivery.frame,
  );
  const [, originalStageStore, , originalCapture, originalStageLoad] =
    originalFrame?.blocks[0]?.instructions ?? [];
  const originalHomes = base.shared.certificate.certificate.homes;
  const originalStage = originalHomes.find(({ requestId }) => requestId === delivery.stageId);
  const originalSnapshot = originalHomes.find(({ requestId }) => requestId === delivery.snapshotId);
  const boundByte = (
    instruction: MachineInstruction | undefined,
    opcode: string,
    address: number,
  ) =>
    instruction?.opcode === opcode &&
    instruction.mode === "zero-page" &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === address;
  if (
    originalStage?.region !== "zero-page" ||
    originalSnapshot?.region !== "zero-page" ||
    originalStage.address === originalSnapshot.address ||
    !boundByte(originalStageStore, "sta", originalStage.address) ||
    !boundByte(originalStageLoad, "lda", originalStage.address) ||
    !boundByte(originalCapture, "sta", originalSnapshot.address)
  )
    return [];
  const compact = (swapBodies: boolean) =>
    compactFramePrefix(
      { functions: delivery.functions, startup: program.startup },
      delivery.frame,
      base.plan.sourceFacts,
      checked.profile.cpu,
      swapBodies,
    );
  const originalOrder = compact(false);
  const swappedOrder = compact(true);
  const buildInput = (
    recipe: NonNullable<MachineSourceFacts["frameDelivery"]>,
  ): SizeCandidateInput => ({
    checked,
    reference,
    optimizationFacts,
    plan: Object.freeze({
      ...base.plan,
      id: `${base.plan.id.replace(/:sprite-before-suffix$/u, "")}:frame-${recipe}`,
      sourceFacts: Object.freeze({ ...base.plan.sourceFacts, frameDelivery: recipe }),
    }),
  });

  /** Confirm the register window after binding homes and repairing branch distances. */
  const validate = (trial: SizeCandidateResult): SizeCandidateResult => {
    const result = validateApplicationCandidateStartup(base.shared, trial);
    if (result.kind !== "complete") return result;
    const { plan, pipeline, shared, observers } = result.value;
    const prefix =
      plan.sourceFacts.frameDelivery === "compact-prefix"
        ? swappedOrder
        : plan.sourceFacts.frameDelivery === "compact-prefix-in-source-order"
          ? originalOrder
          : undefined;
    const expected = prefix?.functions ?? delivery.functions;
    const final = shared.layout.program;
    const block = final.functions.find(({ id }) => id === delivery.frame)?.blocks[0];
    const [sample, feet, capture, parameter, call] = block?.instructions ?? [];
    const [expectedSample, expectedFeet, , , expectedCall] =
      delivery.continuation.block.instructions;
    const [stageId, snapshotId, parameterId] = [
      delivery.stageId,
      delivery.snapshotId,
      delivery.parameterId,
    ];
    const homes = new Map(
      shared.certificate.certificate.homes.map((home) => [home.requestId, home]),
    );
    const stage = homes.get(stageId);
    const snapshot = homes.get(snapshotId);
    const argument = homes.get(parameterId);
    const expectedStarts = [delivery.continuation, ...(prefix?.starts ?? [])];
    const blocks = new Map(
      final.functions.flatMap(({ blocks }) => blocks.map((block) => [block.label, block] as const)),
    );
    const starts = expectedStarts.flatMap((position) => {
      const placed = blocks.get(position.block.label);
      return placed?.instructions.length !== position.block.instructions.length
        ? []
        : [{ ...position, block: placed }];
    });
    // The closed original-sprite observer excludes raw and typed accesses to
    // this part of zero page. A different home would need its own observer proof.
    if (
      observers.originalSpriteLayout &&
      isDeepStrictEqual(pipeline.lowered.program.functions, expected) &&
      isDeepStrictEqual(pipeline.lowered.program.requiredStorage, program.requiredStorage) &&
      block !== undefined &&
      block.label === delivery.continuation.block.label &&
      isDeepStrictEqual(sample, expectedSample) &&
      isDeepStrictEqual(feet, expectedFeet) &&
      isDeepStrictEqual(call, expectedCall) &&
      stage?.region === "zero-page" &&
      stage.address === originalStage.address &&
      snapshot?.region === "zero-page" &&
      argument?.region === "zero-page" &&
      stage.address !== snapshot.address &&
      boundByte(capture, "sta", snapshot.address) &&
      boundByte(parameter, "sty", argument.address) &&
      starts.length === expectedStarts.length &&
      byteUnitContinuationsClose(final, updates.sites) &&
      continuationsIgnoreState(final, starts)
    )
      return result;
    return Object.freeze({
      kind: "rejected",
      plan,
      rejectionKind: "semantics",
      reason:
        "Frame input lacks the exact bound sample, private staging and call continuation proof",
      source: checked.program.semantic.main.span,
      objectId: null,
    });
  };

  /** Price the ordinary closure and one art reservation derived from its actual layout. */
  const closePlacements = (input: SizeCandidateInput): readonly SizeCandidateResult[] => {
    const ordinary = validate(closeSizeCandidate(input));
    if (ordinary.kind !== "complete") return [ordinary];
    const suffix = suffixSpriteReservation(ordinary.value.shared.layout, checked.profile);
    if (suffix === undefined) return [ordinary];
    return [
      ordinary,
      validate(
        trySuffixSpriteCandidate(input, ordinary.value, suffix.reservation, suffix.suffixId),
      ),
    ];
  };
  const sample = closePlacements(buildInput("sample"));
  if (originalOrder === undefined || sample.some(({ kind }) => kind === "failure")) return sample;
  const ordinary = closePlacements(buildInput("compact-prefix-in-source-order"));
  if (swappedOrder === undefined || ordinary.some(({ kind }) => kind === "failure"))
    return [...sample, ...ordinary];
  return [...sample, ...ordinary, ...closePlacements(buildInput("compact-prefix"))];
}

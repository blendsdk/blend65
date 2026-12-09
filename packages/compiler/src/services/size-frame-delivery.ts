import { isDeepStrictEqual } from "node:util";
import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import {
  byteUnitContinuationsClose,
  memoryUnitUpdates,
  selectByteUnitUpdates,
} from "../machine/byte-unit-updates.js";
import { compactFramePrefix } from "../machine/frame-prefix.js";
import { holdFrameRegisters } from "../machine/frame-registers.js";
import { tightenBodies } from "../machine/block-tightening.js";
import { provedPositionLabels, registerObligationsClose } from "../machine/register-carries.js";
import { selectFrameSampleDelivery } from "../machine/frame-sample-delivery.js";
import type { MachineInstruction, MachineSourceFacts } from "../machine/machine-types.js";
import { bodySpriteReservation, suffixSpriteReservation } from "./shared-storage.js";
import {
  closeSizeCandidate,
  tryBodySpriteCandidate,
  trySuffixSpriteCandidate,
  validateApplicationCandidateStartup,
} from "./size-selection.js";
import type {
  ClosedSizeCandidate,
  SizeCandidateInput,
  SizeCandidateResult,
} from "./size-selection.js";

/**
 * Reclose direct sample delivery, the compact prefix in both body orders and
 * the register-held frame state against the independently feasible
 * byte-update winner.
 */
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
  const registers =
    originalOrder === undefined
      ? undefined
      : holdFrameRegisters(
          { functions: originalOrder.functions, startup: program.startup },
          base.plan.sourceFacts,
          inventory,
          checked.profile.cpu,
        );
  const keep =
    registers === undefined || originalOrder === undefined
      ? undefined
      : provedPositionLabels(registers.carries, [
          ...registers.starts,
          ...[...originalOrder.starts, delivery.continuation].map(({ block, index }) => ({
            label: block.label,
            index,
          })),
        ]);
  const tight =
    registers === undefined || keep === undefined
      ? undefined
      : tightenBodies(
          { functions: registers.functions, startup: program.startup },
          inventory,
          checked.profile.cpu,
          keep,
        );
  const memory =
    tight === undefined || keep === undefined
      ? undefined
      : memoryUnitUpdates(checked.program, tight, checked.profile.cpu, keep);
  const memoryLabels = new Set(memory?.sites.map(({ label }) => label));
  const buildInput = (
    recipe: NonNullable<MachineSourceFacts["frameDelivery"]>,
    tightBodies = false,
    memoryUpdates = false,
  ): SizeCandidateInput => ({
    checked,
    reference,
    optimizationFacts,
    plan: Object.freeze({
      ...base.plan,
      id: `${base.plan.id.replace(/:sprite-before-suffix$/u, "")}:frame-${recipe}${tightBodies ? ":tight-bodies" : ""}${memoryUpdates ? ":memory-unit-updates" : ""}`,
      sourceFacts: Object.freeze({
        ...base.plan.sourceFacts,
        frameDelivery: recipe,
        ...(tightBodies ? { tightBodies: true as const } : {}),
        ...(memoryUpdates ? { memoryUnitUpdates: true as const } : {}),
      }),
    }),
  });

  /** Confirm the register window after binding homes and repairing branch distances. */
  const validate = (trial: SizeCandidateResult): SizeCandidateResult => {
    const result = validateApplicationCandidateStartup(base.shared, trial);
    if (result.kind !== "complete") return result;
    const { plan, pipeline, shared, observers } = result.value;
    const recipe = plan.sourceFacts.frameDelivery;
    const prefix =
      recipe === "compact-prefix"
        ? swappedOrder
        : recipe === "compact-prefix-in-source-order" || recipe === "register-state"
          ? originalOrder
          : undefined;
    const expected =
      recipe !== "register-state"
        ? (prefix?.functions ?? delivery.functions)
        : plan.sourceFacts.memoryUnitUpdates === true
          ? memory?.functions
          : plan.sourceFacts.tightBodies === true
            ? tight
            : registers?.functions;
    // Memory updates replace their register windows; the rest keep theirs.
    const unitSites =
      plan.sourceFacts.memoryUnitUpdates === true
        ? [
            ...(memory?.sites ?? []),
            ...updates.sites.filter(({ label }) => !memoryLabels.has(label)),
          ]
        : updates.sites;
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
    // A difference after a block's last instruction stays there when a later
    // register rewrite shortens the same block's earlier instructions.
    const starts = expectedStarts.flatMap((position) => {
      const placed = blocks.get(position.block.label);
      const atEnd = position.index === position.block.instructions.length;
      if (
        placed === undefined ||
        (!atEnd && placed.instructions.length !== position.block.instructions.length)
      )
        return [];
      return [
        { ...position, block: placed, index: atEnd ? placed.instructions.length : position.index },
      ];
    });
    // The closed original-sprite observer excludes raw and typed accesses to
    // this part of zero page. A different home would need its own observer proof.
    if (
      observers.originalSpriteLayout &&
      expected !== undefined &&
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
      byteUnitContinuationsClose(final, unitSites) &&
      continuationsIgnoreState(final, starts) &&
      (recipe !== "register-state" ||
        (registers !== undefined && registerObligationsClose(final, registers)))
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
  const closePlacements = (
    input: SizeCandidateInput,
    bodies = false,
  ): readonly SizeCandidateResult[] => {
    const ordinary = validate(closeSizeCandidate(input));
    if (ordinary.kind !== "complete") return [ordinary];
    const suffix = suffixSpriteReservation(ordinary.value.shared.layout, checked.profile);
    const placed =
      suffix === undefined
        ? []
        : [
            validate(
              trySuffixSpriteCandidate(input, ordinary.value, suffix.reservation, suffix.suffixId),
            ),
          ];
    if (!bodies || placed.some(({ kind }) => kind === "failure")) return [ordinary, ...placed];
    // Close one reordered placement only when its arithmetic beats every
    // placement already priced for this lowering.
    const split = bodySpriteReservation(ordinary.value.shared.layout, checked.profile);
    const predicted =
      split === undefined
        ? undefined
        : ordinary.value.cost.programBytes - split.currentFill + split.fill;
    const priced = [ordinary, ...placed].flatMap((result) =>
      result.kind === "complete" ? [result.value.cost.programBytes] : [],
    );
    if (split === undefined || predicted === undefined || predicted >= Math.min(...priced))
      return [ordinary, ...placed];
    return [
      ordinary,
      ...placed,
      validate(tryBodySpriteCandidate(input, ordinary.value, split.reservation)),
    ];
  };
  const sample = closePlacements(buildInput("sample"));
  if (originalOrder === undefined || sample.some(({ kind }) => kind === "failure")) return sample;
  const ordinary = closePlacements(buildInput("compact-prefix-in-source-order"));
  if (swappedOrder === undefined || ordinary.some(({ kind }) => kind === "failure"))
    return [...sample, ...ordinary];
  const swapped = closePlacements(buildInput("compact-prefix"));
  if (registers === undefined || swapped.some(({ kind }) => kind === "failure"))
    return [...sample, ...ordinary, ...swapped];
  const held = closePlacements(buildInput("register-state"));
  if (
    tight === undefined ||
    isDeepStrictEqual(tight, registers.functions) ||
    held.some(({ kind }) => kind === "failure")
  )
    return [...sample, ...ordinary, ...swapped, ...held];
  const tightened = closePlacements(buildInput("register-state", true));
  if (
    memory === undefined ||
    memory.sites.length === 0 ||
    tightened.some(({ kind }) => kind === "failure")
  )
    return [...sample, ...ordinary, ...swapped, ...held, ...tightened];
  return [
    ...sample,
    ...ordinary,
    ...swapped,
    ...held,
    ...tightened,
    ...closePlacements(buildInput("register-state", true, true), true),
  ];
}

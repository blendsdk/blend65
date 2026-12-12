import { isDeepStrictEqual } from "node:util";
import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import { BYTE_WINDOW_CHANGED } from "../machine/lower-control.js";
import {
  byteUnitContinuationsClose,
  memoryUnitUpdates,
  selectByteUnitUpdates,
} from "../machine/byte-unit-updates.js";
import {
  callFirstComparisons,
  remapRegisterObligations,
} from "../machine/call-first-comparisons.js";
import { compactFramePrefix } from "../machine/frame-prefix.js";
import { heldValueForms } from "../machine/held-value-forms.js";
import { combineDrawingLoops, reuseHeldDrawingTile } from "../machine/lower-ordered-screen-fill.js";
import { guardSupportOnFreshFire } from "../machine/guarded-support.js";
import { specializePrivateByteArguments } from "../machine/private-byte-arguments.js";
import { selectPrivateFloorCarry } from "../machine/private-floor-carry.js";
import { selectPrivateFrameWin } from "../machine/private-frame-win.js";
import {
  narrowResidentAccess,
  narrowResidentAccesses,
  residentLabels,
} from "../machine/zero-page-residents.js";
import { publishWithDirectReads } from "../machine/lower-actor-publication.js";
import { holdFrameRegisters } from "../machine/frame-registers.js";
import { tightenBodies } from "../machine/block-tightening.js";
import { provedPositionLabels, registerObligationsClose } from "../machine/register-carries.js";
import type { RegisterPosition } from "../machine/register-carries.js";
import { selectFrameSampleDelivery } from "../machine/frame-sample-delivery.js";
import type {
  MachineInstruction,
  MachineSourceFacts,
  ZeroPageResident,
} from "../machine/machine-types.js";
import { machineStorageAccesses } from "../storage/interference.js";
import type { StorageHome } from "../storage/storage-types.js";
import { chooseZeroPageResidents } from "./size-zero-page-residents.js";
import { closeHeldDrawingTileCandidates } from "./size-held-drawing-tile.js";
import { carriedDrawingExitCloses } from "./size-observer-screen-fill.js";
import { placedPrivateFloorCarryCloses } from "./size-private-floor-carry.js";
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
  // Mirror lowering on the program it received, where zero-page bytes already
  // have their addresses.
  const source = base.pipeline.program;
  const updates = selectByteUnitUpdates(
    source,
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
      : memoryUnitUpdates(source, tight, checked.profile.cpu, keep);
  const memoryLabels = new Set(memory?.sites.map(({ label }) => label));
  const callFirst =
    memory === undefined
      ? undefined
      : callFirstComparisons(
          source,
          { functions: memory.functions, startup: program.startup },
          inventory,
          checked.profile.cpu,
        );
  const heldValues =
    callFirst === undefined || callFirst.sites.length === 0
      ? undefined
      : heldValueForms(
          { functions: callFirst.functions, startup: program.startup },
          checked.profile.cpu,
        );
  // The direct-read publication replaces one body after the comparisons. The
  // held-value forms are then proved again on the replaced program, so a site
  // that relied on a register write of the old body drops on its own.
  const publication =
    callFirst === undefined || callFirst.sites.length === 0
      ? undefined
      : publishWithDirectReads(
          callFirst.functions,
          source,
          base.plan.sourceFacts.actorPublication,
          inventory,
          checked.profile,
        );
  const heldAfterPublication =
    publication === undefined
      ? undefined
      : heldValueForms({ functions: publication, startup: program.startup }, checked.profile.cpu);
  /** The register-state links a trial adds, in the order lowering applies them. */
  interface Links {
    readonly tightBodies?: boolean;
    readonly memoryUpdates?: boolean;
    readonly callFirstReads?: boolean;
    readonly publicationReads?: boolean;
    readonly heldForms?: boolean;
    readonly residents?: readonly ZeroPageResident[];
    readonly privateByteArguments?: boolean;
    readonly guardedSupport?: boolean;
    readonly narrowResidentInitializers?: boolean;
    readonly guardedColumnUpdates?: boolean;
    readonly heldDrawingTile?: "earliest" | "later";
    readonly privateFloorCarry?: MachineSourceFacts["privateFloorCarry"];
    readonly privateFrameWinCarry?: MachineSourceFacts["privateFrameWinCarry"];
  }
  // The resident entrant already authenticated the exact symbolic input to
  // the private call rewrite. Retain the expected replacement for validation.
  let privateArguments:
    | {
        readonly rewrite: NonNullable<ReturnType<typeof specializePrivateByteArguments>>;
        readonly homes: readonly StorageHome[];
      }
    | undefined;
  let initializerIncumbent: ClosedSizeCandidate | undefined;
  let guardedSupport:
    | {
        readonly rewrite: NonNullable<ReturnType<typeof guardSupportOnFreshFire>>;
        readonly home: StorageHome;
      }
    | undefined;
  let columnUpdates: typeof guardedSupport;
  let carryProof: ReturnType<typeof selectPrivateFloorCarry>;
  let frameWinProof: ReturnType<typeof selectPrivateFrameWin>;
  let transitionProof: ReturnType<typeof selectPrivateFrameWin>;
  const buildInput = (
    recipe: NonNullable<MachineSourceFacts["frameDelivery"]>,
    links: Links = {},
  ): SizeCandidateInput => ({
    checked,
    reference,
    optimizationFacts,
    plan: Object.freeze({
      ...base.plan,
      id: `${base.plan.id.replace(/:sprite-before-suffix$/u, "")}:frame-${recipe}${links.tightBodies ? ":tight-bodies" : ""}${links.memoryUpdates ? ":memory-unit-updates" : ""}${links.callFirstReads ? ":call-first-comparisons" : ""}${links.publicationReads ? ":actor-publication-reads" : ""}${links.heldForms ? ":held-value-forms" : ""}${links.residents ? ":zero-page-residents" : ""}${links.narrowResidentInitializers ? ":resident-initializers" : ""}${links.guardedColumnUpdates ? ":guarded-column-updates" : ""}${links.heldDrawingTile ? ":held-drawing-tile" : ""}${links.heldDrawingTile === "later" ? ":later-equal-fill" : ""}${links.privateFloorCarry ? ":private-floor-carry" : ""}${links.privateFrameWinCarry ? ":frame-win-carry:enemy-reversal-branch" : ""}${links.privateByteArguments ? ":private-byte-arguments" : ""}${links.guardedSupport ? ":guarded-support" : ""}`,
      sourceFacts: Object.freeze({
        ...base.plan.sourceFacts,
        frameDelivery: recipe,
        ...(links.tightBodies ? { tightBodies: true as const } : {}),
        ...(links.memoryUpdates ? { memoryUnitUpdates: true as const } : {}),
        ...(links.callFirstReads ? { callFirstComparisons: true as const } : {}),
        ...(links.publicationReads ? { actorPublicationReads: true as const } : {}),
        ...(links.heldForms ? { heldValueForms: true as const } : {}),
        ...(links.residents ? { zeroPageResidents: links.residents } : {}),
        ...(links.privateByteArguments ? { privateByteArguments: true as const } : {}),
        ...(links.guardedSupport ? { guardedSupport: true as const } : {}),
        ...(links.narrowResidentInitializers ? { narrowResidentInitializers: true as const } : {}),
        ...(links.guardedColumnUpdates ? { guardedColumnUpdates: true as const } : {}),
        ...(links.heldDrawingTile || links.privateFloorCarry
          ? { reuseHeldDrawingTile: true as const }
          : {}),
        ...(links.privateFloorCarry ? { privateFloorCarry: links.privateFloorCarry } : {}),
        ...(links.privateFrameWinCarry ? { privateFrameWinCarry: links.privateFrameWinCarry } : {}),
      }),
    }),
  });

  /** Confirm the register window after binding homes and repairing branch distances. */
  const validate = (trial: SizeCandidateResult): SizeCandidateResult => {
    const narrowsInitializers =
      trial.kind === "complete" && trial.value.plan.sourceFacts.narrowResidentInitializers === true;
    const result =
      narrowsInitializers && initializerIncumbent !== undefined
        ? validateApplicationCandidateStartup(initializerIncumbent.shared, trial, checked.profile)
        : validateApplicationCandidateStartup(base.shared, trial);
    if (result.kind !== "complete") return result;
    const { plan, pipeline, shared, observers } = result.value;
    const recipe = plan.sourceFacts.frameDelivery;
    const prefix =
      recipe === "compact-prefix"
        ? swappedOrder
        : recipe === "compact-prefix-in-source-order" || recipe === "register-state"
          ? originalOrder
          : undefined;
    const directReads = plan.sourceFacts.actorPublicationReads === true;
    const held = directReads ? heldAfterPublication : heldValues;
    // The mirror addresses residents in zero page before proving the call.
    const residentBytes = residentLabels(plan.sourceFacts.zeroPageResidents);
    const specialized =
      plan.sourceFacts.privateByteArguments === true ? privateArguments : undefined;
    const guarded =
      plan.sourceFacts.guardedColumnUpdates === true
        ? columnUpdates
        : plan.sourceFacts.guardedSupport === true
          ? guardedSupport
          : undefined;
    const narrow = (instruction: MachineInstruction | undefined) =>
      instruction === undefined
        ? undefined
        : narrowResidentAccess(instruction, residentBytes, checked.profile.cpu);
    const mirrored =
      recipe !== "register-state"
        ? (prefix?.functions ?? delivery.functions)
        : plan.sourceFacts.heldValueForms === true
          ? held?.functions
          : directReads
            ? publication
            : plan.sourceFacts.callFirstComparisons === true
              ? callFirst?.functions
              : plan.sourceFacts.memoryUnitUpdates === true
                ? memory?.functions
                : plan.sourceFacts.tightBodies === true
                  ? tight
                  : registers?.functions;
    const expectedForeground =
      guarded?.rewrite.functions ??
      specialized?.rewrite.functions ??
      (mirrored === undefined
        ? undefined
        : narrowResidentAccesses(mirrored, residentBytes, checked.profile.cpu));
    const expectedDrawing =
      expectedForeground !== undefined && plan.sourceFacts.reuseHeldDrawingTile === true
        ? reuseHeldDrawingTile(expectedForeground, plan.sourceFacts.heldRawRows ?? [])
        : expectedForeground;
    const usesCarry = plan.sourceFacts.privateFloorCarry !== undefined;
    const usesFrameWin = plan.sourceFacts.privateFrameWinCarry !== undefined;
    const usesTransitions = plan.sourceFacts.privateBooleanTransitions === true;
    const frameWin = usesTransitions ? transitionProof : usesFrameWin ? frameWinProof : undefined;
    const expectedFrame = usesFrameWin
      ? frameWin?.functions
      : usesCarry
        ? carryProof?.functions
        : expectedDrawing;
    const expected =
      expectedFrame !== undefined && plan.sourceFacts.drawingBiasFill === true
        ? combineDrawingLoops(
            expectedFrame,
            plan.sourceFacts.heldRawRows ?? [],
            plan.sourceFacts.orderedScreenFills ?? [],
            checked.profile.cpu,
          )
        : expectedFrame;
    // The independently closed predecessor already proved its byte-return
    // leaf. The carry proof replaces that whole body, including the internal
    // comparison and return points. Keep every obligation outside the leaf.
    const carryLeaf = usesCarry ? carryProof?.leaf : undefined;
    const replacedLabels = new Set(
      expected?.find(({ id }) => id === carryLeaf)?.blocks.map(({ label }) => label),
    );
    if (frameWin !== undefined) {
      for (const label of [
        frameWin.guard,
        frameWin.column,
        frameWin.row,
        frameWin.returned,
        frameWin.removed,
      ])
        replacedLabels.add(label);
    }
    // Memory updates replace their register windows; the rest keep theirs.
    const ownSites =
      plan.sourceFacts.memoryUnitUpdates === true
        ? [
            ...(memory?.sites ?? []),
            ...updates.sites.filter(({ label }) => !memoryLabels.has(label)),
          ]
        : updates.sites;
    // Call-first comparisons shorten their blocks; every proved position in
    // them moves with the instructions, or the trial is refused.
    const moved = plan.sourceFacts.callFirstComparisons === true ? callFirst : undefined;
    // Held-value forms shorten blocks the same way, after the comparisons.
    const heldMoved = plan.sourceFacts.heldValueForms === true ? held : undefined;
    const remap = (position: RegisterPosition) => {
      const first = moved === undefined ? position : moved.remap(position);
      if (first === undefined) return;
      const second = heldMoved === undefined ? first : heldMoved.remap(first);
      return second === undefined || specialized === undefined
        ? second
        : specialized.rewrite.remap(second);
    };
    const unitSites = ownSites.flatMap((site) => {
      const position = remap(site);
      return position === undefined
        ? []
        : [
            {
              ...site,
              index: position.index,
              instructions: site.instructions.map(
                (instruction) => narrow(instruction) ?? instruction,
              ),
            },
          ];
    });
    const originalObligations =
      registers === undefined || moved === undefined
        ? registers
        : remapRegisterObligations(registers, remap);
    const obligations =
      guarded === undefined || originalObligations === undefined
        ? originalObligations
        : guarded.rewrite.obligations(originalObligations);
    const { a, n, z, c, v } = BYTE_WINDOW_CHANGED;
    // Machine-created homes the comparison no longer names leave the required storage.
    // Homes released to zero-page residents leave it as well.
    const residents = new Set(
      (plan.sourceFacts.zeroPageResidents ?? []).flatMap(({ released }) => released),
    );
    const requiredStorage = program.requiredStorage.filter(
      ({ id }) => moved?.released.includes(id) !== true && !residents.has(id),
    );
    const final = result.value.frameContinuations ?? shared.layout.program;
    if (
      plan.sourceFacts.drawingBiasFill === true &&
      !carriedDrawingExitCloses(final, plan.sourceFacts.heldRawRows ?? [])
    )
      return Object.freeze({
        kind: "rejected",
        plan,
        rejectionKind: "semantics",
        reason: "Carried row index has a live or unproved exit",
        source: checked.program.semantic.main.span,
        objectId: null,
      });
    const carryResult = usesCarry ? carryProof?.result : undefined;
    const closedCarry =
      carryResult === undefined
        ? undefined
        : shared.certificate.inventory.results.find(
            ({ function: owner }) => owner === carryResult.function,
          );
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
    const unwrittenHomesClose = () => {
      if (plan.sourceFacts.privateByteArguments !== true) return true;
      if (specialized === undefined) return false;
      if (plan.sourceFacts.guardedSupport === true && guarded === undefined) return false;
      const { functions, startup } = pipeline.lowered.program;
      const accesses = machineStorageAccesses([startup, ...functions]);
      const retained =
        guarded === undefined ? specialized.homes : [...specialized.homes, guarded.home];
      return retained.every(
        (home) =>
          isDeepStrictEqual(homes.get(home.requestId), home) && !accesses.has(home.requestId),
      );
    };
    const stage = homes.get(stageId);
    const snapshot = homes.get(snapshotId);
    const argument = homes.get(parameterId);
    const expectedStarts = [delivery.continuation, ...(prefix?.starts ?? [])];
    const blocks = new Map(
      final.functions.flatMap(({ blocks }) => blocks.map((block) => [block.label, block] as const)),
    );
    /**
     * Both RMW targets and the guarded X load must be distinct private RAM
     * bytes in this placement. The original sprite observer excludes raw
     * and typed overlap. Do not rely on the ordinary placement for the split.
     */
    const transitionsClose = () => {
      if (!usesTransitions) return true;
      const sites = frameWin?.transitions;
      if (
        sites === undefined ||
        frameWin === undefined ||
        !isDeepStrictEqual(pipeline.lowered.privateFrameWin?.transitions, sites) ||
        sites.snapshot !== snapshotId ||
        snapshot === undefined ||
        !boundByte(blocks.get(sites.previous)?.instructions[0], "lda", snapshot.address)
      )
        return false;
      for (const home of [sites.direction, sites.note, frameWin.tokenHome]) {
        const [interval, other] = shared.layout.intervals.filter(({ id }) => id === home);
        if (
          other !== undefined ||
          interval?.kind !== "bss" ||
          interval.start !== interval.end ||
          !Number.isSafeInteger(interval.start) ||
          interval.start < 0x0801 ||
          interval.end > checked.profile.packager.residentEnd ||
          shared.layout.intervals.some(
            ({ id, start, end }) => id !== home && start <= interval.start && end >= interval.end,
          )
        )
          return false;
      }
      return true;
    };
    // A flipped call-first comparison leaves A, N, Z, C and V different at
    // both of its successors.
    const successors = (moved?.sites ?? []).flatMap(({ successors }) => successors);
    const comparisonStarts = successors.flatMap((label) => {
      const placed = blocks.get(label);
      return placed === undefined ? [] : [{ block: placed, index: 0, changed: a | n | z | c | v }];
    });
    // Each held-value form leaves its own difference at its recorded points.
    const heldSites = (heldMoved?.sites ?? []).filter(({ label }) => !replacedLabels.has(label));
    const heldStarts = heldSites.flatMap(({ starts }) =>
      starts.flatMap((start) => {
        const placed = blocks.get(start.label);
        return placed === undefined
          ? []
          : [
              {
                block: placed,
                index: start.atEnd ? placed.instructions.length : 0,
                changed: start.changed,
              },
            ];
      }),
    );
    const heldStartCount = heldSites.reduce((count, { starts }) => count + starts.length, 0);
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
      transitionsClose() &&
      (!usesCarry ||
        (carryProof !== undefined &&
          isDeepStrictEqual(closedCarry?.location, carryProof.result.location) &&
          placedPrivateFloorCarryCloses(final, carryProof))) &&
      unwrittenHomesClose() &&
      isDeepStrictEqual(pipeline.lowered.program.functions, expected) &&
      isDeepStrictEqual(pipeline.lowered.program.requiredStorage, requiredStorage) &&
      block !== undefined &&
      block.label === delivery.continuation.block.label &&
      isDeepStrictEqual(sample, expectedSample) &&
      isDeepStrictEqual(feet, narrow(expectedFeet)) &&
      isDeepStrictEqual(call, expectedCall) &&
      (stage === undefined
        ? residents.has(stageId)
        : stage.region === "zero-page" &&
          stage.address === originalStage.address &&
          stage.address !== snapshot?.address) &&
      snapshot?.region === "zero-page" &&
      argument?.region === "zero-page" &&
      boundByte(capture, "sta", snapshot.address) &&
      boundByte(parameter, "sty", argument.address) &&
      starts.length === expectedStarts.length &&
      unitSites.length === ownSites.length &&
      byteUnitContinuationsClose(final, unitSites) &&
      continuationsIgnoreState(final, starts) &&
      (moved === undefined ||
        (moved.sites.length > 0 &&
          comparisonStarts.length === successors.length &&
          continuationsIgnoreState(final, comparisonStarts))) &&
      (plan.sourceFacts.heldValueForms !== true ||
        (heldMoved !== undefined &&
          heldMoved.sites.length > 0 &&
          heldStarts.length === heldStartCount &&
          continuationsIgnoreState(final, heldStarts))) &&
      (recipe !== "register-state" ||
        (obligations !== undefined &&
          registerObligationsClose(final, {
            ...obligations,
            starts: obligations.starts.filter(({ label }) => !replacedLabels.has(label)),
          })))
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
  const registerState = closePlacements(buildInput("register-state"));
  if (
    tight === undefined ||
    isDeepStrictEqual(tight, registers.functions) ||
    registerState.some(({ kind }) => kind === "failure")
  )
    return [...sample, ...ordinary, ...swapped, ...registerState];
  const tightened = closePlacements(buildInput("register-state", { tightBodies: true }));
  if (
    memory === undefined ||
    memory.sites.length === 0 ||
    tightened.some(({ kind }) => kind === "failure")
  )
    return [...sample, ...ordinary, ...swapped, ...registerState, ...tightened];
  const memoryLinks = { tightBodies: true, memoryUpdates: true } as const;
  const folded = closePlacements(buildInput("register-state", memoryLinks), true);
  const earlier = [...sample, ...ordinary, ...swapped, ...registerState, ...tightened, ...folded];
  if (
    callFirst === undefined ||
    callFirst.sites.length === 0 ||
    folded.some(({ kind }) => kind === "failure")
  )
    return earlier;
  const callFirstLinks = { ...memoryLinks, callFirstReads: true } as const;
  const reads = closePlacements(buildInput("register-state", callFirstLinks), true);
  if (
    heldValues === undefined ||
    heldValues.sites.length === 0 ||
    reads.some(({ kind }) => kind === "failure")
  )
    return [...earlier, ...reads];
  const heldForms = closePlacements(
    buildInput("register-state", { ...callFirstLinks, heldForms: true }),
    true,
  );
  if (publication === undefined || heldForms.some(({ kind }) => kind === "failure"))
    return [...earlier, ...reads, ...heldForms];
  const publicationLinks = {
    ...callFirstLinks,
    publicationReads: true,
    heldForms: (heldAfterPublication?.sites.length ?? 0) > 0,
  } as const;
  const published = closePlacements(buildInput("register-state", publicationLinks), true);
  const [lowering] = published;
  if (lowering?.kind !== "complete") return [...earlier, ...reads, ...heldForms, ...published];
  // Last, move the hottest module bytes into the borrowed bytes this lowering
  // no longer uses, and address them there.
  const residents = chooseZeroPageResidents(lowering.value, checked);
  if (residents.length === 0) return [...earlier, ...reads, ...heldForms, ...published];
  const residentLinks = { ...publicationLinks, residents };
  const residentTrials = closePlacements(buildInput("register-state", residentLinks), true);
  const prior = [...earlier, ...reads, ...heldForms, ...published, ...residentTrials];
  const [residentLowering] = residentTrials;
  if (
    residentLowering?.kind !== "complete" ||
    residentTrials.some(({ kind }) => kind === "failure")
  )
    return prior;
  const { pipeline } = residentLowering.value;
  const rewrite = specializePrivateByteArguments(
    pipeline.program,
    pipeline.lowered.program,
    pipeline.lowered.inventory,
    residentLabels(residents),
    checked.profile.cpu,
  );
  if (rewrite === undefined) return prior;
  const parameterHomes = residentLowering.value.shared.certificate.certificate.homes.filter(
    (home) => home.region === "zero-page" && rewrite.parameters.some((id) => id === home.requestId),
  );
  if (parameterHomes.length !== rewrite.parameters.length) return prior;
  privateArguments = { rewrite, homes: parameterHomes };
  const privateLinks = { ...residentLinks, privateByteArguments: true };
  const privateTrials = closePlacements(buildInput("register-state", privateLinks), true);
  const earlierTrials = [...prior, ...privateTrials];
  const [privateLowering] = privateTrials;
  if (privateLowering?.kind !== "complete" || privateTrials.some(({ kind }) => kind === "failure"))
    return earlierTrials;
  const prepared = privateLowering.value.pipeline;
  const guarded = guardSupportOnFreshFire(
    prepared.program,
    prepared.lowered.program,
    privateLowering.value.plan.sourceFacts.inputGuardFunctions ?? [],
    prepared.lowered.inventory,
    checked.profile.cpu,
  );
  const supportHome = privateLowering.value.shared.certificate.certificate.homes.find(
    ({ requestId }) => requestId === guarded?.supportHome,
  );
  if (guarded === undefined || supportHome === undefined) return earlierTrials;
  guardedSupport = { rewrite: guarded, home: supportHome };
  const guardedLinks = { ...privateLinks, guardedSupport: true };
  const guardedTrials = closePlacements(buildInput("register-state", guardedLinks), true);
  const allGuarded = [...earlierTrials, ...guardedTrials];
  if (
    residents.length !== 4 ||
    base.plan.nonLoopBundle !== "direct" ||
    base.plan.startupPolicy !== "full" ||
    base.plan.sourceFacts.omitDeadRestore !== true ||
    guardedTrials.some(({ kind }) => kind === "failure")
  )
    return allGuarded;
  for (const trial of guardedTrials) {
    if (
      trial.kind === "complete" &&
      (initializerIncumbent === undefined ||
        trial.value.cost.programBytes < initializerIncumbent.cost.programBytes)
    )
      initializerIncumbent = trial.value;
  }
  if (initializerIncumbent === undefined) return allGuarded;
  const initializerLinks = { ...guardedLinks, narrowResidentInitializers: true };
  const initializerTrials = closePlacements(buildInput("register-state", initializerLinks), true);
  const allInitializers = [...allGuarded, ...initializerTrials];
  if (
    !initializerTrials.some(({ kind }) => kind === "complete") ||
    initializerTrials.some(({ kind }) => kind === "failure")
  )
    return allInitializers;

  const memoryColumn = guardSupportOnFreshFire(
    prepared.program,
    prepared.lowered.program,
    privateLowering.value.plan.sourceFacts.inputGuardFunctions ?? [],
    prepared.lowered.inventory,
    checked.profile.cpu,
    true,
  );
  if (memoryColumn === undefined) return allInitializers;
  columnUpdates = { rewrite: memoryColumn, home: supportHome };
  const columnLinks = { ...initializerLinks, guardedColumnUpdates: true };
  const columnTrials = closePlacements(buildInput("register-state", columnLinks), true);
  const allColumns = [...allInitializers, ...columnTrials];
  if (columnTrials.some(({ kind }) => kind === "failure")) return allColumns;
  let drawingIncumbent: ClosedSizeCandidate | undefined;
  for (const trial of columnTrials) {
    if (
      trial.kind === "complete" &&
      (drawingIncumbent === undefined ||
        trial.value.cost.programBytes < drawingIncumbent.cost.programBytes)
    )
      drawingIncumbent = trial.value;
  }
  if (
    drawingIncumbent === undefined ||
    reuseHeldDrawingTile(
      drawingIncumbent.pipeline.lowered.program.functions,
      drawingIncumbent.plan.sourceFacts.heldRawRows ?? [],
    ) === undefined
  )
    return allColumns;
  const drawing = closeHeldDrawingTileCandidates(
    buildInput("register-state", { ...columnLinks, heldDrawingTile: "earliest" }),
    buildInput("register-state", { ...columnLinks, heldDrawingTile: "later" }),
    drawingIncumbent,
    validate,
  );
  const allDrawing = [...allColumns, ...drawing];
  if (drawing.some(({ kind }) => kind === "failure")) return allDrawing;
  const heldWinner = drawing.find((trial) => trial.kind === "complete");
  if (heldWinner?.kind !== "complete") return allDrawing;
  const { pipeline: drawingPipeline, plan } = heldWinner.value;
  const [player, ...others] = plan.sourceFacts.inputGuardFunctions ?? [];
  if (player === undefined || others.length !== 0) return allDrawing;
  carryProof = selectPrivateFloorCarry(
    drawingPipeline.program,
    drawingPipeline.lowered.program,
    player,
    checked.profile.cpu,
  );
  if (carryProof === undefined) return allDrawing;
  const carry = buildInput("register-state", { ...columnLinks, privateFloorCarry: player });
  const floorTrials = closeHeldDrawingTileCandidates(carry, undefined, heldWinner.value, validate);
  const allFloor = [...allDrawing, ...floorTrials];
  const [floorWinner] = floorTrials;
  if (floorWinner?.kind !== "complete") return allFloor;
  const frame = floorWinner.value.pipeline.lowered.program.functions.find(
    ({ id }) => id === delivery.frame,
  );
  const frameSource =
    frame === undefined
      ? undefined
      : carry.plan.sourceFacts.comparisonTailReturns?.find(({ id }) => id === frame.sourceFunction);
  if (frameSource === undefined) return allFloor;
  const floorPipeline = floorWinner.value.pipeline;
  frameWinProof = selectPrivateFrameWin(
    floorPipeline.program,
    { functions: carryProof.functions, startup: floorPipeline.lowered.program.startup },
    frameSource,
    carryProof,
    checked.profile.cpu,
  );
  if (frameWinProof === undefined) return allFloor;
  const frameTrial = buildInput("register-state", {
    ...columnLinks,
    privateFloorCarry: player,
    privateFrameWinCarry: frameSource,
  });
  const frameTrials = closeHeldDrawingTileCandidates(
    frameTrial,
    undefined,
    floorWinner.value,
    validate,
  );
  const [frameWinner] = frameTrials;
  if (frameWinner?.kind !== "complete") return [...allFloor, ...frameTrials];
  const drawingTrial: SizeCandidateInput = {
    ...frameTrial,
    plan: Object.freeze({
      ...frameTrial.plan,
      id: frameTrial.plan.id.replace(
        ":enemy-reversal-branch:",
        ":enemy-reversal-branch:drawing-bias-fill:",
      ),
      sourceFacts: Object.freeze({
        ...frameTrial.plan.sourceFacts,
        drawingBiasFill: true as const,
      }),
    }),
  };
  const drawings = closeHeldDrawingTileCandidates(
    drawingTrial,
    undefined,
    frameWinner.value,
    validate,
  );
  const priorFrames = [...allFloor, ...frameTrials, ...drawings];
  const [winner] = drawings;
  if (
    winner?.kind !== "complete" ||
    checked.profile.id !== "c64-pal-prg-kernal-6581" ||
    checked.snapshot.manifest.optimization !== "size" ||
    optimizationFacts.mode !== "size" ||
    optimizationFacts.hasSourceStatusSave
  )
    return priorFrames;

  // Rebuild from the pre-drawing graph, just as lowering does. The original
  // drawing remains a separately closed entrant on every ordinary refusal.
  transitionProof = selectPrivateFrameWin(
    floorPipeline.program,
    {
      functions: carryProof.functions,
      startup: floorPipeline.lowered.program.startup,
    },
    frameSource,
    carryProof,
    checked.profile.cpu,
    true,
  );
  if (transitionProof?.transitions === undefined) return priorFrames;
  const successor: SizeCandidateInput = {
    ...drawingTrial,
    plan: Object.freeze({
      ...drawingTrial.plan,
      id: drawingTrial.plan.id.replace(
        ":drawing-bias-fill:",
        ":drawing-bias-fill:private-boolean-transitions:",
      ),
      sourceFacts: Object.freeze({
        ...drawingTrial.plan.sourceFacts,
        privateBooleanTransitions: true as const,
      }),
    }),
  };
  return [
    ...priorFrames,
    ...closeHeldDrawingTileCandidates(successor, undefined, winner.value, validate),
  ];
}

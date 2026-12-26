import type { StorageClosureCertificate } from "../storage/storage-types.js";
import { isPalKernalPrg } from "../target/profile.js";
import type { TargetProfile } from "../target/profile.js";
import { selectC64KernalFacts } from "../profile/c64-kernal.js";
import { repairMachineBranches, tryPlacedPredicateReturn } from "../machine/block-layout.js";
import {
  tryDeferredTargetOrder,
  tryRasterDispatchFallthrough,
  trySharedPaletteJoin,
} from "../machine/branch-order-cost.js";
import { validateMachineProgram } from "../machine/bind.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { machineInstruction, machineSuccessors } from "../machine/lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { plainModuleBytes } from "../machine/plain-module-bytes.js";
import { helpWithContributors, projectDiagnostic } from "../project/diagnostics.js";
import type { ProjectDiagnostic } from "../project/types.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import {
  freeSourceStart,
  overlaps,
  satisfiesSourcePlacement,
  satisfiesVicFetch,
  sourceDataStart,
} from "./c64-layout-placement.js";
import { C64_STARTUP_STATE_ID, c64StartupStateObjects, bindC64StartupState } from "./startup.js";
import { continuationTarget, fallIntoNext, restorationVisible } from "./c64-layout-continuation.js";
import { layoutC64Bss } from "./c64-layout-bss.js";

/** One inclusive placed interval in the selected C64 memory map. */
export interface C64LayoutInterval {
  /** Stable source or compiler-owned identity. */
  readonly id: string;
  /** Placement ownership class. */
  readonly kind: "stub" | "code" | "immutable" | "global" | "bss" | "asset" | "sfa" | "fill";
  /** Inclusive first address. */
  readonly start: number;
  /** Inclusive last address. */
  readonly end: number;
  /** Loaded bytes, or null for storage reserved without PRG bytes. */
  readonly bytes: readonly number[] | null;
  /** True when the handler requires VIC visibility for this object. */
  readonly vicVisible?: boolean;
  /** Exact handler or source alignment in bytes. */
  readonly requiredAlignment?: number;
}

/** Inputs to deterministic final C64 layout. */
export interface C64LayoutInput {
  /** Bound structured machine program. */
  readonly program: MachineProgram;
  /** Final storage closure proof. */
  readonly certificate: StorageClosureCertificate;
  /** Exact selected C64 profile. */
  readonly profile: TargetProfile;
  /** Draft only: leave RAM function homes out while deriving their trailing free ranges. */
  readonly draftFunctionStorage?: boolean;
  /** Replay the draft's VIC-first BSS order against the final occupied map. */
  readonly bssOrder?: "vic-first";
  /** One preferred immutable sprite slot, tested without changing source placement. */
  readonly spriteReservation?: {
    readonly id: string;
    readonly start: number;
    /** Ordinary bodies offered the space before the slot first, in this order, after `main`. */
    readonly before?: readonly string[];
  };
}

/** Conflict-free selected layout or a terminal resource error without partial output. */
export type C64LayoutResult =
  | {
      readonly kind: "complete";
      readonly intervals: readonly C64LayoutInterval[];
      readonly spriteBlocks: readonly number[];
      readonly loadRange: { readonly start: number; readonly end: number };
      /**
       * Last loaded address as placed, before folded code was compacted. Another
       * layout of the same program places its code at that uncompacted size, so
       * storage must not be handed bytes below this end that compaction freed.
       */
      readonly placedLoadEnd: number;
      readonly program: MachineProgram;
      /** Present when the usual BSS order could not satisfy the VIC fetches. */
      readonly bssOrder?: "vic-first";
    }
  | {
      readonly kind: "error";
      readonly reason: string;
      readonly objectId: string | null;
      /** Complete source-linked diagnostic when the reason has one exact owner. */
      readonly diagnostic?: ProjectDiagnostic;
    };

import {
  functionBytes,
  blockBytes,
  compareIds,
  addInterval,
  dataBytes,
  storageIntervals,
  resolvePlacementTransforms,
  compactFoldedFunctions,
} from "./c64-layout-objects.js";

/**
 * Offer an alternate only when the compared bytes are private ordinary RAM
 * and there are no indirect source accesses or asynchronous program writers.
 * The bridge keeps its exact address and width; placement and the storage
 * certificate therefore still describe the entire image.
 *
 * @param layout Closed incumbent whose placement has already qualified.
 * @param checked Source program corresponding to the selected machine form.
 * @returns A validated equal-footprint layout, or the unchanged incumbent.
 */
export function tryC64PredicateReturn(
  layout: Extract<C64LayoutResult, { readonly kind: "complete" }>,
  checked: WholeProgram,
) {
  if (
    asynchronousWritersPossible(checked) ||
    [...checked.semantic.functions, ...checked.semantic.globals].some(({ blocks }) =>
      blocks.some(({ operations }) =>
        operations.some(
          ({ kind }) =>
            kind === "place-address" || kind === "memory-read" || kind === "memory-write",
        ),
      ),
    )
  )
    return layout;
  const program = tryPlacedPredicateReturn(checked, layout.program, plainModuleBytes(checked));
  if (program === layout.program || !validateMachineProgram(program)) return layout;
  return Object.freeze({ ...layout, program });
}

/**
 * Place one contiguous startup path and reject an out-of-range relative edge.
 * Extra loop blocks are short by construction; long-branch repair would move bytes
 * after the path and is intentionally not guessed here.
 */
function placeStartupPath(
  blocks: readonly MachineBlock[],
  origin: number,
): readonly MachineBlock[] | null {
  const labels = new Map<string, number>();
  let cursor = origin;
  for (const block of blocks) {
    const bytes = blockBytes(block);
    if (bytes === null || labels.has(block.label)) return null;
    labels.set(block.label, cursor);
    cursor += bytes;
  }
  for (const block of blocks) {
    const terminator = block.terminator;
    if (terminator.kind !== "branch") continue;
    const target = labels.get(terminator.target);
    const fallthrough = labels.get(terminator.fallthrough);
    const instructions = block.instructions.reduce((sum, item) => sum + item.cost.bytes, 0);
    const distance =
      target === undefined ? 0 : target - (labels.get(block.label)! + instructions + 2);
    if (target === undefined || fallthrough === undefined || distance < -128 || distance > 127)
      return null;
  }
  let placed = origin;
  return Object.freeze(
    blocks.map((block) => {
      const result = Object.freeze({ ...block, origin: placed });
      placed += blockBytes(block)!;
      return result;
    }),
  );
}

/** Add the zero-filled remainder of one active screen's complete 1 KiB block. */
function addScreenTail(
  intervals: C64LayoutInterval[],
  start: number,
  payloadBytes: number,
): boolean {
  if (payloadBytes >= 1024) return true;
  const tailStart = start + payloadBytes;
  const pointerStart = start + 0x3f8;
  if (tailStart < pointerStart) {
    if (
      !addInterval(intervals, {
        id: `screen.${start.toString(16)}.tail`,
        kind: "fill",
        start: tailStart,
        end: pointerStart - 1,
        bytes: Object.freeze(new Array<number>(pointerStart - tailStart).fill(0)),
      })
    ) {
      return false;
    }
  }
  const pointerTableStart = Math.max(tailStart, pointerStart);
  return addInterval(intervals, {
    id: `screen.${start.toString(16)}.pointer-table`,
    kind: "fill",
    start: pointerTableStart,
    end: start + 0x3ff,
    bytes: Object.freeze(new Array<number>(start + 0x400 - pointerTableStart).fill(0)),
  });
}

/** Fill one loaded gap with zero bytes. */
function addLoadedFill(intervals: C64LayoutInterval[], start: number, end: number): boolean {
  return addInterval(intervals, {
    id: `fill.${start.toString(16)}`,
    kind: "fill",
    start,
    end,
    bytes: Object.freeze(new Array<number>(end - start + 1).fill(0)),
  });
}

/** Rebuild loaded code intervals and gap fill after post-layout function compaction. */
function finalizeCompactedIntervals(
  intervals: readonly C64LayoutInterval[],
  program: MachineProgram,
): readonly C64LayoutInterval[] | null {
  const pieces: { start: number; end: number }[] = [];
  for (const fn of [program.startup, ...program.functions]) {
    for (const block of fn.blocks) {
      if (block.origin === undefined) continue;
      const bytes = blockBytes(block);
      if (bytes === null) return null;
      if (bytes > 0) pieces.push({ start: block.origin, end: block.origin + bytes - 1 });
    }
  }
  pieces.sort((left, right) => left.start - right.start);
  const merged: { start: number; end: number }[] = [];
  for (const piece of pieces) {
    const last = merged.at(-1);
    if (last !== undefined && piece.start <= last.end + 1) {
      last.end = Math.max(last.end, piece.end);
    } else {
      merged.push({ ...piece });
    }
  }
  const result = intervals.filter(
    (interval) => interval.kind !== "code" && !interval.id.startsWith("fill."),
  );
  for (const [index, piece] of merged.entries()) {
    const id = index === 0 ? "program.code" : `program.code.${index}`;
    if (
      !addInterval(result, {
        id,
        kind: "code",
        start: piece.start,
        end: piece.end,
        bytes: Object.freeze(new Array<number>(piece.end - piece.start + 1).fill(0)),
      })
    ) {
      return null;
    }
  }
  const loaded = result
    .filter(({ bytes }) => bytes !== null)
    .sort((left, right) => left.start - right.start);
  if (loaded.length === 0) return null;
  let nextLoaded = loaded[0]!.end + 1;
  for (const interval of loaded.slice(1)) {
    if (interval.start > nextLoaded && !addLoadedFill(result, nextLoaded, interval.start - 1))
      return null;
    nextLoaded = Math.max(nextLoaded, interval.end + 1);
  }
  return Object.freeze(
    result.sort((left, right) => left.start - right.start || compareIds(left, right)),
  );
}

/**
 * Place startup/code, data, final SFA homes and VIC-visible sprite data deterministically.
 * @param input Bound program, final certificate and exact selected profile.
 * @returns One conflict-free layout with explicit loaded fill.
 */
export function layoutC64Program(input: C64LayoutInput): C64LayoutResult {
  if (
    selectC64KernalFacts(input.profile.id) === null ||
    !input.certificate.closed ||
    input.certificate.profileId !== input.profile.id
  ) {
    return Object.freeze({ kind: "error", reason: "profile-or-certificate", objectId: null });
  }
  const boundStartup = bindC64StartupState(input.program, input.certificate.homes, input.profile);
  if (boundStartup === null) {
    return Object.freeze({ kind: "error", reason: "invalid-data", objectId: C64_STARTUP_STATE_ID });
  }
  input = { ...input, program: boundStartup };
  let intervals: C64LayoutInterval[] = [];
  const stubBytes = Object.freeze([
    0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00,
  ]);
  addInterval(intervals, {
    id: "basic.stub",
    kind: "stub",
    start: 0x0801,
    end: 0x080c,
    bytes: stubBytes,
  });
  const startupBlocks = input.program.startup.blocks;
  const entryIndex = startupBlocks.findIndex(({ label }) => label === "startup.entry");
  const restoreIndex = startupBlocks.findIndex(({ label }) => label === "startup.restore");
  const restoreOmitted =
    input.profile.machine.ownership === "cooperative" &&
    input.program.c64Startup?.restoreRequired === false;
  if (
    entryIndex !== 0 ||
    (restoreOmitted
      ? restoreIndex !== -1
      : restoreIndex <= 0 || restoreIndex >= startupBlocks.length)
  ) {
    return Object.freeze({ kind: "error", reason: "invalid-code-size", objectId: null });
  }
  const partition = restoreOmitted ? startupBlocks.length : restoreIndex;
  const entryBlocks = startupBlocks.slice(0, partition);
  const restoreBlocks = startupBlocks.slice(partition);
  if (restoreOmitted) {
    // Rebinding reconstructs startup, but it must not hide stale references in a
    // selected function. Even an unreachable address operand would dangle later.
    const namesRestore = (label: string): boolean =>
      label === "startup.restore" || label.startsWith("startup.restore.");
    if (
      [input.program.startup, ...input.program.functions].some(
        (fn) =>
          namesRestore(fn.id) ||
          fn.blocks.some(
            (block) =>
              namesRestore(block.label) ||
              machineSuccessors(block).some(namesRestore) ||
              block.instructions.some(
                (instruction) =>
                  instruction.operand?.kind === "label" && namesRestore(instruction.operand.label),
              ),
          ),
      )
    )
      return Object.freeze({
        kind: "error",
        reason: "invalid-code-size",
        objectId: "startup.restore",
      });
  }
  const startupLabels = new Set(startupBlocks.map(({ label }) => label));
  if (startupLabels.size !== startupBlocks.length) {
    return Object.freeze({ kind: "error", reason: "invalid-code-size", objectId: null });
  }
  const entrySizes = entryBlocks.map(blockBytes);
  const restoreSizes = restoreBlocks.map(blockBytes);
  if (entrySizes.some((bytes) => bytes === null) || restoreSizes.some((bytes) => bytes === null)) {
    return Object.freeze({ kind: "error", reason: "invalid-code-size", objectId: null });
  }
  const entryBaseBytes = entrySizes.reduce<number>((sum, bytes) => sum + bytes!, 0);
  const restoreBytes = restoreSizes.reduce<number>((sum, bytes) => sum + bytes!, 0);
  if (!restoreOmitted && restoreBytes <= 0) {
    return Object.freeze({
      kind: "error",
      reason: "invalid-code-size",
      objectId: "startup.restore",
    });
  }
  const mainTargets = entryBlocks.flatMap(({ terminator }) =>
    terminator.kind === "fallthrough" && !startupLabels.has(terminator.target)
      ? [terminator.target]
      : [],
  );
  if (mainTargets.length !== 1) {
    return Object.freeze({ kind: "error", reason: "invalid-code-size", objectId: null });
  }
  const mainTarget = mainTargets[0]!;
  const mainFunction = input.program.functions.find(({ id }) => id === mainTarget);
  const mainBytes = mainFunction === undefined ? null : functionBytes(mainFunction);
  const entryEnd = input.profile.packager.startupAddress + entryBaseBytes;
  const entryMain =
    mainFunction === undefined ? null : repairMachineBranches(mainFunction, entryEnd);
  const sfaIntervals = storageIntervals(
    input.draftFunctionStorage
      ? {
          ...input.certificate,
          homes: input.certificate.homes.filter(({ region }) => region === "zero-page"),
        }
      : input.certificate,
  );
  if (sfaIntervals === null) {
    return Object.freeze({ kind: "error", reason: "sfa-conflict", objectId: null });
  }
  const fixedData = input.program.data
    .filter(({ zeropage, placement }) => !zeropage && placement?.at != null)
    .map(({ id, bytes, placement, vicScreenRole }) => ({
      id,
      start: placement!.at!,
      end: placement!.at! + (vicScreenRole === true ? 1024 : bytes.length) - 1,
    }));
  const reservation = input.spriteReservation;
  if (reservation !== undefined) {
    const object = input.program.data.find(({ id }) => id === reservation.id);
    if (
      object?.kind !== "immutable" ||
      object.placement?.at != null ||
      object.vicFetch?.field !== "vic-sprite-block"
    ) {
      return Object.freeze({ kind: "error", reason: "source-placement", objectId: reservation.id });
    }
    fixedData.push({ ...reservation, end: reservation.start + object.bytes.length - 1 });
  }
  const fixedFunctions = new Map<
    string,
    Extract<ReturnType<typeof repairMachineBranches>, { kind: "complete" }>
  >();
  for (const fn of input.program.functions) {
    if (fn.placement?.at == null) continue;
    const repaired = repairMachineBranches(fn, fn.placement.at);
    if (repaired.kind === "error") {
      return Object.freeze({ kind: "error", reason: "branch-layout", objectId: fn.id });
    }
    fixedFunctions.set(fn.id, repaired);
  }
  const fixedCode = [...fixedFunctions].map(([id, repaired]) => ({
    id,
    start: repaired.function.origin!,
    end: repaired.function.origin! + repaired.byteLength - 1,
  }));
  const mainAtEntry =
    mainFunction !== undefined &&
    mainBytes !== null &&
    entryMain?.kind === "complete" &&
    sourceDataStart(entryEnd, mainBytes, 1, mainFunction.placement) === entryEnd &&
    ![...fixedData, ...fixedCode.filter(({ id }) => id !== mainTarget)].some((interval) =>
      overlaps(entryEnd, entryEnd + entryMain.byteLength - 1, interval.start, interval.end),
    );
  const needsMainJump = mainFunction !== undefined && !mainAtEntry;
  const entryPath = needsMainJump
    ? entryBlocks.map((block, index) =>
        index === entryBlocks.length - 1
          ? Object.freeze({
              ...block,
              terminator: Object.freeze({
                kind: "jump" as const,
                opcode: "jmp" as const,
                target: mainTarget,
                cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
              }),
            })
          : block,
      )
    : entryBlocks;
  const entryBytes = entryPath
    .map(blockBytes)
    .reduce<
      number | null
    >((sum, bytes) => (sum === null || bytes === null ? null : sum + bytes), 0);
  if (entryBytes === null) {
    return Object.freeze({ kind: "error", reason: "invalid-code-size", objectId: null });
  }
  const placedEntry = placeStartupPath(entryPath, input.profile.packager.startupAddress);
  if (placedEntry === null) {
    return Object.freeze({ kind: "error", reason: "branch-layout", objectId: "startup.entry" });
  }
  const preferred = new Map((reservation?.before ?? []).map((id, index) => [id, index]));
  const orderedFunctions = [...input.program.functions].sort((left, right) => {
    if (left.id === mainTarget) return -1;
    if (right.id === mainTarget) return 1;
    // Publish the low-$47 NMI wrapper before ordinary bodies so later first-fit
    // placement can occupy the alignment gap with real code instead of fill.
    if (left.nmiPublicationEntry === true && right.nmiPublicationEntry !== true) return -1;
    if (right.nmiPublicationEntry === true && left.nmiPublicationEntry !== true) return 1;
    // Bodies chosen to precede a reserved sprite slot are offered its space first.
    return (preferred.get(left.id) ?? preferred.size) - (preferred.get(right.id) ?? preferred.size);
  });
  const codePieces: { start: number; end: number }[] = [
    {
      start: input.profile.packager.startupAddress,
      end: input.profile.packager.startupAddress + entryBytes - 1,
    },
  ];
  const fixedReservations = [...fixedData, ...fixedCode, ...sfaIntervals];
  const repairedById = new Map<string, MachineFunction>();
  /** Each placed ordinary body's own code piece, so a continuation can shorten it. */
  const pieceOf = new Map<string, { start: number; end: number }>();
  let placedRestore: readonly MachineBlock[] | null = null;
  /** Placed bodies whose continuations wait for the NMI publication entries. */
  const deferred: string[] = [];
  const publishesNmi = orderedFunctions.some((fn) => fn.nmiPublicationEntry === true);
  /**
   * Place what a body continues into directly after it, link by link.
   *
   * A link is taken only when the target fits at exactly that address; the body
   * then loses its closing jump and control falls into the target. When it does
   * not fit, the jump stays and the target is placed like any other body. Fixed
   * bodies start no chain: what follows them could only extend the program
   * past the gap it fills today.
   */
  const placeContinuations = (first: string): void => {
    let tail = first;
    for (;;) {
      const body = repairedById.get(tail)!;
      const target = continuationTarget(body);
      const piece = pieceOf.get(tail);
      if (target === undefined || piece === undefined) return;
      const at = piece.end + 1 - 3;
      const occupied = () => [...codePieces, ...fixedReservations];
      if (target === "startup.restore") {
        if (restoreOmitted || placedRestore !== null || !restorationVisible(at, restoreBytes))
          return;
        piece.end -= 3;
        const placed =
          freeSourceStart(at, restoreBytes, 1, undefined, occupied(), input.profile) === at
            ? placeStartupPath(restoreBlocks, at)
            : null;
        if (placed === null) {
          piece.end += 3;
          return;
        }
        repairedById.set(tail, fallIntoNext(body));
        codePieces.push({ start: at, end: at + restoreBytes - 1 });
        placedRestore = placed;
        return;
      }
      const next = orderedFunctions.find(({ id }) => id === target);
      if (
        next === undefined ||
        next.id === mainTarget ||
        next.nmiPublicationEntry === true ||
        repairedById.has(next.id) ||
        fixedFunctions.has(next.id)
      )
        return;
      const repaired = repairMachineBranches(next, at);
      if (repaired.kind === "error") return;
      piece.end -= 3;
      if (
        freeSourceStart(at, repaired.byteLength, 1, next.placement, occupied(), input.profile) !==
        at
      ) {
        piece.end += 3;
        return;
      }
      repairedById.set(tail, fallIntoNext(body));
      const nextPiece = { start: at, end: at + repaired.byteLength - 1 };
      codePieces.push(nextPiece);
      pieceOf.set(next.id, nextPiece);
      repairedById.set(next.id, repaired.function);
      tail = next.id;
    }
  };
  const nmiAdapters = new Set<string>();
  for (const fn of orderedFunctions) {
    const fixed = fixedFunctions.get(fn.id);
    if (fixed === undefined) continue;
    const origin = fixed.function.origin!;
    if (
      !satisfiesSourcePlacement(origin, fixed.byteLength, fn.placement, input.profile) ||
      [...codePieces, ...fixedReservations.filter(({ id }) => id !== fn.id)].some((interval) =>
        overlaps(origin, origin + fixed.byteLength - 1, interval.start, interval.end),
      )
    )
      return Object.freeze({ kind: "error", reason: "source-placement", objectId: fn.id });
    codePieces.push({ start: origin, end: origin + fixed.byteLength - 1 });
    repairedById.set(fn.id, fixed.function);
    if (fn.nmiPublicationEntry && (origin & 0xff) !== 0x47) nmiAdapters.add(fn.id);
  }
  for (const fn of orderedFunctions) {
    if (repairedById.has(fn.id)) continue;
    const estimate = repairMachineBranches(fn, entryEnd);
    if (estimate.kind === "error") {
      return Object.freeze({ kind: "error", reason: "branch-layout", objectId: fn.id });
    }
    let origin = freeSourceStart(
      input.profile.packager.startupAddress + entryBytes,
      estimate.byteLength,
      1,
      fn.placement,
      [...codePieces, ...fixedReservations],
      input.profile,
      fn.nmiPublicationEntry === true,
    );
    if (origin === null && fn.nmiPublicationEntry) {
      origin = freeSourceStart(
        input.profile.packager.startupAddress + entryBytes,
        estimate.byteLength,
        1,
        fn.placement,
        [...codePieces, ...fixedReservations],
        input.profile,
      );
      nmiAdapters.add(fn.id);
    }
    if (origin === null || (fn.id === mainTarget && !needsMainJump && origin !== entryEnd)) {
      return Object.freeze({ kind: "error", reason: "source-placement", objectId: fn.id });
    }
    const repaired = repairMachineBranches(fn, origin);
    if (repaired.kind === "error" || repaired.byteLength !== estimate.byteLength)
      return Object.freeze({ kind: "error", reason: "branch-layout", objectId: fn.id });
    const piece = { start: origin, end: origin + repaired.byteLength - 1 };
    codePieces.push(piece);
    pieceOf.set(fn.id, piece);
    repairedById.set(fn.id, repaired.function);
    // An NMI publication entry, and the three-byte adapter it may need at a
    // $xx47 address, take the gaps after the entry function first; chains wait
    // until both are placed.
    if (publishesNmi) deferred.push(fn.id);
    else placeContinuations(fn.id);
  }
  for (const id of nmiAdapters) {
    const wrapper = repairedById.get(id)!;
    const origin = freeSourceStart(
      input.profile.packager.startupAddress + entryBytes,
      3,
      1,
      undefined,
      [...codePieces, ...fixedReservations],
      input.profile,
      true,
    );
    if (origin === null)
      return Object.freeze({ kind: "error", reason: "source-placement", objectId: id });
    const body = wrapper.blocks[0]!;
    const entry = Object.freeze({
      label: `${body.label}.nmi-publication`,
      origin,
      instructions: Object.freeze([
        machineInstruction(
          input.profile.cpu,
          "jmp",
          "absolute",
          Object.freeze({ kind: "label", label: body.label }),
          [],
        ),
      ]),
      terminator: Object.freeze({ kind: "unreachable" as const }),
    });
    // The body already passed its complete source constraints. This immutable
    // entry owns no function storage; both pieces retain one source/debug owner.
    repairedById.set(
      id,
      Object.freeze({
        ...wrapper,
        origin,
        blocks: Object.freeze([entry, ...wrapper.blocks]),
      }),
    );
    codePieces.push({ start: origin, end: origin + 2 });
  }
  for (const id of deferred.splice(0)) placeContinuations(id);
  const repairedFunctions = orderedFunctions.map((fn) => repairedById.get(fn.id)!);
  if (!restoreOmitted && placedRestore === null) {
    const restoreOrigin = freeSourceStart(
      input.profile.packager.startupAddress + entryBytes,
      restoreBytes,
      1,
      undefined,
      [...codePieces, ...fixedReservations],
      input.profile,
    );
    if (restoreOrigin === null) {
      return Object.freeze({ kind: "error", reason: "code-conflict", objectId: "startup.restore" });
    }
    codePieces.push({ start: restoreOrigin, end: restoreOrigin + restoreBytes - 1 });
    const placed = placeStartupPath(restoreBlocks, restoreOrigin);
    if (placed === null) {
      return Object.freeze({ kind: "error", reason: "branch-layout", objectId: "startup.restore" });
    }
    placedRestore = placed;
  }
  const placedStartup = Object.freeze({
    ...input.program.startup,
    origin: input.profile.packager.startupAddress,
    blocks: Object.freeze([...placedEntry, ...(placedRestore ?? [])]),
  });
  const [expectedStartupState] = c64StartupStateObjects(
    input.program.c64Startup,
    placedStartup,
    input.profile.machine.ownership,
  );
  const suppliedStartupState = input.program.data.find(({ id }) => id === C64_STARTUP_STATE_ID);
  if (
    suppliedStartupState !== undefined &&
    (suppliedStartupState.kind !== expectedStartupState?.kind ||
      suppliedStartupState.alignment !== expectedStartupState.alignment ||
      suppliedStartupState.bytes.length !== expectedStartupState.bytes.length ||
      suppliedStartupState.bytes.some((byte) => byte !== 0))
  ) {
    return Object.freeze({
      kind: "error",
      reason: "invalid-data",
      objectId: C64_STARTUP_STATE_ID,
    });
  }
  const laidOutProgram: MachineProgram = Object.freeze({
    ...input.program,
    startup: placedStartup,
    functions: Object.freeze(repairedFunctions),
    data:
      suppliedStartupState === undefined && expectedStartupState !== undefined
        ? Object.freeze([...input.program.data, expectedStartupState])
        : input.program.data,
  });
  const codeGroups: { start: number; end: number }[] = [];
  // A body that only falls into the next one occupies no bytes of its own.
  const occupiedPieces = codePieces.filter(({ start, end }) => end >= start);
  for (const piece of occupiedPieces.sort((left, right) => left.start - right.start)) {
    const last = codeGroups.at(-1);
    if (last !== undefined && piece.start === last.end + 1) last.end = piece.end;
    else codeGroups.push({ ...piece });
  }
  for (const [index, group] of codeGroups.entries()) {
    const id = index === 0 ? "program.code" : `program.code.${index}`;
    if (
      !addInterval(intervals, {
        id,
        kind: "code",
        start: group.start,
        end: group.end,
        bytes: Object.freeze(new Array<number>(group.end - group.start + 1).fill(0)),
      })
    )
      return Object.freeze({ kind: "error", reason: "code-conflict", objectId: id });
  }
  for (const interval of sfaIntervals) {
    if (!addInterval(intervals, interval)) {
      return Object.freeze({ kind: "error", reason: "sfa-conflict", objectId: interval.id });
    }
  }

  const zeroPageData = laidOutProgram.data.filter(({ zeropage }) => zeropage).sort(compareIds);
  for (const data of zeroPageData) {
    const bytes = dataBytes(data);
    if (
      data.kind !== "bss" ||
      bytes === null ||
      bytes.length === 0 ||
      bytes.some((byte) => byte !== 0)
    ) {
      return Object.freeze({ kind: "error", reason: "source-placement", objectId: data.id });
    }
    let placed = false;
    for (const region of input.profile.storage.zeroPage) {
      let start = sourceDataStart(region.start, bytes.length, data.alignment, data.placement);
      while (start !== null && start + bytes.length - 1 <= region.end) {
        if (start < region.start) break;
        const end = start + bytes.length - 1;
        const crossing = intervals.find((interval) =>
          overlaps(start!, end, interval.start, interval.end),
        );
        if (crossing === undefined) {
          const placement = data.placement;
          if (
            placement !== undefined &&
            (start % placement.align !== 0 ||
              (placement.noCross !== null &&
                Math.floor(start / placement.noCross) !== Math.floor(end / placement.noCross)) ||
              placement.region !== null)
          )
            break;
          placed = addInterval(intervals, {
            id: data.id,
            kind: "bss",
            start,
            end,
            bytes: null,
          });
          break;
        }
        if (data.placement?.at !== null && data.placement?.at !== undefined) break;
        start = sourceDataStart(crossing.end + 1, bytes.length, data.alignment, data.placement);
      }
      if (placed) break;
    }
    if (!placed) {
      return Object.freeze({ kind: "error", reason: "source-placement", objectId: data.id });
    }
  }

  const nonAssets = laidOutProgram.data
    .filter(
      ({ kind, zeropage, vicSpriteBlocks }) =>
        (kind !== "asset" || vicSpriteBlocks === false) && kind !== "bss" && !zeropage,
    )
    .sort((left, right) => {
      const leftFixed = left.placement?.at != null;
      const rightFixed = right.placement?.at != null;
      return leftFixed === rightFixed ? compareIds(left, right) : leftFixed ? -1 : 1;
    });
  let cursor: number = input.profile.packager.startupAddress;
  for (const data of nonAssets) {
    const bytes = dataBytes(data);
    if (
      bytes === null ||
      !Number.isInteger(data.alignment) ||
      data.alignment <= 0 ||
      (data.alignment & (data.alignment - 1)) !== 0 ||
      (data.vicConsumerBytes !== undefined && bytes.length < data.vicConsumerBytes)
    ) {
      return Object.freeze({ kind: "error", reason: "invalid-data", objectId: data.id });
    }
    const screenRole = data.vicScreenRole === true;
    const placementBytes = screenRole ? 1024 : bytes.length;
    if (
      data.placement?.at == null &&
      placementBytes > input.profile.packager.residentEnd - input.profile.packager.residentStart + 1
    )
      return Object.freeze({ kind: "error", reason: "resident-range", objectId: null });
    const placement =
      reservation?.id === data.id
        ? {
            align: data.alignment,
            noCross: null,
            region: null,
            ...data.placement,
            at: reservation.start,
          }
        : data.placement;
    const fixed = placement?.at != null;
    const visible = data.vicVisible === true;
    const occupied: { readonly start: number; readonly end: number }[] = fixed
      ? [...intervals]
      : [...intervals, ...fixedData];
    if (visible) {
      occupied.push(
        {
          start: input.profile.machine.characterRomStart,
          end: input.profile.machine.characterRomEnd,
        },
        {
          start: input.profile.machine.screenAddress,
          end: input.profile.machine.screenEnd,
        },
      );
    }
    // Hardware-constrained data searches the whole legal VIC window instead of
    // waiting behind ordinary code/data. This keeps feasibility independent of
    // content-hash ordering and honors R6.39's no-hidden-code-priority rule.
    const searchStart =
      visible && !fixed
        ? Math.max(input.profile.machine.vicBankStart, input.profile.packager.residentStart)
        : visible
          ? Math.max(cursor, input.profile.machine.vicBankStart)
          : cursor;
    const start = freeSourceStart(
      searchStart,
      placementBytes,
      data.alignment,
      placement,
      occupied,
      input.profile,
      false,
      data.vicFetch,
    );
    if (
      start === null ||
      (visible &&
        (start < input.profile.machine.vicBankStart ||
          start + placementBytes - 1 > input.profile.machine.vicBankEnd)) ||
      !satisfiesVicFetch(start, data.vicFetch, input.profile)
    ) {
      // An address the author fixed either satisfies the chip's requirement or it
      // does not, and that is knowable here. When it does, the conflict is the
      // storage already at that address, and reporting a visibility failure would
      // blame a requirement the address meets.
      const fixedAt = data.placement?.at;
      const fixedSatisfies =
        fixedAt !== null &&
        fixedAt !== undefined &&
        satisfiesVicFetch(fixedAt, data.vicFetch, input.profile) &&
        (!visible ||
          (fixedAt >= input.profile.machine.vicBankStart &&
            fixedAt + placementBytes - 1 <= input.profile.machine.vicBankEnd));
      return Object.freeze({
        kind: "error",
        reason:
          (visible || data.vicFetch !== undefined) && !fixedSatisfies
            ? "vic-visibility"
            : "source-placement",
        objectId: data.id,
      });
    }
    if (
      bytes.length > 0 &&
      !addInterval(intervals, {
        id: data.id,
        kind: data.kind,
        start,
        end: start + bytes.length - 1,
        bytes,
        ...(data.vicVisible === true ? { vicVisible: true } : {}),
        requiredAlignment: data.alignment,
      })
    ) {
      return Object.freeze({ kind: "error", reason: "data-conflict", objectId: data.id });
    }
    if (screenRole && !addScreenTail(intervals, start, bytes.length)) {
      return Object.freeze({ kind: "error", reason: "data-conflict", objectId: data.id });
    }
    if (!fixed) cursor = Math.max(cursor, start + placementBytes);
  }

  const spriteBlocks: number[] = [];
  const assets = laidOutProgram.data
    .filter(({ kind, vicSpriteBlocks }) => kind === "asset" && vicSpriteBlocks !== false)
    .sort(compareIds);
  for (const asset of assets) {
    const bytes = dataBytes(asset);
    if (bytes === null || bytes.length === 0 || bytes.length % 64 !== 0) {
      return Object.freeze({ kind: "error", reason: "invalid-asset", objectId: asset.id });
    }
    // An active screen owns its complete 1 KiB block: 1,000 payload bytes,
    // 16 zero bytes in the same block and the final eight pointer bytes.
    const screenRole = asset.vicScreenRole === true;
    const placementBytes = screenRole ? 1024 : bytes.length;
    const occupied: { readonly start: number; readonly end: number }[] = [
      ...intervals,
      // A fixed sprite is its own placement request; its reserved range must not
      // be mistaken for a conflicting object while it is being placed.
      ...fixedData.filter(({ id }) => id !== asset.id),
      {
        start: input.profile.machine.characterRomStart,
        end: input.profile.machine.characterRomEnd,
      },
      {
        start: input.profile.machine.screenAddress,
        end: input.profile.machine.screenEnd,
      },
    ];
    const candidate = (from: number): number | null => {
      const value = freeSourceStart(
        from,
        placementBytes,
        Math.max(64, asset.placement?.align ?? 1),
        asset.placement,
        occupied,
        input.profile,
      );
      return value !== null &&
        value >= input.profile.machine.vicBankStart &&
        value + placementBytes - 1 <= input.profile.machine.vicBankEnd
        ? value
        : null;
    };
    const start =
      candidate(
        Math.max(input.profile.machine.spriteStart, input.profile.packager.residentStart),
      ) ??
      candidate(Math.max(input.profile.machine.vicBankStart, input.profile.packager.residentStart));
    const end = start === null ? -1 : start + bytes.length - 1;
    if (start === null) {
      return Object.freeze({ kind: "error", reason: "vic-visibility", objectId: asset.id });
    }
    if (
      !addInterval(intervals, {
        id: asset.id,
        kind: "asset",
        start,
        end,
        bytes,
        vicVisible: true,
        requiredAlignment: 64,
      })
    ) {
      return Object.freeze({ kind: "error", reason: "asset-conflict", objectId: asset.id });
    }
    if (screenRole && !addScreenTail(intervals, start, bytes.length)) {
      return Object.freeze({ kind: "error", reason: "asset-conflict", objectId: asset.id });
    }
    for (let offset = 0; offset < bytes.length; offset += 64) {
      spriteBlocks.push((start - input.profile.machine.vicBankStart + offset) / 64);
    }
  }

  const loadedBeforeFill = [...intervals]
    .filter(({ bytes }) => bytes !== null)
    .sort((left, right) => left.start - right.start);
  let nextLoaded = loadedBeforeFill[0]!.end + 1;
  for (const interval of loadedBeforeFill.slice(1)) {
    if (interval.start > nextLoaded && !addLoadedFill(intervals, nextLoaded, interval.start - 1))
      return Object.freeze({ kind: "error", reason: "fill-conflict", objectId: interval.id });
    nextLoaded = interval.end + 1;
  }

  const bss = layoutC64Bss(
    laidOutProgram.data,
    intervals,
    nextLoaded,
    input.profile,
    input.bssOrder,
  );
  if (bss.kind === "error") return bss;
  intervals = bss.intervals;

  const ordered = Object.freeze(
    [...intervals].sort((left, right) => left.start - right.start || compareIds(left, right)),
  );
  const loaded = ordered.filter(({ bytes }) => bytes !== null);
  if (
    loaded.some(
      ({ start, end }) =>
        start < input.profile.packager.residentStart || end > input.profile.packager.residentEnd,
    ) ||
    ordered.some(
      ({ kind, start, end }) =>
        kind === "bss" &&
        (start < input.profile.packager.residentStart ||
          end > input.profile.packager.residentEnd) &&
        !input.profile.storage.zeroPage.some(
          (region) => start >= region.start && end <= region.end,
        ),
    )
  ) {
    return Object.freeze({ kind: "error", reason: "resident-range", objectId: null });
  }
  const resolved = resolvePlacementTransforms(laidOutProgram, ordered, input.profile);
  if (resolved.kind === "error") {
    return Object.freeze({
      kind: "error",
      reason: "placement-transform",
      objectId: null,
      diagnostic: projectDiagnostic(
        "E10273",
        resolved.message.startsWith("Cannot place")
          ? resolved.message
          : `Cannot place 'VIC field' — ${resolved.message}; change the field address or placement constraint`,
        resolved.source,
        null,
        [],
        helpWithContributors(resolved.help, resolved.contributors),
      ),
    });
  }
  if (
    resolved.program.storageInventoryHash !== undefined &&
    !validateMachineProgram(resolved.program)
  ) {
    return Object.freeze({ kind: "error", reason: "placement-transform", objectId: null });
  }
  const compacted = compactFoldedFunctions(resolved.program, input.profile.cpu);
  if (compacted.storageInventoryHash !== undefined && !validateMachineProgram(compacted)) {
    return Object.freeze({ kind: "error", reason: "placement-transform", objectId: null });
  }
  const finalIntervals = finalizeCompactedIntervals(ordered, compacted);
  if (finalIntervals === null) {
    return Object.freeze({ kind: "error", reason: "code-conflict", objectId: null });
  }
  const finalLoaded = finalIntervals.filter(({ bytes }) => bytes !== null);
  return Object.freeze({
    kind: "complete",
    intervals: finalIntervals,
    spriteBlocks: Object.freeze(spriteBlocks),
    loadRange: Object.freeze({
      start: finalLoaded[0]!.start,
      end: finalLoaded.at(-1)!.end,
    }),
    placedLoadEnd: loaded.at(-1)!.end,
    program: Object.freeze({
      ...compacted,
      cycleStorage: input.certificate,
      cycleData: Object.freeze(
        finalIntervals
          .filter((interval) => compacted.data.some((data) => data.id === interval.id))
          .map(({ id, start }) => Object.freeze([id, start] as const)),
      ),
    }),
    ...(bss.order === undefined ? {} : { bssOrder: bss.order }),
  });
}

type CompleteLayout = Extract<C64LayoutResult, { readonly kind: "complete" }>;

/** Recover the sole admitted raster body from the corresponding closed layouts. */
function rasterMain(layout: CompleteLayout, bound: MachineProgram, profile: TargetProfile) {
  const original = bound.functions[0];
  const baseline = layout.program.functions[0];
  if (
    !isPalKernalPrg(profile) ||
    original?.mayReorderRasterMain !== true ||
    baseline === undefined ||
    bound.c64Startup?.restoreRequired !== false ||
    bound.c64Startup.mainLabel !== original.id ||
    baseline.id !== original.id ||
    bound.functions.length !== 1 ||
    layout.program.functions.length !== 1
  )
    return null;
  return { original, baseline };
}

/** Rebuild code and fill for a validated order while retaining every other reservation. */
function publishRasterOrder(
  layout: CompleteLayout,
  baseline: MachineFunction,
  next: MachineFunction,
): CompleteLayout {
  if (next === baseline) return layout;
  const program = Object.freeze({ ...layout.program, functions: Object.freeze([next]) });
  if (!validateMachineProgram(program)) return layout;
  const intervals = finalizeCompactedIntervals(layout.intervals, program);
  if (intervals === null) return layout;
  const loaded = intervals.filter(({ bytes }) => bytes !== null);
  if (loaded[0]?.start !== layout.loadRange.start || loaded.at(-1)?.end !== layout.loadRange.end)
    return layout;
  return Object.freeze({ ...layout, intervals, program });
}

/**
 * Try a shorter branch order inside an already validated cooperative layout.
 * Smaller code can grow existing padding. Moving the load extent would change
 * the RAM available for the storage certificate, so that alternative is declined.
 * @param layout Validated final layout after ordinary branch repair and VIC folding.
 * @param bound Corresponding pre-placement machine program with certified operands.
 * @param profile Original profile used for branch fetch and RAM validation.
 * @returns The alternate layout or the unchanged original result.
 * @example const finalLayout = reorderC64RasterMain(layout, bound.program, profile);
 */
export function reorderC64RasterMain(
  layout: CompleteLayout,
  bound: MachineProgram,
  profile: TargetProfile,
): CompleteLayout {
  const admitted = rasterMain(layout, bound, profile);
  if (admitted === null) return layout;
  const { original, baseline } = admitted;
  const bytes = functionBytes(baseline);
  if (bytes === null) return layout;
  const next = tryDeferredTargetOrder(original, baseline, bytes, profile.packager.residentEnd);
  return publishRasterOrder(layout, baseline, next);
}

/**
 * Try the single raster-dispatch fallthrough on an already accepted final layout.
 * The existing branch order and storage certificate remain the fallback.
 * @param layout Selected final layout after the usual branch-order decision.
 * @param bound Corresponding bound program with the lowering admission.
 * @param profile Selected target, including the ordinary-RAM branch fetch bound.
 * @returns The local alternate or the same accepted input layout.
 */
export function shortenC64RasterDispatch(
  layout: CompleteLayout,
  bound: MachineProgram,
  profile: TargetProfile,
): CompleteLayout {
  const admitted = rasterMain(layout, bound, profile);
  if (admitted === null) return layout;
  const { baseline } = admitted;
  if (observesRasterInterior(layout, baseline)) return layout;
  const bytes = functionBytes(baseline);
  if (bytes === null) return layout;
  const next = tryRasterDispatchFallthrough(baseline, bytes, profile.packager.residentEnd);
  return publishRasterOrder(layout, baseline, next);
}

/** Repositioned labels may only be reached by structured edges inside main. */
function observesRasterInterior(layout: CompleteLayout, baseline: MachineFunction): boolean {
  const internalLabels = new Set(baseline.blocks.map(({ label }) => label));
  const { startup } = layout.program;
  // An unchanged instruction can still emit different data if its operand
  // names any rebased block. Startup may enter the function, not an internal label.
  return (
    startup.blocks.some((block) =>
      machineSuccessors(block).some((label) => internalLabels.has(label)),
    ) ||
    [...startup.blocks, ...baseline.blocks].some(({ instructions }) =>
      instructions.some(
        ({ operand, memory }) =>
          (operand?.kind === "label" && internalLabels.has(operand.label)) ||
          memory.some(
            ({ address }) => address.kind === "symbolic" && internalLabels.has(address.label),
          ),
      ),
    )
  );
}

/**
 * Share complementary palette writes inside the same accepted code and data envelope.
 * @param layout Exact accepted layout after raster-dispatch fallthrough.
 * @param bound Corresponding bound program with the ordinary raster admission proof.
 * @param profile Selected machine facts for physical branch and placement checks.
 * @returns The proved shared palette layout, or the exact incumbent.
 */
export function shareC64RasterPalette(
  layout: CompleteLayout,
  bound: MachineProgram,
  profile: TargetProfile,
): CompleteLayout {
  const admitted = rasterMain(layout, bound, profile);
  if (admitted === null) return layout;
  const { baseline } = admitted;
  if (observesRasterInterior(layout, baseline)) return layout;
  const bytes = functionBytes(baseline);
  if (bytes === null) return layout;
  const next = trySharedPaletteJoin(baseline, bytes, profile.packager.residentEnd);
  return publishRasterOrder(layout, baseline, next);
}

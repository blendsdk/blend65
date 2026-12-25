import { isDeepStrictEqual } from "node:util";
import {
  layoutC64Program,
  reorderC64RasterMain,
  shareC64RasterPalette,
  shortenC64RasterDispatch,
} from "../layout/c64-layout.js";
import { tryC64FunctionOrder } from "../layout/c64-function-order.js";
import type { OptimizationCycleMeasurement } from "../machine/optimization-cost.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import type { C64LayoutInput, C64LayoutResult } from "../layout/c64-layout.js";
import { functionBytes } from "../layout/c64-layout-objects.js";
import { bindMachineProgram } from "../machine/bind.js";
import { validLoweringProvenance } from "../machine/lower.js";
import { machineProgramContent } from "../machine/lowering-provenance.js";
import type { MachineContentObservation } from "../machine/lowering-provenance.js";
import { storageInventoryHash } from "../storage/closure.js";
import type {
  MachineDataObject,
  MachineFunction,
  MachineProgram,
} from "../machine/machine-types.js";
import { closeStorage } from "../storage/closure.js";
import type {
  StorageBinder,
  StorageClosureResult,
  StorageRange,
  StorageProfile,
} from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";
import { mergeVicFetchRanges, vicConsumerAlignment } from "../target/vic-fetch.js";
import type { SourceSpan } from "../project/types.js";
import type { ServiceFailure } from "./types.js";

type ClosedStorage = Extract<StorageClosureResult, { readonly kind: "complete" }>;
type BoundMachine = Extract<ReturnType<typeof bindMachineProgram>, { readonly kind: "complete" }>;
type CompleteLayout = Extract<C64LayoutResult, { readonly kind: "complete" }>;
/** One automatic sprite sheet and its proposed aligned address. */
export type SpriteReservation = NonNullable<C64LayoutInput["spriteReservation"]>;

/** Private output evidence cannot be copied onto another root and become producer authority. */
const SHARED_EVIDENCE = Symbol("shared-storage-evidence");
/** This authority is distinct from the discoverable property key and never leaves the owner. */
const SHARED_MINT = Symbol("shared-storage-mint");

/** Final shared-memory placement, or a terminal failure before any artifact is emitted. */
export type SharedStorageResult =
  | {
      /** Shared RAM and all bound code/data origins passed the final consistency check. */
      readonly kind: "complete";
      /** Certificate regenerated using only the actual trailing free RAM ranges. */
      readonly certificate: ClosedStorage;
      /** Original symbolic instructions bound to the final certified homes. */
      readonly machine: BoundMachine;
      /** Rechecked code, data and storage layout used by serialization. */
      readonly layout: CompleteLayout;
    }
  | Extract<C64LayoutResult, { readonly kind: "error" }>
  | Extract<PackedLayoutVerdict, { readonly kind: "terminal" }>
  | {
      /** Source-owned RAM exhaustion, not a compiler layout invariant failure. */
      readonly kind: "resource-error";
      /** Occupied platform bytes plus the already certified function-storage demand. */
      readonly used: number;
      /** Source storage request which could not be assigned a final home. */
      readonly source: SourceSpan | null;
    };

/** Fully closed output of this owner, before any observer or cost acceptance. */
type CompleteSharedStorage = Extract<SharedStorageResult, { readonly kind: "complete" }>;

/** A packed tuple can lose to ordinary placement, but a broken proof cannot be skipped. */
export type PackedLayoutVerdict =
  | { readonly kind: "accept" }
  | { readonly kind: "reject" }
  | { readonly kind: "terminal"; readonly failure: ServiceFailure };

/** Capture plain final certificate/layout facts; source graphs are covered by their original hash. */
function sharedContent(result: CompleteSharedStorage, profile: TargetProfile): string {
  // This snapshot also runs while the real owner creates its evidence. Require
  // the source-aware machine observation to contain this exact certificate,
  // rather than merely another certificate with the same plain fields.
  if (
    result.certificate.certificate.resultBackings !== undefined &&
    result.layout.program.cycleStorage !== result.certificate.certificate
  )
    throw new Error("Result backing proof is not attached to its actual final certificate");
  // Source-associated call records are observed with their actual final machine
  // graph. Keep only the separate table hash in this plain layout snapshot.
  const { resultBackings: _resultBackings, ...plainCertificate } = result.certificate.certificate;
  return JSON.stringify(
    [
      storageInventoryHash(result.certificate.inventory),
      plainCertificate,
      result.certificate.placement,
      result.certificate.irqOverlap,
      result.certificate.instructionSites,
      result.layout.intervals,
      result.layout.loadRange,
      profile,
    ],
    (_key: string, value: unknown) => {
      if (value instanceof Map || value instanceof Set)
        throw new Error("Final shared facts require an explicit collection observation");
      return typeof value === "bigint" ? `bigint:${value.toString()}` : value;
    },
  );
}

/** Compare structural machine observations without giving either observation minting authority. */
function sameMachineContent(
  left: MachineContentObservation,
  right: MachineContentObservation,
): boolean {
  return (
    left.fingerprint === right.fingerprint &&
    left.references.length === right.references.length &&
    left.references.every((reference, index) => reference === right.references[index])
  );
}

/** Final actual producer tuple, not a replacement layout, certificate, or second machine graph. */
class SharedEvidence {
  readonly #root: CompleteSharedStorage;
  readonly #symbolic: MachineProgram;
  readonly #binder: StorageBinder;
  readonly #profile: TargetProfile;
  readonly #storage: StorageProfile;
  readonly #programs: MachineContentObservation;
  readonly #content: string;

  /** Only this module's successful closure path has the private mint capability. */
  constructor(
    mint: symbol,
    root: CompleteSharedStorage,
    symbolic: MachineProgram,
    binder: StorageBinder,
    profile: TargetProfile,
    storage: StorageProfile,
    programs?: MachineContentObservation,
  ) {
    if (mint !== SHARED_MINT) throw new Error("Shared evidence belongs to its real producer");
    this.#root = root;
    this.#symbolic = symbolic;
    this.#binder = binder;
    this.#profile = profile;
    this.#storage = storage;
    this.#programs =
      programs ?? machineProgramContent(root.machine.program, root.layout.program, symbolic);
    this.#content = sharedContent(root, profile);
    Object.freeze(this);
  }

  /** Check actual members and mutable nested contents, then the earlier lowering association. */
  matches(
    root: CompleteSharedStorage,
    symbolic: MachineProgram,
    binder: StorageBinder,
    profile: TargetProfile,
  ): boolean {
    return (
      root === this.#root &&
      symbolic === this.#symbolic &&
      binder === this.#binder &&
      root.machine.program.storageProfile === this.#storage &&
      root.layout.program.storageProfile === this.#storage &&
      sharedContent(root, profile) === this.#content &&
      sharedContent(this.#root, this.#profile) === this.#content &&
      validLoweringProvenance(symbolic, binder, root.certificate.inventory, profile, {
        programs: [root.machine.program, root.layout.program],
        matches: (content) => sameMachineContent(this.#programs, content),
      })
    );
  }
}

/**
 * Verify the real lowering-to-final-closure handoff without replaying any compiler stage.
 * A geometric complete result is not automatically observer-safe; missing, copied or stale
 * evidence is false. Mutable instruction/proof/site collections must still match their producer.
 * @param symbolic Exact original selected program returned by the real lowering producer.
 * @param binder Its actual finite discovery/helper/startup/site contract.
 * @param result Actual complete shared result to be consumed.
 * @param profile Original target facts, not the reserved or trailing-RAM allocation profile.
 * @returns Whether both producer associations and all captured contents remain unchanged.
 * @example validSharedStorageProvenance(symbolic, binder, shared, profile)
 */
export function validSharedStorageProvenance(
  symbolic: MachineProgram,
  binder: StorageBinder,
  result: CompleteSharedStorage,
  profile: TargetProfile,
): boolean {
  try {
    if (
      result.certificate.certificate.resultBackings !== undefined &&
      result.layout.program.cycleStorage !== result.certificate.certificate
    )
      return false;
    const evidence: unknown = Reflect.get(result, SHARED_EVIDENCE);
    return (
      evidence instanceof SharedEvidence && evidence.matches(result, symbolic, binder, profile)
    );
  } catch {
    return false;
  }
}

/**
 * Subtract platform-owned BSS from the suffix left after the contiguous emitted image.
 *
 * The suffix starts after the image as placed, not as compacted. The final
 * layout places code at its uncompacted size before it compacts, so a byte
 * that compaction freed at the end of the image is still code at that point.
 * Handing it to function storage would push that code behind the storage.
 */
function trailingRanges(layout: CompleteLayout, profile: TargetProfile): readonly StorageRange[] {
  const ranges: StorageRange[] = [];
  let cursor = Math.max(layout.loadRange.end, layout.placedLoadEnd) + 1;
  for (const interval of layout.intervals) {
    if (interval.end < cursor) continue;
    if (interval.start > cursor) ranges.push({ start: cursor, end: interval.start - 1 });
    cursor = Math.max(cursor, interval.end + 1);
  }
  if (cursor <= profile.packager.residentEnd)
    ranges.push({ start: cursor, end: profile.packager.residentEnd });
  return Object.freeze(ranges.map((range) => Object.freeze(range)));
}

/** Compare selected structure and origins, including helper sharing, without comparing moved operands. */
function codeShape(fn: MachineFunction): unknown {
  return [
    fn.id,
    fn.origin,
    fn.blocks.map((block) => [
      block.label,
      block.origin,
      block.instructions.map((instruction) => [
        instruction.opcode,
        instruction.mode,
        instruction.cost.bytes,
      ]),
      block.terminator,
    ]),
  ];
}

/**
 * Reserve one automatic immutable sprite sheet below character ROM when
 * the ordinary output would load substantial padding up to its far side.
 */
function compactSpriteReservation(
  layout: CompleteLayout,
  profile: TargetProfile,
): SpriteReservation | undefined {
  const { characterRomStart, characterRomEnd, ownership } = profile.machine;
  if (ownership !== "cooperative" || profile.packager.id !== "cbm-prg") return;
  const padding = layout.intervals.find(
    ({ kind, end }) => kind === "fill" && end === characterRomEnd,
  );
  if (padding === undefined || padding.start >= (characterRomStart + characterRomEnd) / 2) return;
  const sheet = layout.intervals.find(({ start }) => start === characterRomEnd + 1);
  const object = layout.program.data.find(({ id }) => id === sheet?.id);
  if (
    object?.kind !== "immutable" ||
    object.placement?.at != null ||
    object.vicFetch?.field !== "vic-sprite-block"
  ) {
    return;
  }
  const alignment = Math.max(
    vicConsumerAlignment("vic-sprite-block"),
    object.alignment,
    object.placement?.align ?? 1,
  );
  const start = Math.floor((characterRomStart - object.bytes.length) / alignment) * alignment;
  if (start < profile.packager.startupAddress) return;
  return { id: object.id, start };
}

/** Locate the one already visible, automatic immutable sheet eligible for a reclosure. */
function movableSpriteSheet(layout: CompleteLayout, profile: TargetProfile) {
  const sheets = layout.program.data.filter(
    (object) =>
      object.kind === "immutable" &&
      object.placement?.at == null &&
      object.vicFetch?.field === "vic-sprite-block",
  );
  const [sheet] = sheets;
  if (sheets.length !== 1 || sheet === undefined) return;
  const occupied = layout.intervals.find(({ id }) => id === sheet.id);
  if (occupied === undefined || occupied.end >= profile.machine.characterRomStart) return;
  const alignment = Math.max(
    vicConsumerAlignment("vic-sprite-block"),
    sheet.alignment,
    sheet.placement?.align ?? 1,
  );
  return { sheet, occupied, alignment };
}

/**
 * Offer the first aligned placement in the fill just before one already packed
 * sprite sheet. The sheet may occupy part of its current interval; other objects
 * still require a complete retry through the normal layout and storage closure.
 * @param layout Actual incumbent, already packed below character ROM.
 * @param profile Selected target and visibility constraints.
 * @returns One bounded proposal, or undefined when it does not move the sheet earlier.
 */
export function earlierSpriteReservation(
  layout: CompleteLayout,
  profile: TargetProfile,
): SpriteReservation | undefined {
  const found = movableSpriteSheet(layout, profile);
  if (found === undefined) return;
  const { sheet, occupied, alignment } = found;
  const fill = layout.intervals.find(
    ({ kind, end }) => kind === "fill" && end === occupied.start - 1,
  );
  if (fill === undefined || fill.start < profile.packager.startupAddress) return;
  const start = Math.ceil(fill.start / alignment) * alignment;
  return start < occupied.start ? { id: sheet.id, start } : undefined;
}

/**
 * Insert the same sheet at one earlier aligned helper boundary. Only an
 * ordinary, unpinned suffix may move; the caller checks the protected prefix
 * after the shared placer has repaired branches and closed storage again.
 * @param layout Closed body and its actual padding and function origins.
 * @param profile Selected target and visibility constraints.
 * @returns One reservation and the first movable function, if padding can shrink.
 */
export function suffixSpriteReservation(layout: CompleteLayout, profile: TargetProfile) {
  const found = movableSpriteSheet(layout, profile);
  if (found === undefined) return;
  const { sheet, occupied, alignment } = found;
  const padding = layout.intervals.find(
    ({ kind, end }) => kind === "fill" && end === occupied.start - 1,
  );
  if (padding === undefined) return;
  let suffix: { id: string; origin: number } | undefined;
  for (const fn of layout.program.functions) {
    if (
      fn.id === layout.program.c64Startup?.mainLabel ||
      fn.placement?.at != null ||
      fn.origin === undefined ||
      fn.origin < profile.packager.startupAddress ||
      Math.ceil(fn.origin / alignment) * alignment >= occupied.start
    )
      continue;
    if (suffix === undefined || fn.origin > suffix.origin)
      suffix = { id: fn.id, origin: fn.origin };
  }
  if (suffix === undefined) return;
  const start = Math.ceil(suffix.origin / alignment) * alignment;
  if (start - suffix.origin >= padding.end - padding.start + 1) return;
  return { reservation: { id: sheet.id, start }, suffixId: suffix.id };
}

/** One representative ordered subset for a reachable prefix length. */
interface BodyPrefix {
  /** Body appended to the previous subset. */
  readonly id: string;
  /** Previous subset, or null before the first body. */
  readonly prior: BodyPrefix | null;
}

/**
 * Find one ordered subset with exactly `target` bytes. Every body contributes
 * at most once: iteration reads only totals available before adding that body.
 * The already visible sheet bounds both the target and the number of states.
 */
function exactBodyPrefix(
  bodies: readonly MachineFunction[],
  target: number,
): readonly string[] | undefined {
  const reachable = new Map<number, BodyPrefix | null>([[0, null]]);
  for (const body of bodies) {
    const bytes = functionBytes(body);
    if (bytes === null) return undefined;
    for (const [total, prior] of [...reachable]) {
      const next = total + bytes;
      if (next <= target && !reachable.has(next)) reachable.set(next, { id: body.id, prior });
    }
    if (reachable.has(target)) break;
  }
  let node = reachable.get(target);
  if (node === undefined) return undefined;
  const prefix: string[] = [];
  while (node !== null) {
    prefix.push(node.id);
    node = node.prior;
  }
  return Object.freeze(prefix.reverse());
}

/**
 * Choose which movable bodies precede one sprite sheet so that the aligned
 * sheet needs the least fill. The sizes come from the actual closed layout;
 * total code is unchanged, so only that fill can change the program size.
 * `main` stays first after entry and every body keeps its own bytes. Only an
 * ordinary layout qualifies: no fixed or NMI-entry body and nothing but code
 * and fill between `main` and the sheet.
 * @param layout Closed incumbent layout whose body sizes are final.
 * @param profile Selected target and visibility constraints.
 * @param offerLater Whether to look for one split at the next slot with the same fill.
 * @returns One reservation with its preceding bodies and fill, if fill shrinks.
 */
export function bodySpriteReservation(
  layout: CompleteLayout,
  profile: TargetProfile,
  offerLater = false,
) {
  const found = movableSpriteSheet(layout, profile);
  if (found === undefined) return;
  const { sheet, occupied, alignment } = found;
  const functions = layout.program.functions;
  const main = functions.find(({ id }) => id === layout.program.c64Startup?.mainLabel);
  const mainBytes = main === undefined ? null : functionBytes(main);
  if (
    main?.origin === undefined ||
    mainBytes === null ||
    functions.some(
      (fn) =>
        fn.placement?.at != null || fn.nmiPublicationEntry === true || fn.origin === undefined,
    )
  )
    return;
  const start = main.origin + mainBytes;
  if (
    layout.intervals.some(
      (interval) =>
        interval.end >= start &&
        interval.start < occupied.start &&
        interval.kind !== "code" &&
        interval.kind !== "fill",
    )
  )
    return;
  const current = layout.intervals.find(
    ({ kind, end }) => kind === "fill" && end === occupied.start - 1,
  );
  const currentFill = current === undefined ? 0 : current.end - current.start + 1;
  // The smallest total reaching each remainder, built in existing body order.
  let reach = new Map<number, { total: number; ids: readonly string[] }>([
    [0, { total: 0, ids: [] }],
  ]);
  for (const fn of functions) {
    if (fn === main) continue;
    const bytes = functionBytes(fn);
    if (bytes === null) return;
    const next = new Map(reach);
    for (const { total, ids } of reach.values()) {
      const sum = total + bytes;
      const known = next.get(sum % alignment);
      if (known === undefined || sum < known.total)
        next.set(sum % alignment, { total: sum, ids: [...ids, fn.id] });
    }
    reach = next;
  }
  let best: { start: number; fill: number; ids: readonly string[] } | undefined;
  for (const { total, ids } of reach.values()) {
    const at = Math.ceil((start + total) / alignment) * alignment;
    const fill = at - start - total;
    if (at + sheet.bytes.length > profile.machine.characterRomStart) continue;
    if (best === undefined || fill < best.fill || (fill === best.fill && at < best.start))
      best = { start: at, fill, ids };
  }
  if (best === undefined || best.fill >= currentFill) return;
  const laterStart = best.start + alignment;
  const laterBodies =
    offerLater && laterStart + sheet.bytes.length <= profile.machine.characterRomStart
      ? exactBodyPrefix(
          functions.filter((fn) => fn !== main),
          laterStart - start - best.fill,
        )
      : undefined;
  return {
    reservation: Object.freeze({
      id: sheet.id,
      start: best.start,
      before: Object.freeze([...best.ids]),
    }),
    fill: best.fill,
    currentFill,
    ...(laterBodies === undefined
      ? {}
      : {
          laterReservation: Object.freeze({ id: sheet.id, start: laterStart, before: laterBodies }),
        }),
  };
}

/**
 * Whether a reordered placement moved only whole bodies: every body keeps its
 * encoded size and the offsets of its blocks, and `main` and every body fixed
 * at an address keep their origins.
 * @param before Placed bodies of the incumbent.
 * @param after Placed bodies of the reordered trial.
 * @param mainLabel Identity of the entry body that must stay first.
 */
export function bodiesKeepShape(
  before: readonly MachineFunction[],
  after: readonly MachineFunction[],
  mainLabel: string | undefined,
): boolean {
  const byId = new Map(after.map((fn) => [fn.id, fn]));
  const shape = (fn: MachineFunction) => [
    functionBytes(fn),
    fn.blocks.map(({ label, origin }) => [
      label,
      origin === undefined || fn.origin === undefined ? null : origin - fn.origin,
    ]),
  ];
  return (
    before.length === after.length &&
    before.every((fn) => {
      const next = byId.get(fn.id);
      return (
        next !== undefined &&
        ((fn.id !== mainLabel && fn.placement?.at == null) || next.origin === fn.origin) &&
        isDeepStrictEqual(shape(fn), shape(next))
      );
    })
  );
}

/**
 * Try a preferred VIC layout when its full placement and final source checks
 * close. The ordinary layout still decides acceptance otherwise.
 * @param symbolic Original lowered program with required and preferred placement facts.
 * @param binder Storage contract for the original symbolic program.
 * @param provisional Provisional closure before platform-owned RAM is placed.
 * @param profile Selected target facts.
 * @param acceptPreferred Optional final checks for the preferred placement only.
 * @param judgePackedSprite Checks the actual packed tuple or reports its original terminal fault.
 * @param earlierSprite Exact earlier reservation to close as a separate competitor; no hidden retry.
 * @returns A fully closed layout, or the ordinary placement failure.
 */
export function closeSharedStorage(
  symbolic: MachineProgram,
  binder: StorageBinder,
  provisional: ClosedStorage,
  profile: TargetProfile,
  acceptPreferred?: (shared: CompleteSharedStorage) => boolean,
  judgePackedSprite?: (shared: CompleteSharedStorage) => PackedLayoutVerdict,
  earlierSprite?: SpriteReservation,
): SharedStorageResult {
  if (earlierSprite !== undefined)
    return closeSharedLayout(symbolic, binder, provisional, profile, undefined, earlierSprite);
  if (symbolic.data.some(({ vicFetch }) => vicFetch?.forwardCharsetRanges !== undefined)) {
    const data = Object.freeze(
      symbolic.data.map((object) => {
        const demand = object.vicFetch;
        if (demand?.forwardCharsetRanges === undefined) return object;
        return Object.freeze({
          ...object,
          vicFetch: Object.freeze({
            ...demand,
            ranges: mergeVicFetchRanges([...demand.ranges, ...demand.forwardCharsetRanges]),
          }),
        });
      }),
    );
    const preferred = closeSharedLayout(symbolic, binder, provisional, profile, data);
    if (preferred.kind === "complete" && (acceptPreferred?.(preferred) ?? true)) return preferred;
  }
  const ordinary = closeSharedLayout(symbolic, binder, provisional, profile);
  if (ordinary.kind !== "complete" || acceptPreferred === undefined) return ordinary;
  const reservation = compactSpriteReservation(ordinary.layout, profile);
  if (reservation === undefined) return ordinary;
  const packed = closeSharedLayout(symbolic, binder, provisional, profile, undefined, reservation);
  if (packed.kind === "resource-error") return ordinary;
  if (packed.kind === "error") {
    // These failures name a real placement restriction. Binding, certificate
    // and layout instability errors must retain the compiler failure path.
    const placementRejected =
      packed.reason === "resident-range" ||
      packed.reason === "source-placement" ||
      packed.reason === "vic-visibility" ||
      packed.reason === "character-rom" ||
      (packed.reason === "code-conflict" && packed.objectId === "startup.restore");
    return placementRejected || judgePackedSprite === undefined ? ordinary : packed;
  }
  if (packed.kind !== "complete") return packed;
  if (
    packed.layout.loadRange.end >= ordinary.layout.loadRange.end ||
    packed.layout.loadRange.end > profile.machine.characterRomEnd
  )
    return ordinary;
  if (judgePackedSprite === undefined) return acceptPreferred(packed) ? packed : ordinary;
  const verdict = judgePackedSprite(packed);
  if (verdict.kind === "terminal") return verdict;
  return verdict.kind === "accept" ? packed : ordinary;
}

/**
 * Derive platform-owned free ranges, then close and bind function storage before final layout.
 * The draft is never serialized. Both layout passes use the same platform data and retry order.
 * The symbolic instructions are bound again against the new storage certificate.
 */
function closeSharedLayout(
  symbolic: MachineProgram,
  binder: StorageBinder,
  provisional: ClosedStorage,
  profile: TargetProfile,
  layoutData?: readonly MachineDataObject[],
  spriteReservation?: SpriteReservation,
): SharedStorageResult {
  // Geometric-only callers remain supported, but later restoration of changed
  // inputs must never turn their output into an authenticated lowering handoff.
  const loweringValidAtEntry = validLoweringProvenance(
    symbolic,
    binder,
    provisional.inventory,
    profile,
  );
  const bound = bindMachineProgram(symbolic, provisional.certificate);
  if (bound.kind === "error")
    return { kind: "error", reason: "machine-storage-binding", objectId: bound.requestId };
  const draft = layoutC64Program({
    program: layoutData === undefined ? bound.program : { ...bound.program, data: layoutData },
    certificate: provisional.certificate,
    profile,
    draftFunctionStorage: true,
    ...(spriteReservation === undefined ? {} : { spriteReservation }),
  });
  if (draft.kind === "error") return draft;
  const storage = Object.freeze({
    ...symbolic.storageProfile!,
    ram: trailingRanges(draft, profile),
  });
  const certificate = closeStorage(provisional.inventory, storage, binder);
  if (certificate.kind === "error" && certificate.reason === "resource") {
    const residentBytes = draft.intervals.reduce(
      (total, interval) =>
        interval.start >= profile.packager.residentStart
          ? total + interval.end - interval.start + 1
          : total,
      0,
    );
    return {
      kind: "resource-error",
      used: residentBytes + provisional.certificate.staticBytes.ram,
      source:
        provisional.inventory.requests.find(({ id }) => id === certificate.requestId)?.source ??
        null,
    };
  }
  if (certificate.kind === "error")
    return { kind: "error", reason: "shared-storage", objectId: certificate.requestId ?? null };
  const machine = bindMachineProgram(
    { ...symbolic, storageProfile: storage },
    certificate.certificate,
  );
  if (machine.kind === "error")
    return { kind: "error", reason: "machine-storage-binding", objectId: machine.requestId };
  const layout = layoutC64Program({
    program: layoutData === undefined ? machine.program : { ...machine.program, data: layoutData },
    certificate: certificate.certificate,
    profile,
    ...(draft.bssOrder === undefined ? {} : { bssOrder: draft.bssOrder }),
    ...(spriteReservation === undefined ? {} : { spriteReservation }),
  });
  if (layout.kind === "error") return layout;
  const shape = (selected: CompleteLayout): string =>
    JSON.stringify([
      selected.loadRange,
      selected.intervals.filter(({ kind }) => kind !== "sfa"),
      codeShape(selected.program.startup),
      selected.program.functions.map(codeShape),
    ]);
  if (shape(draft) !== shape(layout))
    return { kind: "error", reason: "storage-layout-instability", objectId: null };
  // Optional branch ordering cannot change the draft/final comparison or the
  // storage certificate. Choose it inside the final envelope before attesting it.
  const finalLayout = loweringValidAtEntry
    ? reorderC64RasterMain(layout, machine.program, profile)
    : layout;
  const result: CompleteSharedStorage = {
    kind: "complete",
    certificate,
    machine,
    layout: finalLayout,
  };
  let programs: MachineContentObservation | undefined;
  if (
    loweringValidAtEntry &&
    validLoweringProvenance(symbolic, binder, certificate.inventory, profile, {
      programs: [machine.program, finalLayout.program],
      matches: (content) => {
        programs = content;
        return true;
      },
    }) &&
    programs !== undefined
  ) {
    // This synchronous private hook captures the constructor's exact root
    // sequence. Nothing can mutate the graph between this check and the mint.
    const evidence = new SharedEvidence(
      SHARED_MINT,
      result,
      symbolic,
      binder,
      profile,
      storage,
      programs,
    );
    Object.defineProperty(result, SHARED_EVIDENCE, { value: evidence });
  }
  return Object.freeze(result);
}

/**
 * Attest an optional layout of the same accepted program and storage certificate.
 * This remains in the closure owner so neither callers nor a copied layout can
 * mint evidence for a new machine or allocation.
 * @param original Exact accepted shared output from this producer.
 * @param symbolic Corresponding lowered program.
 * @param binder Original storage binding inputs.
 * @param profile Selected target facts.
 * @returns The attested alternate, or the unchanged accepted tuple.
 */
export function tryShorterRasterDispatch(
  original: CompleteSharedStorage,
  symbolic: MachineProgram,
  binder: StorageBinder,
  profile: TargetProfile,
): CompleteSharedStorage {
  const layout = shortenC64RasterDispatch(original.layout, original.machine.program, profile);
  return attestRasterAlternate(original, layout, symbolic, binder, profile);
}

/**
 * Attest the placed palette alternative against the already accepted raster layout.
 * @param original Accepted raster-dispatch output with its original placement and writes.
 * @param symbolic Its actual lowering producer.
 * @param binder The same storage binding inputs as the incumbent.
 * @param profile Selected C64 target facts.
 * @returns The independently matched alternate layout, or the exact incumbent.
 */
export function trySharedRasterPalette(
  original: CompleteSharedStorage,
  symbolic: MachineProgram,
  binder: StorageBinder,
  profile: TargetProfile,
): CompleteSharedStorage {
  const layout = shareC64RasterPalette(original.layout, original.machine.program, profile);
  return attestRasterAlternate(original, layout, symbolic, binder, profile);
}

/** Keep the same certificate and authenticate the incumbent before attesting the alternate. */
function attestRasterAlternate(
  original: CompleteSharedStorage,
  layout: CompleteLayout,
  symbolic: MachineProgram,
  binder: StorageBinder,
  profile: TargetProfile,
): CompleteSharedStorage {
  const storage = original.machine.program.storageProfile;
  if (
    layout === original.layout ||
    storage === undefined ||
    !validSharedStorageProvenance(symbolic, binder, original, profile)
  )
    return original;
  const result = { ...original, layout };
  const evidence = new SharedEvidence(SHARED_MINT, result, symbolic, binder, profile, storage);
  Object.defineProperty(result, SHARED_EVIDENCE, { value: evidence });
  return Object.freeze(result);
}

/**
 * Keep each already published timing path no worse, without treating Unknown as
 * a bound or accepting a different symbolic formula as an equal measurement.
 * @param before Incumbent named measurements.
 * @param after Proposed named measurements.
 * @returns Whether every known endpoint is preserved or improved and unknowns stay unknown.
 * @example functionOrderTimingSafe(incumbentPaths, proposedPaths);
 */
export function functionOrderTimingSafe(
  before: readonly { readonly pathId: string; readonly cycles: OptimizationCycleMeasurement }[],
  after: readonly { readonly pathId: string; readonly cycles: OptimizationCycleMeasurement }[],
): boolean {
  const proposed = new Map(after.map((path) => [path.pathId, path.cycles]));
  if (
    proposed.size !== after.length ||
    proposed.size !== before.length ||
    new Set(before.map((path) => path.pathId)).size !== before.length
  )
    return false;
  return before.every(({ pathId, cycles: a }) => {
    const b = proposed.get(pathId);
    if (b === undefined) return false;
    if (a.kind === "unknown") return b.kind === "unknown";
    if (a.kind === "symbolic") return JSON.stringify(a) === JSON.stringify(b);
    if (b.kind === "unknown" || b.kind === "symbolic") return false;
    const oldMinimum = a.kind === "exact" ? a.value : a.minimum;
    const oldMaximum = a.kind === "exact" ? a.value : a.maximum;
    const newMinimum = b.kind === "exact" ? b.value : b.minimum;
    const newMaximum = b.kind === "exact" ? b.value : b.maximum;
    return newMinimum <= oldMinimum && newMaximum <= oldMaximum;
  });
}

/**
 * Attest one pointwise-improving placement without changing final storage.
 * @param original Actual accepted tuple, never an externally replaced layout.
 * @param symbolic Its original lowering producer.
 * @param binder The same storage binding inputs.
 * @param profile Selected target facts.
 * @param accept Existing source observers and final-address checks.
 * @returns A fully checked alternate and its exact local explanation, or no change.
 * @example const placed = tryPlacedFunctionOrder(shared, lowered, binder, profile, accept);
 */
export function tryPlacedFunctionOrder(
  original: CompleteSharedStorage,
  symbolic: MachineProgram,
  binder: StorageBinder,
  profile: TargetProfile,
  accept: (candidate: CompleteSharedStorage) => boolean,
) {
  const trial = tryC64FunctionOrder(original.layout, profile);
  if (trial === undefined) return;
  const alternate = attestRasterAlternate(original, trial.layout, symbolic, binder, profile);
  if (
    alternate === original ||
    !functionOrderTimingSafe(
      deriveProgramPathCycles(original.layout.program),
      deriveProgramPathCycles(alternate.layout.program),
    ) ||
    !accept(alternate)
  )
    return;
  return Object.freeze({ shared: alternate, proof: trial.proof });
}

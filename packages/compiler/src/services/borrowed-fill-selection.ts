import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { borrowedFillLoops, tailFirstPays } from "../machine/borrowed-fill-loop.js";
import type { BorrowedFillOrder } from "../machine/borrowed-fill-loop.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { bindingLabel } from "../machine/lower-control.js";
import { deriveClosedObjectFacts } from "../semantic/closed-object-facts.js";
import { reachableBlocks } from "../semantic/value-lifetimes.js";
import type { StorageRange } from "../storage/storage-types.js";
import { validSharedStorageProvenance } from "./shared-storage.js";
import { startupVisibilityFailure } from "./size-observers.js";
import { closeCanonicalReference, closeCanonicalStorage } from "./size-selection.js";
import type { CanonicalReferenceOutcome } from "./size-selection.js";

type FeasibleReference = Extract<CanonicalReferenceOutcome, { readonly kind: "feasible" }>;
type FillOutcome = Extract<CanonicalReferenceOutcome, { readonly kind: "feasible" | "failure" }>;

/** Unbanked program RAM on a stock C64, excluding the firmware and default screen ranges. */
function ordinaryProgramRam({ start, end }: StorageRange): boolean {
  return (start >= 0x0800 && end <= 0x9fff) || (start >= 0xc000 && end <= 0xcfff);
}

/** Check source-owned loan backing and raw numerical observers in an actual layout. */
function safePhysicalView(
  view: FeasibleReference["shared"],
  loans: ReadonlyMap<string, number>,
  raw: readonly StorageRange[],
  order: BorrowedFillOrder,
): boolean {
  const { intervals } = view.layout;
  for (const [label, length] of loans) {
    const object = intervals.find((interval) => interval.id === label);
    if (object === undefined || object.end !== object.start + length - 1) return false;
    // STA (zp),Y reads first with the old high byte. The adjusted pointer
    // can move that incidental read a page earlier, without moving any store.
    const pointer =
      order === "tail-first" && tailFirstPays(length)
        ? object.start + (length & 0xff) - 256
        : object.start;
    if (!ordinaryProgramRam({ start: Math.floor(pointer / 256) * 256, end: object.end }))
      return false;
  }
  return raw.every((range) =>
    intervals.every((interval) => range.end < interval.start || range.start > interval.end),
  );
}

/**
 * Offer the fill only after the canonical direct build closed. The new blocks
 * reuse its complete storage inventory and the compiler rebinds and places them
 * normally. A raw observer can see freed code or relocated data as well as an
 * old counter, so both complete layouts must keep that byte outside the image.
 */
export function tryBorrowedFill(reference: FeasibleReference): FillOutcome {
  const { checked } = reference;
  const { profile, program, lowered } = checked;
  if (
    profile.machine.ownership !== "cooperative" ||
    profile.packager.id !== "cbm-prg" ||
    lowered.program.storageSelection !== undefined ||
    asynchronousWritersPossible(program)
  )
    return reference;
  const fills = borrowedFillLoops(program);
  if (fills.length === 0) return reference;

  const reached = new Set(program.reachableFunctions.map(bindingIdentityKey));
  for (const owner of [
    ...program.semantic.functions.filter(({ id }) => reached.has(bindingIdentityKey(id))),
    ...program.semantic.globals,
  ]) {
    if (owner.entry === null) continue;
    for (const { operations } of reachableBlocks(owner.entry, owner.blocks))
      if (
        operations.some(
          (op) =>
            op.kind === "indirect-call" ||
            op.kind === "platform" ||
            op.kind === "embedded-address" ||
            // Code and data addresses can leave the program even if the stores
            // that publish them are outside both compiler images.
            op.kind === "function-address" ||
            (op.kind === "place-address" &&
              op.type.kind !== "array" &&
              op.type.kind !== "struct") ||
            (op.kind === "cpu-control" && op.control !== "asm_nop"),
        )
      )
        return reference;
  }

  const facts = deriveClosedObjectFacts(program, profile.storage);
  const replacing = new Set(fills.map(({ store }) => store));
  const raw: StorageRange[] = [];
  for (const { operation, target, width } of facts.observations) {
    if (target.kind === "platform") return reference;
    if (target.kind === "place") {
      if (!target.withinRoot && (operation.kind !== "store" || !replacing.has(operation)))
        return reference;
    } else {
      const range = target.ranges?.[0];
      if (
        range === undefined ||
        target.ranges?.length !== 1 ||
        range.end - range.start + 1 !== width ||
        !ordinaryProgramRam(range)
      )
        return reference;
      raw.push(range);
    }
  }

  const loans = new Map<string, number>();
  const globals = new Map(
    program.semantic.globals.map((global) => [bindingIdentityKey(global.id), global]),
  );
  for (const fill of fills) {
    const { loop, parameter } = fill;
    const origins = facts.parameterOrigins.get(bindingIdentityKey(parameter));
    if (origins === undefined) return reference;
    for (const origin of origins) {
      const global = globals.get(bindingIdentityKey(origin.place.root));
      if (
        origin.owner !== null ||
        global === undefined ||
        global.storage !== "module" ||
        global.vicFetch != null ||
        global.placement?.at == null
      )
        return reference;
      loans.set(bindingLabel("global", global.id), loop.bound);
    }
  }
  if (!safePhysicalView(reference.shared, loans, raw, "page-first")) return reference;
  const order =
    [...loans.values()].some(tailFirstPays) &&
    safePhysicalView(reference.shared, loans, raw, "tail-first")
      ? "tail-first"
      : "page-first";

  const storage = closeCanonicalStorage(
    checked.checkedSource,
    undefined,
    checked.requestedStartupPolicy,
    false,
    order,
  );
  if (storage.kind === "failure") return storage;
  if (storage.kind !== "complete") return reference;
  const candidate = closeCanonicalReference(storage.value, true);
  if (candidate.kind === "failure") return candidate;
  if (candidate.kind !== "feasible") return reference;
  const oldRange = reference.shared.layout.loadRange;
  const newRange = candidate.shared.layout.loadRange;
  return newRange.end - newRange.start < oldRange.end - oldRange.start &&
    validSharedStorageProvenance(
      candidate.checked.lowered.program,
      candidate.checked.lowered.binder,
      candidate.shared,
      profile,
    ) &&
    startupVisibilityFailure(candidate.shared, profile) === null &&
    safePhysicalView(candidate.shared, loans, raw, order)
    ? candidate
    : reference;
}

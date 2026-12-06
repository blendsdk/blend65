import type { SourceSpan } from "../project/types.js";

/** Layout-resolved VIC field transforms available to source operations. */
export type VicFieldTransform =
  | "vic-sprite-block"
  | "vic-charset-select"
  | "vic-bitmap-select"
  | "vic-screen-select";

/** Bytes of one video-chip bank, which is the span a block number can address. */
export const VIC_BANK_BYTES = 16384;

/** Platform capabilities that derive one VIC field from an address. */
const VIC_FIELD_CAPABILITIES: ReadonlyMap<string, VicFieldTransform> = new Map([
  ["c64.vic.vicSpriteBlock", "vic-sprite-block"],
  ["c64.vic.vicCharsetSelect", "vic-charset-select"],
  ["c64.vic.vicBitmapSelect", "vic-bitmap-select"],
  ["c64.vic.vicScreenSelect", "vic-screen-select"],
] as const);

/**
 * Fields whose module-storage support is complete.
 *
 * A sprite block and a charset need nothing of placement beyond alignment and a
 * reachable run, which an inferred demand already expresses. A screen matrix and
 * a bitmap need more: a screen owns a complete 1 KiB interval whose last eight
 * bytes are the sprite pointer table, both have a minimum extent the chip reads
 * past a short declaration, and the proof that exactly one screen is active
 * recognises only an asset. Until those are carried, both fields keep the
 * spellings that have them — an asset or a constant address.
 */
const MODULE_STORAGE_FIELDS: ReadonlySet<VicFieldTransform> = new Set([
  "vic-sprite-block",
  "vic-charset-select",
]);

/**
 * Whether one VIC field can derive its value from ordinary module storage.
 *
 * @param transform Field being derived.
 * @returns Whether module-level stored data is an accepted address for it.
 * @example vicFieldAcceptsModuleStorage("vic-screen-select") // false
 */
export function vicFieldAcceptsModuleStorage(transform: VicFieldTransform): boolean {
  return MODULE_STORAGE_FIELDS.has(transform);
}

/**
 * The VIC field one capability computes, or null for every other capability.
 *
 * Three stages need the same answer and must not disagree about it: the demand
 * stated on the addressed object, the decision to keep its address symbolic
 * until layout, and the field arithmetic itself. A capability named in only two
 * of the three would place an object for a field nobody resolves, or resolve a
 * field against a home nothing constrained.
 *
 * @param capability Fully qualified platform capability name.
 * @returns The field this capability derives, or null when it derives none.
 * @example vicFieldTransformOf("c64.vic.vicSpriteBlock") // "vic-sprite-block"
 */
export function vicFieldTransformOf(capability: string): VicFieldTransform | null {
  return VIC_FIELD_CAPABILITIES.get(capability) ?? null;
}

/**
 * Whether a constant address could be one of a screen matrix's sprite pointers.
 *
 * A sprite's block number only acts as a pointer in eight specific bytes: the
 * last eight of the active screen matrix. That matrix occupies an aligned
 * 1 KiB interval wherever it is placed, so those bytes are always the top eight
 * of a 1 KiB boundary regardless of which matrix or bank is selected — which
 * makes this answerable without knowing either.
 *
 * Writing a block number anywhere else puts a byte where the chip either never
 * looks or looks for something that is not a pointer, and changes nothing about
 * where it fetches sprite data from.
 *
 * @param address Constant destination address of a raw write.
 * @returns Whether the address falls in a screen matrix's pointer tail.
 * @example couldBeSpritePointer(0x07f8) // true: sprite 0 for a matrix at $0400
 */
export function couldBeSpritePointer(address: number): boolean {
  return (address & 0x03ff) >= 0x03f8;
}

/**
 * Byte footprint one VIC field occupies, which is what placement must keep
 * reachable.
 *
 * This is the record the hardware addresses rather than a count of bytes read:
 * a sprite image is 63 bytes inside a 64-byte block, and the block is the unit
 * the pointer selects.
 *
 * Each footprint fits inside its field's own alignment granule, which is the
 * property placement relies on. It is **not** true that the bank and
 * character-ROM boundaries are multiples of every footprint: 8,000 and 1,000
 * divide neither 4,096 nor 16,384. A bitmap makes that concrete — an address
 * aligned to its 8,192-byte granule can have a base clear of the window while
 * half its 8,000 fetched bytes lie inside it, so the footprint and not the
 * alignment is what rules that address out.
 */
export function vicConsumerBytes(transform: VicFieldTransform): number {
  switch (transform) {
    case "vic-sprite-block":
      return 64;
    case "vic-charset-select":
      return 2_048;
    case "vic-bitmap-select":
      return 8_000;
    case "vic-screen-select":
      return 1_000;
  }
}

/** Required address alignment for one VIC field operation. */
export function vicConsumerAlignment(transform: VicFieldTransform): number {
  switch (transform) {
    case "vic-sprite-block":
      return 64;
    case "vic-charset-select":
      return 2_048;
    case "vic-bitmap-select":
      return 8_192;
    case "vic-screen-select":
      return 1_024;
  }
}

/**
 * One run of bytes the video chip fetches, measured from an object's first byte.
 *
 * The chip reads a bounded run, not whole objects: a sprite image is 64 bytes at
 * the addressed offset, and the thousands of bytes a sprite sheet holds around it
 * are never fetched. Keeping the demand this narrow is what lets a large object
 * live in ordinary storage while the bytes the hardware reads stay reachable.
 */
export interface VicFetchRange {
  /** Byte offset of the fetched run from the object's first byte. */
  readonly offset: number;
  /** Length of the fetched run. */
  readonly bytes: number;
}

/**
 * Everything placement needs in order to keep one object's fetched bytes
 * reachable by the video chip, together with the expression that asked for it.
 *
 * The author wrote no constraint either way, but the demand arrives by two
 * different routes and they are not interchangeable. Address arithmetic produces
 * an **inferred** demand: the compiler had to prove the chip receives the number,
 * and an explicit address stays the author's contract. Naming a VIC field
 * capability produces a **declared** one: the author asked for a field the chip
 * reads, so the requirement holds wherever the object lives, including at an
 * address they chose.
 *
 * The origin is part of the demand rather than a detail, because a refusal has
 * to name the expression that caused it instead of blaming a constraint nobody
 * wrote, and because an author-written region means the whole object and must
 * not be confused with this.
 */
export interface VicFetchDemand {
  /**
   * The field this demand serves, set only for a declared one. A refusal names
   * the construct the author wrote rather than guessing at a sprite.
   */
  readonly field?: VicFieldTransform;
  /**
   * Runs that must each stay inside the chip's bank and clear of the window
   * where it reads character ROM. Every run is required; satisfying one does
   * not excuse another.
   */
  readonly ranges: readonly VicFetchRange[];
  /** Same-array following charset slots to try while preserving the original layout on failure. */
  readonly forwardCharsetRanges?: readonly VicFetchRange[];
  /** The block-index expression this demand was inferred from. */
  readonly span: SourceSpan;
  /**
   * Set when the block is chosen at run time, so the runs cover every block the
   * program could select rather than bytes the chip reads at one moment. The
   * distinction matters to the author: one says "these bytes are read", the
   * other says "any of these bytes may be read".
   */
  readonly runtimeSelected?: true;
  /**
   * Set when the block number left along a route the proof does not follow, so
   * the runs cover the object because no narrower answer is available — not
   * because the hardware reads that much.
   */
  readonly unfollowed?: true;
}

/**
 * Merge fetched runs that touch or overlap, leaving genuine gaps alone.
 *
 * Two runs that meet describe one longer run, and saying so keeps the placement
 * check and any later evidence shorter. A gap between two runs is kept, because
 * the bytes between them carry no requirement and closing the gap would demand
 * storage the chip never reads.
 *
 * @param ranges Fetched runs in any order, possibly overlapping.
 * @returns The same requirement expressed as disjoint runs in address order.
 * @example mergeVicFetchRanges([{ offset: 64, bytes: 64 }, { offset: 0, bytes: 64 }])
 */
export function mergeVicFetchRanges(ranges: readonly VicFetchRange[]): readonly VicFetchRange[] {
  const ordered = [...ranges]
    .filter(({ bytes }) => bytes > 0)
    .sort((left, right) => left.offset - right.offset);
  const merged: VicFetchRange[] = [];
  for (const range of ordered) {
    const last = merged.at(-1);
    if (last !== undefined && range.offset <= last.offset + last.bytes) {
      const end = Math.max(last.offset + last.bytes, range.offset + range.bytes);
      merged[merged.length - 1] = Object.freeze({ offset: last.offset, bytes: end - last.offset });
      continue;
    }
    merged.push(Object.freeze({ ...range }));
  }
  return Object.freeze(merged);
}

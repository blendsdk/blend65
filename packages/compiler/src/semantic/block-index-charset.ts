import { vicFieldTransformOf } from "../target/vic-fetch.js";
import {
  literalResolver,
  ordinalBoundResolver,
  placeMayEscapeRoot,
  placeUses,
} from "./aggregate-place-proof.js";
import type { PlaceUse } from "./aggregate-place-proof.js";
import type { ProgramWalk } from "./block-index-program.js";
import { throughConversions } from "./block-index-values.js";
import type { Definitions } from "./block-index-values.js";
import { guardedOrdinalBounds } from "./guarded-place-proof.js";
import type {
  MemoryWriteOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticGlobal,
  SemanticOperation,
  ValueId,
} from "./operations.js";

/** Charset selector whose positioned value can name a different slot in the same object. */
export const CHARSET_FIELD = "vic-charset-select";

/** The VIC register containing the bank-relative screen and charset fields. */
const VIC_MEMORY_CONTROL = 0xd018;

/** The vertical control register and its standard, enabled text display setting. */
const VIC_VERTICAL_CONTROL = 0xd011;
const STANDARD_TEXT_MODE = 0x1bn;

/** Charset selection occupies three bits, with each slot starting at bit 1. */
const CHARSET_FIELD_MASK = 0x0en;
const CHARSET_FIELD_STEP = 2n;

/** A raw write uses the unsigned CPU location after all source-width conversions. */
function effectiveAddress(
  write: MemoryWriteOperation,
  literal: ReturnType<typeof literalResolver>,
): number | null {
  const address = literal(write.address);
  return address === undefined ? null : Number(BigInt.asUintN(16, address));
}

/** CPU processor ports and CIA2 registers can change which device a raw address reaches. */
function mayRemapVic(address: number): boolean {
  return address < 2 || (address >= 0xdd00 && address <= 0xddff);
}

/**
 * Whether the program leaves the startup I/O mapping and VIC bank intact.
 *
 * A local text-mode marker does not establish access to the chip: a caller,
 * previous block, or initializer may have remapped it. Decline this inference
 * when any raw write can do so, or an unchecked place access can escape its
 * storage into I/O. Asynchronous or external code also falls outside the proof.
 */
export function keepsStartupVicAccess(
  functions: readonly SemanticFunction[],
  globals: readonly SemanticGlobal[],
  walk: ProgramWalk,
): boolean {
  if (functions.some((fn) => fn.entryKind === "interrupt")) return false;
  const entries = new Map([...functions, ...globals].map((body) => [body.blocks, body.entry]));
  const unstableRoots = new Set([...walk.moduleObjects, ...walk.addressTaken]);
  for (const body of walk.bodies) {
    const literal = literalResolver(body.definitions);
    const indexedPlaces = new Map<SemanticOperation, readonly PlaceUse[]>();
    for (const block of body.blocks) {
      for (const operation of block.operations) {
        if (
          operation.kind === "load-unit" ||
          (operation.kind === "platform" && operation.capability.startsWith("c64.audio."))
        ) {
          return false;
        }
        const indexed = placeUses(operation).filter(({ place }) =>
          place.path.some(({ kind }) => kind === "index"),
        );
        if (indexed.length > 0) indexedPlaces.set(operation, indexed);
        if (operation.kind !== "memory-write") continue;
        const address = effectiveAddress(operation, literal);
        if (
          address === null ||
          mayRemapVic(address) ||
          (operation.width === 2 && mayRemapVic((address + 1) & 0xffff))
        ) {
          return false;
        }
      }
    }
    if (indexedPlaces.size === 0) continue;
    const entry = entries.get(body.blocks);
    if (entry == null) return false;
    const ordinalBound = ordinalBoundResolver(body.definitions, literal);
    const guarded = guardedOrdinalBounds(
      entry,
      body.blocks,
      body.definitions,
      unstableRoots,
      literal,
      ordinalBound,
      // Check the use before discarding reload facts. A raw write, an
      // unchecked indexed access, or a call that performs either can touch an
      // otherwise unexposed local in the selected machine address space.
      (operation) =>
        operation.kind === "memory-write" ||
        operation.kind === "call" ||
        operation.kind === "indirect-call" ||
        indexedPlaces.has(operation),
    );
    for (const [operation, places] of indexedPlaces) {
      const bounds = guarded.get(operation);
      if (
        places.some((place) => placeMayEscapeRoot(place, (v) => bounds?.get(v) ?? ordinalBound(v)))
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Confirm a same-block text mode before a possible charset publication.
 *
 * Once startup mapping is known to be intact, the latest matching write to the
 * mirrored VIC control register must be the canonical standard text-mode write.
 * A call, opaque write, or word write between these operations ends the proof.
 */
function hasStandardTextMode(
  block: SemanticBlock,
  before: number,
  literal: ReturnType<typeof literalResolver>,
): boolean {
  for (let index = before - 1; index >= 0; index -= 1) {
    const operation = block.operations[index]!;
    if (
      operation.kind === "call" ||
      operation.kind === "indirect-call" ||
      operation.kind === "load-unit" ||
      (operation.kind === "platform" && operation.effect !== "pure")
    ) {
      return false;
    }
    if (operation.kind !== "memory-write") continue;
    const address = effectiveAddress(operation, literal);
    if (address === null || operation.width !== 1) return false;
    if (address >= 0xd000 && address <= 0xd3ff && (address & 0x3f) === 0x11) {
      return address === VIC_VERTICAL_CONTROL && literal(operation.value) === STANDARD_TEXT_MODE;
    }
  }
  return false;
}

/**
 * Find the original charset operand when a text-mode write selects its predecessor.
 *
 * A constant OR may set screen bits, but it must leave every charset bit
 * untouched. The only step proved here is the exact one-slot subtraction;
 * the caller must still check the object bounds and the startup VIC mapping.
 */
export function publishedPreviousCharsetAddress(
  write: MemoryWriteOperation,
  block: SemanticBlock,
  index: number,
  definitions: Definitions,
): ValueId | null {
  if (write.width !== 1) return null;
  const literal = literalResolver(definitions);
  if (effectiveAddress(write, literal) !== VIC_MEMORY_CONTROL) return null;

  let displacement = throughConversions(write.value, definitions);
  if (displacement?.kind === "binary" && displacement.operator === "|") {
    const left = literal(displacement.left);
    const mask = left ?? literal(displacement.right);
    if (mask === undefined || (mask & CHARSET_FIELD_MASK) !== 0n) return null;
    displacement = throughConversions(
      left === undefined ? displacement.left : displacement.right,
      definitions,
    );
  }
  if (
    displacement?.kind !== "binary" ||
    displacement.operator !== "-" ||
    displacement.type.kind !== "scalar" ||
    displacement.type.name !== "byte" ||
    literal(displacement.right) !== CHARSET_FIELD_STEP
  ) {
    return null;
  }

  const field = throughConversions(displacement.left, definitions);
  if (
    field?.kind !== "platform" ||
    vicFieldTransformOf(field.capability) !== CHARSET_FIELD ||
    !hasStandardTextMode(block, index, literal)
  ) {
    return null;
  }
  return field.arguments[0] ?? null;
}

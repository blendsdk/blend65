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
const VIC_HORIZONTAL_CONTROL = 0xd016;
const VIC_BITMAP_MODE = 0x20n;
const VIC_MULTICOLOR_MODE = 0x10n;

/** Charset selection occupies three bits, with each slot starting at bit 1. */
const CHARSET_FIELD_MASK = 0x0en;
const CHARSET_FIELD_STEP = 2n;
const SCREEN_FIELD_MASK = 0xf0n;
const DEFAULT_SCREEN_FIELD = 0x10n;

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

/** Decode CPU I/O aliases for the VIC, including an individual byte of a word write. */
function mirroredVicRegister(address: number): number | null {
  return address >= 0xd000 && address <= 0xd3ff ? 0xd000 | (address & 0x3f) : null;
}

/** Whether a port byte can enable bitmap or multicolor mode. */
function maySelectOtherDisplay(register: number | null, value: bigint | undefined): boolean {
  const mask =
    register === VIC_VERTICAL_CONTROL
      ? VIC_BITMAP_MODE
      : register === VIC_HORIZONTAL_CONTROL
        ? VIC_MULTICOLOR_MODE
        : 0n;
  return mask !== 0n && (value === undefined || (value & mask) !== 0n);
}

/**
 * Keep the reserved screen at every publication, including writes that do not
 * themselves request placement. A different screen write can still use the
 * relocated charset value and observe its changed carry into bit 4.
 */
function keepsForwardDisplay(
  write: MemoryWriteOperation,
  address: number,
  definitions: Definitions,
  literal: ReturnType<typeof literalResolver>,
): boolean {
  const first = mirroredVicRegister(address);
  const second = write.width === 2 ? mirroredVicRegister((address + 1) & 0xffff) : null;
  if (first === null && second === null) return true;
  const value = literal(write.value);
  const high = value === undefined ? undefined : value >> 8n;
  if (maySelectOtherDisplay(first, value) || maySelectOtherDisplay(second, high)) return false;
  if (second === VIC_MEMORY_CONTROL) {
    return high !== undefined && (high & SCREEN_FIELD_MASK) === DEFAULT_SCREEN_FIELD;
  }
  if (first !== VIC_MEMORY_CONTROL) return true;
  if (value !== undefined) return (value & SCREEN_FIELD_MASK) === DEFAULT_SCREEN_FIELD;
  if (write.width !== 1) return false;

  const selected = charsetWithScreen(write.value, definitions, literal);
  if (selected === null || selected.screen !== DEFAULT_SCREEN_FIELD) return false;
  // The direct field cannot set any screen bit. One forward step can set
  // only bit 4, which is already set by the mask in either layout.
  return (
    charsetAddress(selected.operand) !== undefined ||
    charsetStep(selected.operand, definitions, literal)?.direction === "forward"
  );
}

/**
 * Whether the program leaves the startup I/O mapping and VIC bank intact.
 *
 * A local text-mode marker does not establish access to the chip: a caller,
 * previous block, or initializer may have remapped it. Decline this inference
 * when any raw write can do so, or an unchecked place access can escape its
 * storage into I/O. Asynchronous or external code also falls outside the proof.
 * For the forward placement attempt, a proved in-bounds access also preserves
 * the local bounds used by later accesses, such as a second glyph store in a loop.
 * A forward write must also stay a charset use: a later bitmap switch could
 * reuse its bit 3, and any publication could change the screen page.
 */
export function keepsStartupVicAccess(
  functions: readonly SemanticFunction[],
  globals: readonly SemanticGlobal[],
  walk: ProgramWalk,
  forwardCharset = false,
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
        if (forwardCharset && !keepsForwardDisplay(operation, address, body.definitions, literal))
          return false;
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
      // An unchecked access can touch otherwise unexposed local storage.
      // A contained access cannot, so it need not invalidate later reloads.
      (operation, bound) =>
        operation.kind === "memory-write" ||
        operation.kind === "call" ||
        operation.kind === "indirect-call" ||
        (forwardCharset
          ? indexedPlaces.get(operation)?.some((place) => placeMayEscapeRoot(place, bound)) === true
          : indexedPlaces.has(operation)),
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
    if (mirroredVicRegister(address) === VIC_VERTICAL_CONTROL) {
      return address === VIC_VERTICAL_CONTROL && literal(operation.value) === STANDARD_TEXT_MODE;
    }
  }
  return false;
}

/**
 * Separate a constant screen OR from its charset expression. A mask that can
 * change any charset bit tells us nothing about the selected slot.
 */
function charsetWithScreen(
  value: ValueId,
  definitions: Definitions,
  literal: ReturnType<typeof literalResolver>,
): { readonly operand: SemanticOperation | undefined; readonly screen: bigint } | null {
  const expression = throughConversions(value, definitions);
  if (expression?.kind !== "binary" || expression.operator !== "|") {
    return { operand: expression, screen: 0n };
  }
  const left = literal(expression.left);
  const mask = left ?? literal(expression.right);
  if (mask === undefined || (mask & CHARSET_FIELD_MASK) !== 0n) return null;
  return {
    operand: throughConversions(
      left === undefined ? expression.left : expression.right,
      definitions,
    ),
    screen: mask & SCREEN_FIELD_MASK,
  };
}

/** Return the address given to the positioned charset field capability. */
function charsetAddress(operation: SemanticOperation | undefined): ValueId | undefined {
  return operation?.kind === "platform" &&
    vicFieldTransformOf(operation.capability) === CHARSET_FIELD
    ? operation.arguments[0]
    : undefined;
}

/** Recognize exact byte arithmetic for one slot, keeping the original address. */
function charsetStep(
  displacement: SemanticOperation | undefined,
  definitions: Definitions,
  literal: ReturnType<typeof literalResolver>,
): { readonly address: ValueId; readonly direction: "backward" | "forward" } | null {
  if (
    displacement?.kind !== "binary" ||
    (displacement.operator !== "-" && displacement.operator !== "+") ||
    displacement.type.kind !== "scalar" ||
    displacement.type.name !== "byte"
  ) {
    return null;
  }

  const forward = displacement.operator === "+";
  const operand =
    literal(displacement.right) === CHARSET_FIELD_STEP
      ? displacement.left
      : forward && literal(displacement.left) === CHARSET_FIELD_STEP
        ? displacement.right
        : null;
  if (operand === null) return null;
  const address = charsetAddress(throughConversions(operand, definitions));
  return address === undefined ? null : { address, direction: forward ? "forward" : "backward" };
}

/**
 * Find the original charset address and direction of a one-slot text-mode
 * write. The caller still proves object bounds, mapping and final placement.
 */
export function publishedCharsetStep(
  write: MemoryWriteOperation,
  block: SemanticBlock,
  index: number,
  definitions: Definitions,
): ReturnType<typeof charsetStep> {
  if (write.width !== 1) return null;
  const literal = literalResolver(definitions);
  if (effectiveAddress(write, literal) !== VIC_MEMORY_CONTROL) return null;
  const selected = charsetWithScreen(write.value, definitions, literal);
  if (selected === null) return null;
  const step = charsetStep(selected.operand, definitions, literal);
  if (step === null || (step.direction === "forward" && selected.screen !== DEFAULT_SCREEN_FIELD))
    return null;
  return hasStandardTextMode(block, index, literal) ? step : null;
}

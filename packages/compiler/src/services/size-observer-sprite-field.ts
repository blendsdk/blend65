import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { deriveC64ActiveScreen } from "../machine/active-screen.js";
import { bindingLabel } from "../machine/lower-control.js";
import { vicFieldValue } from "../machine/vic-fields.js";
import type { SourceSpan } from "../project/types.js";
import { literalResolver, placeUses, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { SPRITE_POINTER_CAPABILITY } from "../semantic/block-index-terminal.js";
import { staticPlaceOffset } from "../semantic/block-index-values.js";
import type {
  PlaceAddressOperation,
  PlatformOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticOperation,
} from "../semantic/operations.js";
import {
  couldBeSpritePointer,
  vicConsumerBytes,
  vicFieldTransformOf,
} from "../target/vic-fetch.js";
import { failure } from "./size-observer-raw-layout.js";
import type { FinalObserverInput } from "./size-observers.js";

/** Source position already indexed by the borrow observer. */
interface FieldUse {
  /** Operation carrying the value. */
  readonly operation: SemanticOperation;
  /** Unchanged source block owning the operation. */
  readonly block: SemanticBlock;
  /** Position in that source block. */
  readonly index: number;
}

/** A proved range of frame offsets within one declared sprite sheet. */
interface SpritePublication {
  /** Fixed sprite whose screen-tail pointer receives the selector. */
  readonly slot: number;
  /** Smallest displacement from the base field, in 64-byte frames. */
  readonly minimum: number;
  /** Largest displacement from the base field, in 64-byte frames. */
  readonly maximum: number;
}

function isByte(operation: { readonly type: { readonly kind: string; readonly name?: string } }) {
  return operation.type.kind === "scalar" && operation.type.name === "byte";
}

function sameSpan(left: SourceSpan | null, right: SourceSpan | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.sourceId === right.sourceId &&
    left.start === right.start &&
    left.end === right.end
  );
}

/**
 * Check the small private module-byte invariant needed by frame selection.
 * The initializer starts in {0, 1} and every typed write either supplies one
 * of those values or toggles bit zero of a load from the same byte. Raw alias
 * and device effects remain obligations of the caller's final-layout proof.
 */
function isFrameBit(input: FinalObserverInput, load: SemanticOperation | undefined): boolean {
  if (load?.kind !== "load" || load.place.path.length !== 0 || !isByte(load)) return false;
  const key = bindingIdentityKey(load.place.root);
  const { semantic } = input.checked.program;
  const global = semantic.globals.find(({ id }) => bindingIdentityKey(id) === key);
  if (global === undefined || global.exported !== false || !isByte(global)) return false;
  const initial = global.initialBytes ?? global.runtimeInitialBytes;
  if (initial?.length !== 1 || (initial[0] !== 0 && initial[0] !== 1)) return false;
  for (const body of [...semantic.globals, ...semantic.functions]) {
    const definitions = valueDefinitions(body.blocks);
    const literal = literalResolver(definitions);
    for (const operation of body.blocks.flatMap(({ operations }) => operations)) {
      if (!placeUses(operation).some(({ place }) => bindingIdentityKey(place.root) === key))
        continue;
      if (operation.kind === "load") continue;
      if (operation.kind !== "store" || operation.place.path.length !== 0 || !isByte(operation))
        return false;
      const value = literal(operation.value);
      if (value === 0n || value === 1n) continue;
      const toggle = definitions.get(operation.value);
      if (toggle?.kind !== "binary" || toggle.operator !== "^" || !isByte(toggle)) return false;
      const source =
        literal(toggle.right) === 1n
          ? definitions.get(toggle.left)
          : literal(toggle.left) === 1n
            ? definitions.get(toggle.right)
            : undefined;
      if (
        source?.kind !== "load" ||
        source.place.path.length !== 0 ||
        bindingIdentityKey(source.place.root) !== key
      )
        return false;
    }
  }
  return true;
}

/**
 * Check a word address used only by the pure sprite-block field. Every scalar
 * result must go to a fixed sprite pointer, through byte displacement or one
 * private local's unambiguous reloads. Ordinary address/number uses decline.
 * The caller still owes raw access and platform control containment.
 * @param input Already authenticated source and both final layouts.
 * @param fn Original source owner of the address and its consumers.
 * @param addressSite Exact source address constructor to check.
 * @param uses Every use of a value in this body, including terminators.
 * @returns Proved source operations, a specific refusal, or null for a non-sprite borrow.
 */
export function observeSpriteField(
  input: FinalObserverInput,
  fn: SemanticFunction,
  addressSite: FieldUse & { readonly operation: PlaceAddressOperation },
  uses: (value: string) => readonly (FieldUse | SemanticBlock)[],
) {
  const address = addressSite.operation;
  const [fieldUse] = uses(address.result);
  if (
    fieldUse === undefined ||
    !("operation" in fieldUse) ||
    fieldUse.operation.kind !== "platform" ||
    vicFieldTransformOf(fieldUse.operation.capability) !== "vic-sprite-block"
  )
    return null;
  const field = fieldUse.operation;
  const reject = (reason: string) => failure("rejected", reason, field.span);
  const { program, profile } = input.checked;
  if (
    uses(address.result).length !== 1 ||
    fieldUse.block !== addressSite.block ||
    field.arguments.length !== 1 ||
    field.arguments[0] !== address.result ||
    field.result === null ||
    field.effect !== "pure" ||
    !isByte(field) ||
    input.reference.kind !== "feasible" ||
    profile.cpu.id !== "nmos6510" ||
    profile.machine.ownership !== "cooperative" ||
    program.roots.some(({ kind }) => kind === "callable" || kind === "interrupt") ||
    deriveC64ActiveScreen(program).kind !== "default"
  )
    return reject("Sprite field needs sole use, two actual layouts, and a fixed VIC screen");

  const key = bindingIdentityKey(address.place.root);
  const data = program.semantic.globals.find(({ id }) => bindingIdentityKey(id) === key);
  const definitions = valueDefinitions(fn.blocks);
  const literal = literalResolver(definitions);
  const baseOffset = staticPlaceOffset(address.place, definitions);
  if (
    data?.storage !== "constant" ||
    data.type.kind !== "array" ||
    data.initialBytes === null ||
    address.place.asset !== undefined ||
    baseOffset === null
  )
    return reject("Sprite field has no immutable declared backing");

  const operations = new Set<SemanticOperation>([address, field]);
  const deliverySpans = [field.span];
  const publications = new Map<PlatformOperation, SpritePublication>();
  const pending = [{ value: field.result, minimum: 0, maximum: 0, forwarded: false }];
  const seen = new Set<string>();
  for (const { value, minimum, maximum, forwarded } of pending) {
    const consumers = uses(value);
    if (seen.has(value) || consumers.length === 0)
      return reject("Sprite field has a missing or ambiguous delivery");
    seen.add(value);
    for (const use of consumers) {
      if (!("operation" in use) || use.block !== fieldUse.block || use.index <= fieldUse.index)
        return reject("Sprite field leaves its proved source block");
      const { operation } = use;
      deliverySpans.push(operation.span);
      if (
        operation.kind === "platform" &&
        operation.capability === SPRITE_POINTER_CAPABILITY &&
        operation.arguments[1] === value
      ) {
        const slot = literal(operation.arguments[0]!);
        if (slot === undefined || slot < 0n || slot > 7n || publications.has(operation))
          return reject("Sprite field needs an exact pointer slot");
        publications.set(operation, { slot: Number(slot), minimum, maximum });
        operations.add(operation);
        continue;
      }
      if (operation.kind === "binary" && operation.operator === "+" && isByte(operation)) {
        const other = operation.left === value ? operation.right : operation.left;
        const delta = literal(other);
        if (delta !== undefined && delta >= 0n && delta + BigInt(maximum) <= 255n) {
          pending.push({
            value: operation.result,
            minimum: minimum + Number(delta),
            maximum: maximum + Number(delta),
            forwarded,
          });
          continue;
        }
        if (maximum < 255 && isFrameBit(input, definitions.get(other))) {
          pending.push({ value: operation.result, minimum, maximum: maximum + 1, forwarded });
          continue;
        }
      }
      if (
        operation.kind === "store" &&
        !forwarded &&
        isByte(operation) &&
        operation.place.path.length === 0
      ) {
        const local = bindingIdentityKey(operation.place.root);
        const isLocal = ![...fn.parameters, ...program.semantic.globals].some(
          ({ id }) => bindingIdentityKey(id) === local,
        );
        if (isLocal) {
          for (const block of fn.blocks)
            for (const [index, access] of block.operations.entries()) {
              if (
                access === operation ||
                !placeUses(access).some(({ place }) => bindingIdentityKey(place.root) === local)
              )
                continue;
              if (
                access.kind !== "load" ||
                !isByte(access) ||
                access.place.path.length !== 0 ||
                block !== use.block ||
                index <= use.index
              )
                return reject("Sprite field's private forwarding has another observer");
              pending.push({ value: access.result, minimum, maximum, forwarded: true });
            }
          continue;
        }
      }
      return reject("Sprite field has an ordinary numeric or escaping consumer");
    }
  }
  if (publications.size === 0) return reject("Sprite field has no proved VIC consumer");

  const transform = "vic-sprite-block";
  const frameBytes = vicConsumerBytes(transform);
  const label = bindingLabel("global", data.id);
  const owner = bindingIdentityKey(fn.id);
  const belongs = ({ sourceFunction }: { readonly sourceFunction?: SemanticFunction["id"] }) =>
    sourceFunction !== undefined && bindingIdentityKey(sourceFunction) === owner;
  const sides = [
    { lowered: input.reference.checked.lowered, shared: input.reference.shared },
    input.candidate,
  ];
  for (const { lowered, shared } of sides) {
    const objects = shared.layout.program.data.filter(({ id }) => id === label);
    const intervals = shared.layout.intervals.filter(
      ({ id, kind }) => id === label && kind === "immutable",
    );
    const [object] = objects;
    const [interval] = intervals;
    if (
      objects.length !== 1 ||
      intervals.length !== 1 ||
      object === undefined ||
      interval === undefined ||
      object.bytes.length !== data.initialBytes.length ||
      interval.end - interval.start + 1 !== object.bytes.length ||
      !object.bytes.every((byte, index) => byte === data.initialBytes![index])
    )
      return reject("Sprite field lacks the same complete immutable bytes in both layouts");
    const selectorAt = (offset: number) =>
      offset >= 0 && offset + frameBytes <= object.bytes.length
        ? vicFieldValue(
            transform,
            interval.start + offset,
            profile.machine.vicBankStart,
            profile.machine.characterRomStart,
            profile.machine.characterRomEnd,
          )
        : null;
    const base = selectorAt(baseOffset);
    if (base === null) return reject("Sprite field starts outside its visible declared backing");
    const final = shared.layout.program.functions
      .filter(belongs)
      .flatMap(({ blocks }) => blocks.flatMap(({ instructions }) => instructions));
    for (const [publication, { slot, minimum, maximum }] of publications) {
      for (let frame = minimum; frame <= maximum; frame += 1)
        if (selectorAt(baseOffset + frame * frameBytes) !== base + frame)
          return reject(
            "Sprite publication can address a frame outside its visible declared backing",
          );
      const sequence = final.filter(({ observerOrigins }) =>
        observerOrigins?.some(
          (origin) => origin.kind === "platform" && origin.operation === publication,
        ),
      );
      const store = sequence.at(-1);
      const pointerStores = sequence.filter(
        ({ opcode, operand }) =>
          ["sta", "stx", "sty"].includes(opcode) &&
          operand?.kind === "absolute" &&
          couldBeSpritePointer(operand.value),
      );
      if (
        pointerStores.length !== 1 ||
        store?.opcode !== "sta" ||
        store.mode !== "absolute" ||
        store.operand?.kind !== "absolute" ||
        store.operand.value !== profile.machine.spritePointerBase + slot
      )
        return reject("Final sprite publication does not match its proved pointer slot");
    }
    const symbolic = lowered.program.functions
      .filter(belongs)
      .flatMap(({ blocks }) => blocks.flatMap(({ instructions }) => instructions));
    const origins = symbolic.flatMap(({ operand, source }, index) =>
      operand?.kind === "label" &&
      operand.label === label &&
      operand.transform === transform &&
      (operand.offset ?? 0) === baseOffset &&
      deliverySpans.some((span) => sameSpan(span, source))
        ? [index]
        : [],
    );
    const relocated = final.filter(
      ({ source, foldedVicField }) =>
        foldedVicField === true && sameSpan(source, symbolic[origins[0]!]?.source ?? null),
    );
    const [actual] = relocated;
    if (origins.length !== 1 || relocated.length !== 1 || actual?.operand?.kind !== "immediate")
      return reject("Final sprite selector lacks its symbolic relocation");
    const origin = origins[0]!;
    // Final layout may fold the immediate addition into the symbolic field
    // load. The arithmetic contribution belongs to that same delivery site.
    const carry = symbolic[origin + 1];
    const add = symbolic[origin + 2];
    const consumed =
      carry?.opcode === "clc" &&
      add?.opcode === "adc" &&
      add.mode === "immediate" &&
      add.operand?.kind === "immediate" &&
      !final.some(
        (instruction) => instruction.opcode === "adc" && sameSpan(instruction.source, add.source),
      );
    const expected =
      consumed && add.operand?.kind === "immediate" ? base + add.operand.value : base;
    if (actual.operand.value !== expected)
      return failure("error", "Final sprite selector disagrees with its actual layout", field.span);
  }
  return { kind: "complete" as const, operations };
}

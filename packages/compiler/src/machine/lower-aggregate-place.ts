import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticPlace } from "../semantic/operations.js";
import type { SourceSpan } from "../project/types.js";
import { selectedStoragePlace } from "../storage/selection.js";
import { lowerAggregateIndex, type AggregateIndexTerm } from "./lower-aggregate-index.js";
import {
  bindingLabel,
  machineInstruction,
  modeForValue,
  operandForValue,
  type LoweredValue,
} from "./lower-control.js";
import type { MachineInstruction } from "./machine-types.js";
import {
  loweringFailure,
  appendLoadA,
  createAggregateAddressCache,
  isReturnedLocalPlace,
  loadA,
  loweredPlace,
  requestStorage,
  storeA,
  type AggregateAddressCache,
  type FunctionLoweringState,
  typeBytes,
} from "./lower-state.js";

/** Packed offset facts recovered from a place's declared root type. */
export interface AggregateAddressPlan {
  /** Existing effective-address displacement in the selected 16-bit address domain. */
  readonly staticOffset: number;
  /** Runtime ordinals that still need address formation. */
  readonly indices: readonly AggregateIndexTerm[];
  /** Every ordinal is a known in-extent constant and no offset has wrapped. */
  readonly fixedInBounds: boolean;
}

/** Recover packed field offsets and strides without losing the fixed-interval proof. */
export function aggregateAddressPlan(
  place: SemanticPlace,
  state: FunctionLoweringState,
  source: SourceSpan,
): AggregateAddressPlan {
  if (place.rootType === undefined) {
    throw loweringFailure("Indexed aggregate place is missing its declared root type", source);
  }
  let current = place.rootType;
  let staticOffset = 0;
  let fixedInBounds = true;
  const indices: AggregateIndexTerm[] = [];
  for (const component of place.path) {
    if (component.kind === "field") {
      if (current.kind !== "struct") {
        throw loweringFailure("Field selection does not follow a packed struct type", source);
      }
      const field = current.fields.find(({ name }) => name === component.name);
      if (field === undefined) {
        throw loweringFailure(`Packed struct has no field '${component.name}'`, source);
      }
      staticOffset += field.offset;
      fixedInBounds &&= staticOffset <= 0xffff;
      current = field.type;
      continue;
    }
    if (current.kind !== "array") {
      throw loweringFailure("Index selection does not follow a fixed array type", source);
    }
    const stride = typeBytes(current.element);
    const { walk } = component;
    if (walk !== undefined) {
      // The loop prepared this access, and what it prepared is all that is left to read: nothing
      // keeps the original index for it. This holds for an array behind a pointer as well.
      const scaled = state.values.get(walk.byte);
      if (walk.base !== null || scaled?.kind !== "storage" || scaled.bytes !== 1)
        throw loweringFailure("An access in a loop lost the index prepared for it", source);
      fixedInBounds = false;
      staticOffset = (staticOffset + (component.split?.offset ?? 0) * stride) & 0xffff;
      indices.push(Object.freeze({ value: walk.byte, stride: 1, extent: current.length * stride }));
      current = current.element;
      continue;
    }
    // A split index leaves its constant to the address; only the variable part needs code.
    const { variable, offset: constant } = component.split ?? {
      variable: component.value,
      offset: 0,
    };
    const retained = state.values.get(variable);
    if (retained?.kind === "constant") {
      if (!Number.isSafeInteger(retained.value)) {
        throw loweringFailure("Aggregate index constant is outside the address domain", source);
      }
      // A same-width cast preserves bits and may retain the source's negative
      // number. An unsigned ordinal reads those bits at the cast's width.
      const whole =
        retained.signed === false && retained.value < 0
          ? Number(BigInt.asUintN(retained.bytes * 8, BigInt(retained.value)))
          : retained.value;
      const ordinal = component.split === undefined ? whole : (whole + constant) & 0xffff;
      if (ordinal < 0) {
        throw loweringFailure("Aggregate index constant is outside the address domain", source);
      }
      const offset = staticOffset + ordinal * stride;
      fixedInBounds &&= ordinal < current.length && offset <= 0xffff;
      staticOffset = offset & 0xffff;
    } else {
      fixedInBounds = false;
      staticOffset = (staticOffset + constant * stride) & 0xffff;
      indices.push(Object.freeze({ value: variable, stride, extent: current.length }));
    }
    current = current.element;
  }
  return Object.freeze({ staticOffset, indices: Object.freeze(indices), fixedInBounds });
}

/**
 * Identify an indexed aggregate base that can remain in the shared address pair.
 * Register values are excluded because their contents may change without changing their identity.
 *
 * The pointer leaves out the low byte of the constant offset, which `(zp),Y` adds. So it lies up to
 * 255 bytes before the element, and an access that crosses a page first reads in the page of the
 * pointer. With a split index that can be the page before the object: in `list[w + 200]` the sum
 * wraps to 8 when `w` is `$FF40`. This read is harmless, because layout puts every object in zero
 * page or in the resident range. The lowest pointer of a resident object is in screen memory, that
 * of a zero-page object in the last page of memory; neither is device space. An index outside the
 * array has no such guarantee: the access itself then goes to any address, in every form.
 */
function reusableAggregateAddressCache(
  place: SemanticPlace,
  plan: AggregateAddressPlan,
  accessBytes: number,
  state: FunctionLoweringState,
): AggregateAddressCache | null {
  // The constant of a split index can lie far into the object: its whole pages join the pointer.
  const split = place.path.some((step) => step.kind === "index" && step.split !== undefined);
  if (
    accessBytes <= 0 ||
    plan.indices.length === 0 ||
    plan.staticOffset < 0 ||
    (split ? plan.staticOffset & 0xff : plan.staticOffset) + accessBytes > 0x100
  ) {
    return null;
  }
  const indices = plan.indices.map((term) => {
    const index = state.values.get(term.value);
    // Without its constant the index can be a widened byte, which equals the byte in memory.
    const value = split && index?.kind === "zero-extended" ? index.low : index;
    if (value?.kind !== "storage") return null;
    return Object.freeze({
      requestId: value.requestId,
      bytes: value.bytes,
      signed: value.signed === true,
      stride: term.stride,
    });
  });
  if (indices.some((index) => index === null)) return null;
  const rootBindingKey = bindingIdentityKey(place.root);
  return createAggregateAddressCache(
    rootBindingKey,
    indices.flatMap((index) => (index === null ? [] : [index])),
    plan.staticOffset & 0xff00,
  );
}

/**
 * Preserve a sole fixed-object argument or terminal local return by its actual home.
 * A global label and a certified local home both have stable identity. Borrowed
 * parameters and returned-local pointers contain runtime addresses instead and
 * must keep their existing captured-pointer path. This does not capture or copy
 * an aggregate value; the caller handles those source operations beforehand.
 * A whole callee-local return is still copied through the hidden destination;
 * only the unused source-pointer construction is omitted.
 * @returns The existing object identity, or null when ordinary pointer formation is required.
 */
export function fixedAggregateSource(
  place: SemanticPlace,
  state: FunctionLoweringState,
  source: SourceSpan,
  retainedId: string,
): Extract<LoweredValue, { readonly kind: "storage" | "label" }> | null {
  if (
    place.rootType === undefined ||
    !state.singleUseValues.has(retainedId) ||
    state.aggregatePlaces.get(retainedId) !== place ||
    (isReturnedLocalPlace(place, state) &&
      selectedStoragePlace(place, state.sourceFacts?.storage) === place)
  )
    return null;
  const plan = aggregateAddressPlan(place, state, source);
  const root = loweredPlace(place, typeBytes(place.rootType), false, state);
  if (
    !plan.fixedInBounds ||
    plan.indices.length !== 0 ||
    plan.staticOffset !== 0 ||
    (root.kind !== "storage" && root.kind !== "label") ||
    (root.kind === "storage" && root.requestId.includes(":parameter:"))
  )
    return null;
  const block = state.input.program.semantic.functions
    .find((fn) => bindingIdentityKey(fn.id) === bindingIdentityKey(state.owner))
    ?.blocks.find((candidate) => candidate.id === state.currentSemanticBlockId);
  const callArgument = block?.operations.some(
    (operation) => operation.kind === "call" && operation.arguments.includes(retainedId),
  );
  const last = block?.operations.at(-1);
  const terminalLocalReturn =
    root.kind === "storage" &&
    place.path.length === 0 &&
    last?.kind === "place-address" &&
    last.result === retainedId &&
    block?.terminator.kind === "return" &&
    block.terminator.value === retainedId;
  if (!callArgument && !terminalLocalReturn) return null;
  return root;
}

/**
 * Form an aggregate's exact address in a ZP pair, retaining a proved page displacement.
 * `beforeLoop` marks the address of a whole loop: only one-byte reads and writes will use it, so a
 * word index may be added straight to a fixed object.
 */
export function lowerAggregateAddress(
  place: SemanticPlace,
  state: FunctionLoweringState,
  source: SourceSpan,
  retainedId: string | null = null,
  accessBytes = 0,
  beforeLoop = false,
): {
  readonly instructions: readonly MachineInstruction[];
  readonly pointer: Extract<LoweredValue, { readonly kind: "storage" }>;
  readonly displacement: number;
} {
  const plan = aggregateAddressPlan(place, state, source);
  const returnedRoot =
    isReturnedLocalPlace(place, state) &&
    selectedStoragePlace(place, state.sourceFacts?.storage) === place;
  const root = loweredPlace(place, typeBytes(place.rootType!), false, state);
  if (
    returnedRoot &&
    plan.indices.length === 0 &&
    (plan.staticOffset === 0 ||
      (retainedId === null && accessBytes > 0 && plan.staticOffset + accessBytes <= 256))
  ) {
    const root = loweredPlace(place, 2, false, state);
    if (root.kind !== "storage")
      throw loweringFailure("Returned local base is not a retained pointer", source);
    state.aggregateAddressCache = null;
    return Object.freeze({
      instructions: Object.freeze([]),
      pointer: root,
      displacement: plan.staticOffset,
    });
  }
  // A borrowed object is ordinary storage: the language forbids placing objects
  // over device registers. An NMOS `(zp),Y` read or write that crosses a page
  // performs its extra dummy read inside the base address's own page, so it can
  // only touch ordinary memory. The base can therefore be staged once, with
  // whole pages of a constant offset added, and every constant field selected
  // with Y. Only plain field reads and writes publish that pointer for reuse;
  // copies and fills that later move the pointer keep their own requests.
  const borrowedBase =
    !returnedRoot &&
    (place.rootType?.kind === "array" || place.rootType?.kind === "struct") &&
    root.kind === "storage" &&
    root.requestId.includes(":parameter:");
  const fieldLow = plan.staticOffset & 0xff;
  const fieldPage = plan.staticOffset - fieldLow;
  const borrowedField =
    borrowedBase &&
    retainedId === null &&
    accessBytes > 0 &&
    plan.indices.length === 0 &&
    plan.staticOffset >= 0 &&
    fieldLow + accessBytes <= 0x100;
  const cache =
    retainedId !== null
      ? null
      : borrowedField
        ? createAggregateAddressCache(bindingIdentityKey(place.root), [], fieldPage)
        : reusableAggregateAddressCache(place, plan, accessBytes, state);
  const displacement = cache === null ? 0 : fieldLow;
  const pointerRequest = requestStorage(
    state,
    retainedId === null ? "aggregate-address" : `aggregate-address:${retainedId}`,
    "pointer",
    2,
    "zero-page-required",
    source,
    "Page-safe packed aggregate address",
  );
  const pointer: LoweredValue = Object.freeze({
    kind: "storage",
    requestId: pointerRequest.id,
    bytes: 2,
    signed: false,
  });
  if (cache !== null && state.aggregateAddressCache?.key === cache.key) {
    return Object.freeze({ instructions: Object.freeze([]), pointer, displacement });
  }
  if (retainedId === null) state.aggregateAddressCache = null;
  // Aggregate parameters contain a borrowed base address; copied scalar/enum
  // parameters contain the value itself, so their address names the SFA home.
  const parameterRoot =
    returnedRoot ||
    ((place.rootType?.kind === "array" || place.rootType?.kind === "struct") &&
      root.kind === "storage" &&
      root.requestId.includes(":parameter:"));
  // Any other label or frame home is the object itself, at an address the
  // assembler resolves.
  const fixedRoot =
    !parameterRoot && (root.kind === "label" || root.kind === "storage") ? root : null;
  const addressStaticOffset = cache === null ? plan.staticOffset : fieldPage;
  const instructions: MachineInstruction[] = [];
  const term = plan.indices.length === 1 ? plan.indices[0]! : null;
  const ordinal = term === null ? undefined : state.values.get(term.value);
  const ordinalMaximum = term === null ? undefined : state.ordinalBounds?.get(term.value);
  // A proved word maximum changes only address selection: its high byte is
  // already zero here. The original source value, home and later updates stay words.
  const byteOrdinal =
    ordinal?.kind === "zero-extended"
      ? ordinal.low
      : ordinal !== undefined &&
          ordinal.kind !== "condition" &&
          ordinal.bytes === 1 &&
          ordinal.signed !== true
        ? ordinal
        : ordinal !== undefined &&
            (ordinal.kind === "storage" || ordinal.kind === "label") &&
            ordinal.bytes === 2 &&
            ordinal.signed !== true &&
            ordinalMaximum !== undefined &&
            ordinalMaximum >= 0n &&
            ordinalMaximum < 256n
          ? Object.freeze({ ...ordinal, bytes: 1 })
          : null;
  // The final check compares a narrowed loop counter in a split index with the word it was. Where
  // that word would not be known to fit a byte, the pointer is built as for a word: never longer.
  const origin = term === null ? undefined : state.loadOrigins.get(term.value);
  const addedDirectly = beforeLoop || (retainedId === null && accessBytes === 1);
  const narrowedWord =
    fixedRoot !== null &&
    addedDirectly &&
    ordinal?.kind === "zero-extended" &&
    (state.wordBounds?.get(term!.value) ?? 256n) >= 256n &&
    origin !== undefined &&
    state.fixedLoops?.counters.has(origin) === true &&
    place.path.some((step) => "split" in step);
  if (
    term?.stride === 1 &&
    byteOrdinal !== null &&
    !narrowedWord &&
    (!parameterRoot || addressStaticOffset === 0)
  ) {
    // Consume a live ordinal before loading the base. The carry from the low
    // sum enters the high byte, so this is still a full 16-bit address.
    appendLoadA(instructions, byteOrdinal, 0, state, source);
    // The exact adjacent nonwrapping ADC already leaves carry clear. Checked
    // guards can overwrite it, and retained values require the normal reset.
    const additionOwnsCarry =
      state.input.boundsCheck !== true &&
      state.byteOrdinalAdditions?.has(term.value) === true &&
      byteOrdinal.kind === "register" &&
      byteOrdinal.registers === "a" &&
      instructions.length === 0;
    if (!additionOwnsCarry)
      instructions.push(
        machineInstruction(state.input.profile.cpu, "clc", "implied", null, [], source),
      );
    for (const addressByte of ["low", "high"] as const) {
      const offset = addressByte === "low" ? 0 : 1;
      const operand = parameterRoot
        ? operandForValue(root, offset)
        : fixedRoot === null
          ? null
          : fixedAddressOperand(fixedRoot, addressStaticOffset, addressByte);
      if (operand === null) throw loweringFailure("Aggregate root has no stable address", source);
      instructions.push(
        machineInstruction(
          state.input.profile.cpu,
          addressByte === "low" ? "adc" : "lda",
          parameterRoot ? modeForValue(root, offset) : "immediate",
          operand,
          [],
          source,
        ),
      );
      if (addressByte === "high") {
        instructions.push(
          machineInstruction(
            state.input.profile.cpu,
            "adc",
            "immediate",
            Object.freeze({ kind: "immediate", value: 0 }),
            [],
            source,
          ),
        );
      }
      instructions.push(storeA(pointer, offset, state, source));
    }
    if (cache !== null) state.aggregateAddressCache = cache;
    return Object.freeze({ instructions: Object.freeze(instructions), pointer, displacement });
  }
  // A fixed object's address is known to the assembler, so a word index with
  // one-byte elements is added to it directly, with no copy of the index and
  // no base staged through the pointer. A borrowed pointer, a scaled or byte
  // index, or an address being formed for transport keeps its existing path.
  const fixedWordIndex =
    fixedRoot !== null &&
    addedDirectly &&
    term?.stride === 1 &&
    (narrowedWord ||
      ((ordinal?.kind === "storage" || ordinal?.kind === "label") &&
        ordinal.bytes === 2 &&
        ordinal.signed !== true))
      ? ordinal!
      : null;
  if (fixedRoot !== null && fixedWordIndex !== null) {
    instructions.push(
      ...fixedBaseWordIndex(
        place,
        fixedRoot,
        fixedWordIndex,
        addressStaticOffset,
        pointer,
        state,
        source,
      ),
    );
    if (cache !== null) state.aggregateAddressCache = cache;
    return Object.freeze({ instructions: Object.freeze(instructions), pointer, displacement });
  }
  // The usual path writes the base into the effective pointer before reading
  // the retained word index. Storage closure keeps that pointer separate
  // from both live inputs, so this access can add them directly into it.
  const directWordIndex =
    parameterRoot &&
    !returnedRoot &&
    place.rootType?.kind === "array" &&
    retainedId === null &&
    accessBytes === 1 &&
    plan.staticOffset === 0 &&
    term?.stride === 1 &&
    term.extent > 0x100 &&
    ordinal?.kind === "storage" &&
    ordinal.bytes === 2 &&
    ordinal.signed !== true
      ? ordinal
      : null;
  if (parameterRoot && directWordIndex === null) {
    if (addressStaticOffset === 0) {
      instructions.push(
        loadA(root, 0, state, source),
        storeA(pointer, 0, state, source),
        loadA(root, 1, state, source),
        storeA(pointer, 1, state, source),
      );
    } else if ((addressStaticOffset & 0xff) === 0) {
      // Whole pages change only the high byte: copy the low byte unchanged.
      instructions.push(
        loadA(root, 0, state, source),
        storeA(pointer, 0, state, source),
        loadA(root, 1, state, source),
        machineInstruction(state.input.profile.cpu, "clc", "implied", null, [], source),
        machineInstruction(
          state.input.profile.cpu,
          "adc",
          "immediate",
          Object.freeze({ kind: "immediate", value: (addressStaticOffset >> 8) & 0xff }),
          [],
          source,
        ),
        storeA(pointer, 1, state, source),
      );
    } else {
      // Add while loading the borrowed base, without first copying and reloading
      // the pair. Carry joins both bytes before the final access.
      instructions.push(
        loadA(root, 0, state, source),
        machineInstruction(state.input.profile.cpu, "clc", "implied", null, [], source),
        machineInstruction(
          state.input.profile.cpu,
          "adc",
          "immediate",
          Object.freeze({ kind: "immediate", value: addressStaticOffset & 0xff }),
          [],
          source,
        ),
        storeA(pointer, 0, state, source),
        loadA(root, 1, state, source),
        machineInstruction(
          state.input.profile.cpu,
          "adc",
          "immediate",
          Object.freeze({ kind: "immediate", value: (addressStaticOffset >> 8) & 0xff }),
          [],
          source,
        ),
        storeA(pointer, 1, state, source),
      );
    }
  } else if (!parameterRoot) {
    if (fixedRoot === null) throw loweringFailure("Aggregate root has no stable address", source);
    for (const addressByte of ["low", "high"] as const) {
      const operand = fixedAddressOperand(fixedRoot, addressStaticOffset, addressByte);
      instructions.push(
        machineInstruction(state.input.profile.cpu, "lda", "immediate", operand, [], source),
        storeA(pointer, addressByte === "low" ? 0 : 1, state, source),
      );
    }
  }

  for (const term of plan.indices) {
    const scaled =
      directWordIndex === null
        ? lowerAggregateIndex(term, state, source)
        : { instructions: [], value: directWordIndex };
    const base = directWordIndex === null ? pointer : root;
    const byteOffset = scaled.value.kind !== "condition" && scaled.value.bytes === 1;
    instructions.push(...scaled.instructions);
    instructions.push(
      loadA(base, 0, state, source),
      machineInstruction(state.input.profile.cpu, "clc", "implied", null, [], source),
      machineInstruction(
        state.input.profile.cpu,
        "adc",
        modeForValue(scaled.value),
        operandForValue(scaled.value, 0),
        [],
        source,
      ),
      storeA(pointer, 0, state, source),
      loadA(base, 1, state, source),
      machineInstruction(
        state.input.profile.cpu,
        "adc",
        byteOffset ? "immediate" : modeForValue(scaled.value, 1),
        byteOffset
          ? Object.freeze({ kind: "immediate", value: 0 })
          : operandForValue(scaled.value, 1),
        [],
        source,
      ),
      storeA(pointer, 1, state, source),
    );
  }
  if (cache !== null) state.aggregateAddressCache = cache;
  return Object.freeze({
    instructions: Object.freeze(instructions),
    pointer,
    displacement,
  });
}

/**
 * The low byte of a fixed object's address plus a static offset, when lowering
 * already knows it. Only a global placed at a fixed address or aligned to a
 * whole page qualifies; frame homes and unplaced globals are placed later.
 */
function knownBaseLowByte(
  place: SemanticPlace,
  root: Extract<LoweredValue, { readonly kind: "label" | "storage" }>,
  offset: number,
  state: FunctionLoweringState,
): number | undefined {
  const selected = selectedStoragePlace(place, state.sourceFacts?.storage);
  if (
    root.kind !== "label" ||
    selected.asset !== undefined ||
    root.label !== bindingLabel("global", selected.root)
  )
    return undefined;
  const key = bindingIdentityKey(selected.root);
  const placement = state.input.program.semantic.globals.find(
    (global) => bindingIdentityKey(global.id) === key,
  )?.placement;
  if (placement === undefined || placement === null) return undefined;
  if (placement.at !== null) return (placement.at + offset) & 0xff;
  return placement.align >= 0x100 ? offset & 0xff : undefined;
}

/**
 * Add an unsigned word index straight to a fixed object's address.
 *
 * A placed global, an unplaced global, or a local in a static frame has an
 * address the assembler knows, so the base enters as two immediate operands
 * and the index is read once, low byte then high byte, exactly as the copying
 * form reads it. The carry from the low sum joins the high sum, so the pointer
 * is the same full 16-bit address, wrapping the same way. When the base's low
 * byte is known to be zero the low sum cannot carry and is skipped.
 * @param root The object's label or certified frame home, never a borrowed pointer.
 * @param index Retained word index in memory, element size one.
 * @param offset Static offset folded into the address operands.
 * @param pointer Zero-page pair receiving the effective address.
 * @returns Instructions that leave the effective address in the pointer.
 * @example fixedBaseWordIndex(place, label, index, 0, pointer, state, source)
 */
function fixedBaseWordIndex(
  place: SemanticPlace,
  root: Extract<LoweredValue, { readonly kind: "label" | "storage" }>,
  index: LoweredValue,
  offset: number,
  pointer: LoweredValue,
  state: FunctionLoweringState,
  source: SourceSpan,
): readonly MachineInstruction[] {
  const cpu = state.input.profile.cpu;
  const clc = () => machineInstruction(cpu, "clc", "implied", null, [], source);
  const high = machineInstruction(
    cpu,
    "adc",
    "immediate",
    fixedAddressOperand(root, offset, "high"),
    [],
    source,
  );
  if (knownBaseLowByte(place, root, offset, state) === 0)
    return [
      loadA(index, 0, state, source),
      storeA(pointer, 0, state, source),
      loadA(index, 1, state, source),
      clc(),
      high,
      storeA(pointer, 1, state, source),
    ];
  return [
    loadA(index, 0, state, source),
    clc(),
    machineInstruction(
      cpu,
      "adc",
      "immediate",
      fixedAddressOperand(root, offset, "low"),
      [],
      source,
    ),
    storeA(pointer, 0, state, source),
    loadA(index, 1, state, source),
    high,
    storeA(pointer, 1, state, source),
  ];
}

/**
 * One byte of a fixed object's address, plus a static offset, as an operand
 * the assembler resolves. Labels name globals; storage requests name frame
 * homes that storage closure places before emission.
 * @param root The object's label or certified frame home, never a borrowed pointer.
 * @param offset Static offset added before the byte is taken.
 * @param addressByte Which byte of the 16-bit address the operand selects.
 * @returns An immediate-ready operand for that address byte.
 * @example fixedAddressOperand(label, 300, "high") // #>(label + 300)
 */
function fixedAddressOperand(
  root: Extract<LoweredValue, { readonly kind: "label" | "storage" }>,
  offset: number,
  addressByte: "low" | "high",
) {
  return root.kind === "label"
    ? Object.freeze({ kind: "label" as const, label: root.label, offset, addressByte })
    : Object.freeze({ kind: "storage" as const, requestId: root.requestId, offset, addressByte });
}

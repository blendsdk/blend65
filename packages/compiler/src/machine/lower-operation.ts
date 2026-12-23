import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { scalarWarning } from "../frontend/constants.js";
import type { SemanticBlock, SemanticOperation } from "../semantic/operations.js";
import type { CallOperation, IndirectCallOperation } from "../semantic/operations.js";
import type { InterruptRoute } from "../semantic/whole-program.js";
import { nmiLocalElisionKey } from "../semantic/nmi-register-locals.js";
import { lowerConversion } from "./lower-conversion.js";
import { machineInstruction, type LoweredValue } from "./lower-control.js";
import { lowerMemoryRead, lowerMemoryWrite } from "./lower-memory.js";
import { advanceAggregateInductionAddress } from "./lower-induction.js";
import { lowerAggregatePlaceCopy } from "./lower-aggregate-copy.js";
import { lowerAggregate, lowerCapturedAggregatePlace } from "./lower-aggregate-build.js";
import { aggregateAddressPlan, fixedAggregateSource } from "./lower-aggregate-place.js";
import type { MachineInstruction } from "./machine-types.js";
import {
  lowerAggregateAddress,
  lowerAggregateLoad,
  lowerAggregateStore,
} from "./lower-aggregate.js";
import {
  canForwardByteArithmetic,
  lowerBitwise,
  lowerConstantMultiply,
  lowerFixedShift,
} from "./lower-scalar.js";
import {
  lowerArithmetic,
  lowerBcdArithmetic,
  lowerBcdTwoReadWord,
  lowerBcdWordToConstantMemory,
} from "./lower-arithmetic.js";
import { lowerUnary } from "./lower-unary.js";
import { lowerComparison } from "./lower-comparison.js";
import { lowerRuntimeMultiply } from "./lower-multiply.js";
import { lowerRuntimeDivision } from "./lower-division.js";
import {
  loweringFailure,
  appendLoadA,
  bindingLabel,
  isSignedType,
  isReturnedLocalPlace,
  loweredPlace,
  requestStorage,
  retainMachineValue,
  labelStore,
  storeA,
  type FunctionLoweringState,
  typeBytes,
} from "./lower-state.js";
import { xMayBeHeld } from "./lower-variable-shift.js";

import { potentialValueInputs } from "../semantic/value-lifetimes.js";
import { lowerDirectCall } from "./lower-call.js";
import { lowerPlatformOperation } from "./lower-platform.js";
import { lowerLoadUnit } from "./lower-load-unit.js";
import { declaredStorage } from "../storage/selection.js";

/** Return the preplanned home used to preserve one loaded scalar, when required. */
function loadedValueStage(
  operation: Extract<SemanticOperation, { readonly kind: "load" }>,
  state: FunctionLoweringState,
): LoweredValue | null {
  const requestId = `${bindingIdentityKey(state.owner)}:argument-stage:${operation.result}`;
  if (declaredStorage(state.input, (id) => id === requestId) === undefined) return null;
  return Object.freeze({
    kind: "storage",
    requestId,
    bytes: typeBytes(operation.type),
    signed: isSignedType(operation.type),
  });
}

/**
 * A forwarded raw read may serve an ordinary load only when that load's sole
 * consumer is the immediately following machine operation. Calls, dynamic
 * addresses, merges and staged arguments can clobber or need to retain A.
 */
function adjacentForwardedConsumer(
  result: string,
  block: SemanticBlock | undefined,
  operationIndex: number | undefined,
  state: FunctionLoweringState,
): boolean {
  if (block === undefined || operationIndex === undefined) return false;
  if (!state.singleUseValues.has(result)) return false;
  let index = operationIndex + 1;
  while (block.operations[index]?.kind === "constant") index += 1;
  const consumer = block.operations[index];
  if (consumer === undefined)
    return block.terminator.kind === "return" && block.terminator.value === result;
  if (
    consumer.kind === "store" &&
    consumer.value === result &&
    consumer.place.path.every((component) => component.kind === "field")
  )
    return true;
  if (
    consumer.kind === "binary" &&
    ["&", "|", "^", "==", "!="].includes(consumer.operator) &&
    consumer.left === result
  )
    return true;
  if (consumer.kind === "memory-write" && consumer.value === result) {
    const address = block.operations.find(
      (operation) => "result" in operation && operation.result === consumer.address,
    );
    return address?.kind === "constant";
  }
  return (
    consumer.kind === "platform" &&
    consumer.arguments.length === 1 &&
    consumer.arguments[0] === result
  );
}

/**
 * Select one typed operation, preserving source order. The owning block, when
 * supplied by the function selector, proves immediate branch consumption. Its
 * byte-return-arm proof permits a disposable index only at that terminal consumer.
 * Its loop index proves bounded arithmetic adjacency without rescanning the block.
 * The preceding emitted instruction, if present, is from the same machine block.
 */
export function lowerOperation(
  operation: SemanticOperation,
  state: FunctionLoweringState,
  selectedInterruptRoute?: InterruptRoute,
  block?: SemanticBlock,
  byteReturnArms = false,
  operationIndex?: number,
  previous?: MachineInstruction,
  originalCall?: CallOperation | IndirectCallOperation,
  resultOccurrence?: string,
): readonly MachineInstruction[] {
  if (
    operation.kind === "call" ||
    operation.kind === "indirect-call" ||
    operation.kind === "memory-write" ||
    operation.kind === "platform" ||
    operation.kind === "load-unit" ||
    operation.kind === "cpu-control" ||
    operation.kind === "bcd" ||
    (operation.kind === "binary" && operation.operator !== "/" && operation.operator !== "%")
  ) {
    state.divisionReuse = null;
  } else if (operation.kind === "store" && state.divisionReuse !== null) {
    const written = bindingIdentityKey(operation.place.root);
    if (written === state.divisionReuse.left || written === state.divisionReuse.right) {
      state.divisionReuse = null;
    }
  }
  let advancesAggregateInduction = false;
  if (
    operation.kind === "call" ||
    operation.kind === "indirect-call" ||
    operation.kind === "memory-write"
  ) {
    state.aggregateAddressCache = null;
  } else if (operation.kind === "store" && state.aggregateAddressCache !== null) {
    const storedRoot = loweredPlace(
      operation.place,
      typeBytes(operation.place.rootType ?? operation.type),
      isSignedType(operation.type),
      state,
    );
    const changesCachedIndex =
      storedRoot.kind === "storage" &&
      state.aggregateAddressCache.indexRequestIds.includes(storedRoot.requestId);
    if (changesCachedIndex) {
      const induction = state.aggregateInduction;
      advancesAggregateInduction =
        induction !== null &&
        operation.span.start === induction.updateSourceStart &&
        storedRoot.kind === "storage" &&
        storedRoot.requestId === induction.indexRequestId &&
        state.aggregateAddressCache.key === induction.cache.key;
      if (!advancesAggregateInduction) state.aggregateAddressCache = null;
    }
  }
  if (operation.kind === "cpu-control") {
    const opcode = operation.control.slice(4);
    return Object.freeze([
      machineInstruction(state.input.profile.cpu, opcode, "implied", null, [], operation.span),
    ]);
  }
  if (operation.kind === "bcd") {
    const left = state.values.get(operation.left);
    const right = state.values.get(operation.right);
    if (left === undefined || right === undefined) {
      throw loweringFailure("BCD operand was not lowered", operation.span);
    }
    const directWrite = state.directBcdWrites.get(operation.result);
    if (directWrite !== undefined) {
      const address = state.values.get(directWrite.address);
      if (address?.kind !== "constant") {
        throw loweringFailure("Direct word BCD write has no fixed address", directWrite.span);
      }
      return lowerBcdWordToConstantMemory(
        operation,
        directWrite,
        left,
        right,
        address.value,
        state,
      );
    }
    const lowered = lowerBcdArithmetic(operation, left, right, state);
    const retained = retainMachineValue(
      operation.result,
      lowered.result,
      lowered.instructions,
      operation.type,
      operation.span,
      state,
    );
    state.values.set(operation.result, retained.value);
    return retained.instructions;
  }
  if (operation.kind === "constant") {
    const width = typeBytes(operation.type) === 1 ? 1 : 2;
    const value =
      typeof operation.value === "boolean" ? Number(operation.value) : Number(operation.value);
    state.values.set(
      operation.result,
      Object.freeze({
        kind: "constant",
        value,
        bytes: width,
        signed: isSignedType(operation.type),
      }),
    );
    return Object.freeze([]);
  }
  if (operation.kind === "array-count") {
    const parameter = state.input.program.semantic.functions
      .find(({ id }) => bindingIdentityKey(id) === bindingIdentityKey(state.owner))
      ?.parameters.find(
        ({ id }) => bindingIdentityKey(id) === bindingIdentityKey(operation.parameter),
      );
    if (!parameter?.outerUnsized) {
      throw loweringFailure("Array count has no borrowed parameter home", operation.span);
    }
    state.values.set(
      operation.result,
      Object.freeze({
        kind: "storage",
        requestId: `${bindingIdentityKey(state.owner)}:parameter:${bindingIdentityKey(operation.parameter)}`,
        offset: 2,
        bytes: 2,
        signed: false,
      }),
    );
    return Object.freeze([]);
  }
  if (operation.kind === "load") {
    if (state.heldByteValues?.has(operation.result) === true) {
      // The incoming edge proved A still holds this exact stable byte, and the
      // block begins with this load, so no instruction can have changed A.
      state.loadOrigins.set(operation.result, bindingIdentityKey(operation.place.root));
      state.values.set(
        operation.result,
        Object.freeze({
          kind: "register" as const,
          registers: "a" as const,
          bytes: 1,
          signed: isSignedType(operation.type),
        }),
      );
      return Object.freeze([]);
    }
    if (operation.place.path.length === 0) {
      state.loadOrigins.set(operation.result, bindingIdentityKey(operation.place.root));
      const stackKey = nmiLocalElisionKey(
        state.interruptDepth.domain,
        state.interruptDepth.activationRoot,
        bindingIdentityKey(operation.place.root),
      );
      if (state.stackRetainedBindings.has(stackKey)) {
        const slot = state.stackSlots.get(stackKey);
        if (slot === undefined)
          throw loweringFailure(
            "Stack-retained NMI local was loaded before its store",
            operation.span,
          );
        state.values.set(
          operation.result,
          Object.freeze({
            kind: "stack",
            slot,
            bytes: 1,
            signed: false,
            consume: state.stackConsumedValues.has(operation.result),
          }),
        );
        return Object.freeze([]);
      }
      if (
        state.elidedLocalBindings.has(
          nmiLocalElisionKey(
            state.interruptDepth.domain,
            state.interruptDepth.activationRoot,
            bindingIdentityKey(operation.place.root),
          ),
        )
      ) {
        // The inventory omitted this local's home. A constant initializer is
        // resolved from the single preceding store; a direct read is still in A
        // and the single consumer can use it directly.
        const initializer =
          block === undefined || operationIndex === undefined
            ? undefined
            : block.operations
                .slice(0, operationIndex)
                .reverse()
                .find(
                  (candidate): candidate is Extract<SemanticOperation, { kind: "store" }> =>
                    candidate.kind === "store" &&
                    candidate.place.path.length === 0 &&
                    bindingIdentityKey(candidate.place.root) ===
                      bindingIdentityKey(operation.place.root),
                );
        const stored = initializer === undefined ? undefined : state.values.get(initializer.value);
        if (stored?.kind === "constant") {
          state.values.set(operation.result, stored);
          return Object.freeze([]);
        }
        if (
          stored?.kind === "zero-extended" &&
          stored.low.kind === "register" &&
          stored.low.registers === "a" &&
          stored.low.bytes === 1
        ) {
          state.values.set(operation.result, stored);
          return Object.freeze([]);
        }
        state.values.set(
          operation.result,
          Object.freeze({ kind: "register", registers: "a", bytes: 1, signed: false }),
        );
        state.forwardedRegisterValues.add(operation.result);
        state.zeroFlagValues.add(operation.result);
        return Object.freeze([]);
      }
    }
    const forwardedAggregate = state.forwardedAggregateLoads.get(operation.result);
    if (
      forwardedAggregate !== undefined &&
      typeBytes(operation.type) === 1 &&
      adjacentForwardedConsumer(operation.result, block, operationIndex, state) &&
      state.values.get(forwardedAggregate)?.kind === "constant"
    ) {
      state.values.set(
        operation.result,
        Object.freeze({
          kind: "register" as const,
          registers: "a" as const,
          bytes: 1,
          signed: false,
        }),
      );
      return Object.freeze([]);
    }
    const forwardedStore = state.forwardedStoreLoads.get(operation.result);
    if (
      forwardedStore !== undefined &&
      typeBytes(operation.type) === 1 &&
      adjacentForwardedConsumer(operation.result, block, operationIndex, state)
    ) {
      const stored = state.values.get(forwardedStore);
      const source =
        stored?.kind === "constant"
          ? Object.freeze({
              kind: "register" as const,
              registers: "a" as const,
              bytes: 1,
              signed: false,
            })
          : stored;
      if (source?.kind === "register" && source.registers === "a" && source.bytes === 1) {
        state.values.set(operation.result, source);
        return Object.freeze([]);
      }
    }
    if (state.repeatedFixedPlaceLoads.has(operation.result)) {
      // The identical read just before this one left the byte in A, and the only
      // instruction since was a store, which writes neither a register nor a
      // flag. So the byte and the flags describing it are both still in place and
      // this load would be a complete no-op. A fixed element emits its load as
      // its own only instruction, so contributing nothing is what omitting it
      // means here; the sibling routes above already reach that same state by
      // other arguments.
      state.loadOrigins.set(operation.result, bindingIdentityKey(operation.place.root));
      state.values.set(
        operation.result,
        Object.freeze({
          kind: "register" as const,
          registers: "a" as const,
          bytes: 1,
          signed: isSignedType(operation.type),
        }),
      );
      return Object.freeze([]);
    }
    const forwardedRead = state.forwardedPlaceLoads.get(operation.result);
    if (
      forwardedRead !== undefined &&
      !state.subtractRightInX.has(forwardedRead) &&
      typeBytes(operation.type) === 1 &&
      loadedValueStage(operation, state) === null &&
      adjacentForwardedConsumer(operation.result, block, operationIndex, state)
    ) {
      const source = loweredPlace(
        operation.place,
        typeBytes(operation.type),
        isSignedType(operation.type),
        state,
      );
      if (source.kind === "storage") {
        state.values.set(
          operation.result,
          Object.freeze({
            kind: "register" as const,
            registers: "a" as const,
            bytes: 1,
            signed: isSignedType(operation.type),
          }),
        );
        return Object.freeze([]);
      }
    }
    const width = typeBytes(operation.type);
    let source: LoweredValue;
    let instructions: readonly MachineInstruction[] = Object.freeze([]);
    if (operation.place.path.length > 0) {
      const lowered = lowerAggregateLoad(operation, state);
      const retained = retainMachineValue(
        operation.result,
        lowered.result,
        lowered.instructions,
        operation.type,
        operation.span,
        state,
      );
      source = retained.value;
      instructions = retained.instructions;
    } else {
      source = loweredPlace(operation.place, width, isSignedType(operation.type), state);
    }
    const stage =
      operation.type.kind === "array" || operation.type.kind === "struct"
        ? null
        : loadedValueStage(operation, state);
    if (stage === null) {
      state.values.set(operation.result, source);
      return instructions;
    }
    const staged = [...instructions];
    for (let offset = 0; offset < width; offset += 1) {
      appendLoadA(staged, source, offset, state, operation.span);
      staged.push(storeA(stage, offset, state, operation.span));
    }
    state.values.set(operation.result, stage);
    return Object.freeze(staged);
  }
  if (operation.kind === "store") {
    const value = state.values.get(operation.value);
    if (value === undefined) throw loweringFailure("Stored value was not lowered", operation.span);
    if (
      operation.place.path.length === 0 &&
      state.stackRetainedBindings.has(
        nmiLocalElisionKey(
          state.interruptDepth.domain,
          state.interruptDepth.activationRoot,
          bindingIdentityKey(operation.place.root),
        ),
      )
    ) {
      if (value.kind !== "register" || value.registers !== "a" || value.bytes !== 1)
        throw loweringFailure(
          "Stack-retained NMI local store is not the direct-read or masked byte",
          operation.span,
        );
      state.stackDepth += 1;
      state.stackXValid = false;
      state.stackXBulkDepth = null;
      state.stackSlots.set(
        nmiLocalElisionKey(
          state.interruptDepth.domain,
          state.interruptDepth.activationRoot,
          bindingIdentityKey(operation.place.root),
        ),
        state.stackDepth,
      );
      return Object.freeze([
        machineInstruction(state.input.profile.cpu, "pha", "implied", null, [], operation.span),
      ]);
    }
    const aggregateSource = state.aggregatePlaces.get(operation.value);
    if (
      aggregateSource !== undefined &&
      aggregateSource.path.length === 0 &&
      operation.place.path.length === 0 &&
      isReturnedLocalPlace(operation.place, state) &&
      bindingIdentityKey(aggregateSource.root) === bindingIdentityKey(operation.place.root)
    )
      return Object.freeze([]);
    if (aggregateSource !== undefined) {
      return lowerAggregatePlaceCopy(operation, aggregateSource, state);
    }
    if (
      operation.place.path.length === 0 &&
      state.elidedLocalBindings.has(
        nmiLocalElisionKey(
          state.interruptDepth.domain,
          state.interruptDepth.activationRoot,
          bindingIdentityKey(operation.place.root),
        ),
      )
    ) {
      // The only store of this NMI local is its initializer. A constant needs
      // no runtime value; a direct read is already in A. The home was omitted
      // before allocation, so the store emits nothing.
      const elidedValue =
        value.kind === "constant" ||
        (value.kind === "register" && value.registers === "a" && value.bytes === 1) ||
        (value.kind === "zero-extended" &&
          value.low.kind === "register" &&
          value.low.registers === "a" &&
          value.low.bytes === 1);
      if (!elidedValue)
        throw loweringFailure(
          "Elided NMI local store is not a constant, direct-read or zero-extended initializer",
          operation.span,
        );
      return Object.freeze([]);
    }
    if (operation.place.path.length > 0) {
      return lowerAggregateStore(operation, value, state);
    }
    const instructions: MachineInstruction[] = [];
    // The arithmetic that produced this value may already have written it into this very home,
    // in which case there is nothing left to move. Agreement of two independent facts is
    // required: the selection admitted this exact store, and the emitter recorded that it really
    // did write the destination. Either one alone would drop a move that is still needed.
    //
    // The recorded outcome is consumed here rather than merely read. An expanded loop lowers the
    // same operations once per occurrence, and the emitter's decision belongs to one of them, so
    // leaving the record in place would let a later occurrence inherit an answer it never gave.
    const alreadyInPlace =
      state.forwardedWordAssignments.get(operation.value)?.store === operation &&
      state.forwardedWordResults.delete(operation.value);
    if (!alreadyInPlace) {
      const place = loweredPlace(
        operation.place,
        typeBytes(operation.type),
        isSignedType(operation.type),
        state,
      );
      for (let offset = 0; offset < typeBytes(operation.type); offset += 1) {
        appendLoadA(instructions, value, offset, state, operation.span);
        instructions.push(
          labelStore(
            storeA(place, offset, state, operation.span),
            { kind: "store", span: operation.span, place: operation.place, byte: offset },
            state.input,
          ),
        );
      }
    }
    // An induction-advancing assignment still has to advance the address it drives, whether or
    // not the value itself needed moving.
    if (advancesAggregateInduction && state.aggregateInduction !== null) {
      instructions.push(
        ...advanceAggregateInductionAddress(state.aggregateInduction, state, operation.span),
      );
    }
    return Object.freeze(instructions);
  }
  if (operation.kind === "convert") return lowerConversion(operation, state);
  if (operation.kind === "unary") {
    const lowered = lowerUnary(operation, state, block, byteReturnArms);
    const retained = retainMachineValue(
      operation.result,
      lowered.result,
      lowered.instructions,
      operation.type,
      operation.span,
      state,
    );
    state.values.set(operation.result, retained.value);
    return retained.instructions;
  }
  if (operation.kind === "aggregate") {
    const lowered = lowerAggregate(operation, state);
    const retained = retainMachineValue(
      operation.result,
      lowered.result,
      lowered.instructions,
      operation.type,
      operation.span,
      state,
    );
    state.values.set(operation.result, retained.value);
    return retained.instructions;
  }
  if (operation.kind === "merge") {
    const bytes = typeBytes(operation.type);
    const request = requestStorage(
      state,
      `merge:${operation.result}`,
      "temporary",
      bytes,
      "ram",
      operation.span,
      "Value selected by mutually exclusive predecessors",
      operation.type,
    );
    const destination: LoweredValue = Object.freeze({
      kind: "storage",
      requestId: request.id,
      bytes,
      signed: isSignedType(operation.type),
    });
    state.values.set(operation.result, destination);
    for (const incoming of operation.incoming) {
      state.mergeCopies.push({
        predecessor: incoming.block,
        incoming: incoming.value,
        destination,
        bytes,
        source: operation.span,
      });
    }
    return Object.freeze([]);
  }
  if (operation.kind === "binary") {
    const left = state.values.get(operation.left);
    const right = state.values.get(operation.right);
    if (left === undefined || right === undefined) {
      throw loweringFailure("Binary operand was not lowered", operation.span);
    }
    const comparison = ["<", "<=", ">", ">=", "==", "!="].includes(operation.operator);
    let lowered: {
      readonly instructions: readonly MachineInstruction[];
      readonly result: LoweredValue;
    };
    let selectedHelper: "multiply" | "division" | null = null;
    let selectedConstantMultiply: number | null = null;
    const constantComparison =
      comparison &&
      (operation.operator === "==" || operation.operator === "!=") &&
      left.kind === "constant" &&
      right.kind === "constant" &&
      left.bytes === right.bytes &&
      state.materializedValues.has(operation.result);
    if (constantComparison) {
      const equal =
        left.kind === "constant" && right.kind === "constant" && left.value === right.value;
      const value = operation.operator === "==" ? equal : !equal;
      // The result is a compile-time constant. Emitting no instruction keeps
      // every consumer free to materialize it with its own load; forwarding a
      // register here would assume an adjacency the comparison does not prove.
      lowered = Object.freeze({
        instructions: Object.freeze([]),
        result: Object.freeze({
          kind: "constant" as const,
          value: value ? 1 : 0,
          bytes: 1,
          signed: false,
        }),
      });
    } else if (comparison) {
      // An adjacent forwarded byte read already owns Z for its closed terminal
      // choice. Reuse only that proved flag; ordinary call results and stored
      // Boolean values still need the normal comparison machinery.
      const zeroOwner =
        left.kind === "register" && left.registers === "a" && left.bytes === 1
          ? left
          : left.kind === "zero-extended" &&
              left.low.kind === "register" &&
              left.low.registers === "a" &&
              left.low.bytes === 1
            ? left.low
            : null;
      const readOwnsZero =
        (operation.operator === "==" || operation.operator === "!=") &&
        zeroOwner !== null &&
        right.kind === "constant" &&
        right.value === 0 &&
        state.forwardedRegisterValues.has(operation.left) &&
        state.zeroFlagValues.has(operation.left) &&
        state.branchConditions.has(operation.result) &&
        !state.materializedValues.has(operation.result);
      const booleanMasked =
        state.booleanShiftValues.has(operation.left) || state.booleanValues.has(operation.left)
          ? operation.left
          : state.booleanShiftValues.has(operation.right)
            ? operation.right
            : undefined;
      const booleanShift =
        booleanMasked === undefined
          ? undefined
          : (state.booleanShiftValues.get(booleanMasked) ??
            (state.booleanValues.has(booleanMasked) ? 0 : undefined));
      const maskedValue = booleanMasked === operation.left ? left : right;
      const zeroValue = booleanMasked === operation.left ? right : left;
      const maskedRegister =
        maskedValue.kind === "register" && maskedValue.registers === "a" && maskedValue.bytes === 1
          ? maskedValue
          : maskedValue.kind === "zero-extended" &&
              maskedValue.low.kind === "register" &&
              maskedValue.low.registers === "a" &&
              maskedValue.low.bytes === 1
            ? maskedValue.low
            : null;
      const booleanIdentity =
        (operation.operator === "==" || operation.operator === "!=") &&
        booleanMasked !== undefined &&
        maskedRegister !== null &&
        zeroValue.kind === "constant" &&
        zeroValue.value === 0 &&
        booleanShift !== undefined &&
        state.materializedValues.has(operation.result);
      const booleanIdentityInstructions = (() => {
        if (!booleanIdentity || booleanShift === undefined) return null;
        const instructions: MachineInstruction[] = [];
        for (let shift = 0; shift < booleanShift; shift += 1)
          instructions.push(
            machineInstruction(
              state.input.profile.cpu,
              "lsr",
              "accumulator",
              null,
              [],
              operation.span,
            ),
          );
        if (operation.operator === "==")
          instructions.push(
            machineInstruction(
              state.input.profile.cpu,
              "eor",
              "immediate",
              Object.freeze({ kind: "immediate", value: 1 }),
              [],
              operation.span,
            ),
          );
        return Object.freeze(instructions);
      })();
      lowered = readOwnsZero
        ? Object.freeze({
            instructions: Object.freeze([]),
            result: Object.freeze({
              kind: "condition" as const,
              whenTrue: operation.operator === "==" ? ("beq" as const) : ("bne" as const),
              usesFlag: "z" as const,
            }),
          })
        : booleanIdentityInstructions !== null
          ? Object.freeze({
              instructions: booleanIdentityInstructions,
              result: Object.freeze({
                kind: "register" as const,
                registers: "a" as const,
                bytes: 1,
                signed: false,
              }),
            })
          : lowerComparison(operation, left, right, state);
    } else if (operation.operator === "+" || operation.operator === "-") {
      lowered = lowerArithmetic(operation, left, right, state);
    } else if (["&", "|", "^"].includes(operation.operator)) {
      lowered = lowerBitwise(operation, left, right, state);
    } else if (operation.operator === "<<" || operation.operator === ">>") {
      if (right.kind !== "constant") {
        throw loweringFailure(
          "This lowering slice requires a constant shift count",
          operation.span,
        );
      }
      const block =
        operation.operator === ">>" && right.value === 6
          ? state.blockIndexFolds?.get(operation.result)
          : undefined;
      lowered =
        block !== undefined
          ? Object.freeze({
              instructions: Object.freeze([]),
              result: Object.freeze({
                kind: "label" as const,
                label: block.label,
                ...(block.offset === 0 ? {} : { offset: block.offset }),
                bytes: 1,
                signed: false,
                addressTransform: "block-index" as const,
              }),
            })
          : lowerFixedShift(
              operation,
              left,
              right.value,
              operation.operator === "<<" ? "left" : "right",
              state,
            );
    } else if (operation.operator === "*") {
      if (right.kind === "constant") {
        lowered = lowerConstantMultiply(operation, left, right.value, state);
        selectedConstantMultiply = right.value;
      } else if (left.kind === "constant") {
        lowered = lowerConstantMultiply(operation, right, left.value, state);
        selectedConstantMultiply = left.value;
      } else {
        lowered = lowerRuntimeMultiply(operation, left, right, state);
        selectedHelper = "multiply";
      }
    } else if (operation.operator === "/" || operation.operator === "%") {
      const divisor = right.kind === "constant" ? right.value : null;
      const block =
        operation.operator === "/" && divisor === 64
          ? state.blockIndexFolds?.get(operation.result)
          : undefined;
      if (block !== undefined) {
        lowered = Object.freeze({
          instructions: Object.freeze([]),
          result: Object.freeze({
            kind: "label" as const,
            label: block.label,
            ...(block.offset === 0 ? {} : { offset: block.offset }),
            bytes: 1,
            signed: false,
            addressTransform: "block-index" as const,
          }),
        });
      } else if (
        !isSignedType(operation.type) &&
        divisor !== null &&
        divisor > 0 &&
        Number.isInteger(divisor) &&
        (divisor & (divisor - 1)) === 0
      ) {
        lowered =
          operation.operator === "/"
            ? lowerFixedShift(operation, left, Math.log2(divisor), "right", state)
            : lowerBitwise(
                { ...operation, operator: "&" },
                left,
                Object.freeze({
                  kind: "constant",
                  value: divisor - 1,
                  bytes: typeBytes(operation.type),
                  signed: false,
                }),
                state,
              );
      } else {
        const leftOrigin = state.loadOrigins.get(operation.left);
        const rightOrigin = state.loadOrigins.get(operation.right);
        const helper = `${typeBytes(operation.type)}:${isSignedType(operation.type)}`;
        const reusable =
          leftOrigin !== undefined &&
          rightOrigin !== undefined &&
          state.divisionReuse?.left === leftOrigin &&
          state.divisionReuse.right === rightOrigin &&
          state.divisionReuse.helper === helper;
        lowered = lowerRuntimeDivision(operation, left, right, state, reusable);
        selectedHelper = reusable ? null : "division";
        state.divisionReuse =
          leftOrigin === undefined || rightOrigin === undefined
            ? null
            : Object.freeze({ left: leftOrigin, right: rightOrigin, helper });
      }
    } else {
      throw loweringFailure(
        `Binary operator '${operation.operator}' is not admitted by this lowering slice`,
        operation.span,
      );
    }
    const maskMerge = (() => {
      if (
        operation.operator !== "&" ||
        operation.integer === null ||
        operation.integer.width !== 8 ||
        block === undefined ||
        operationIndex === undefined
      )
        return false;
      const consumer = block.operations
        .slice(operationIndex + 1)
        .find((next) => potentialValueInputs(next).includes(operation.result));
      if (consumer?.kind !== "binary" || consumer.operator !== "|") return false;
      const other = potentialValueInputs(consumer).find((value) => value !== operation.result);
      const otherAnd = block.operations.find(
        (next) => next.kind === "binary" && next.operator === "&" && next.result === other,
      );
      if (otherAnd?.kind !== "binary") return false;
      const literal = (value: string) => {
        const definition = block.operations.find(
          (next) => "result" in next && next.result === value,
        );
        return definition?.kind === "constant" ? String(definition.value) : undefined;
      };
      const left = literal(operation.right),
        right = literal(otherAnd.right);
      return left !== undefined && left === right;
    })();
    const retained = canForwardByteArithmetic(operation, block, state, operationIndex)
      ? { instructions: lowered.instructions, value: lowered.result }
      : retainMachineValue(
          operation.result,
          lowered.result,
          lowered.instructions,
          operation.type,
          operation.span,
          state,
          { zeroPagePreferred: maskMerge },
        );
    state.values.set(operation.result, retained.value);
    const callSiteCycles = retained.instructions.reduce(
      (cycles, instruction) => cycles + instruction.cost.maxCycles,
      0,
    );
    const width = typeBytes(operation.type) * 8;
    if (selectedHelper === "multiply") {
      // The bounded shift/add loop runs once per result bit; about half the bits take its add path.
      const helperCycles = width === 8 ? 150 : 630;
      state.warnings.push(
        scalarWarning(
          "W10170",
          `Runtime multiply uses a software sequence of about ${helperCycles + callSiteCycles} cycles for ${width}-bit operands`,
          operation.span,
        ),
      );
    } else if (selectedHelper === "division") {
      // The restoring loop runs once per bit, including its compare and usual subtract path.
      const helperCycles =
        (width === 8 ? 310 : 910) + (isSignedType(operation.type) ? (width === 8 ? 70 : 100) : 0);
      state.warnings.push(
        scalarWarning(
          "W10171",
          `Runtime division or remainder uses a software sequence of about ${helperCycles + callSiteCycles} cycles for ${width}-bit operands`,
          operation.span,
        ),
      );
    } else if (selectedConstantMultiply !== null) {
      const hasShift = lowered.instructions.some(
        ({ opcode }) =>
          opcode === "asl" || opcode === "rol" || opcode === "lsr" || opcode === "ror",
      );
      const hasAdd = lowered.instructions.some(
        ({ opcode }) => opcode === "adc" || opcode === "sbc",
      );
      if (hasShift && hasAdd) {
        state.warnings.push(
          scalarWarning(
            "W10172",
            `Multiply by ${selectedConstantMultiply} uses a shift-and-add sequence of about ${callSiteCycles} cycles — consider a power-of-two stride when practical`,
            operation.span,
          ),
        );
      }
    }
    if (
      (operation.operator === "/" || operation.operator === "%") &&
      right.kind !== "constant" &&
      state.input.divisionZeroCheck !== true
    ) {
      const divisorName =
        operation.rightSpan === undefined
          ? "divisor"
          : state.input.sourceText?.(operation.rightSpan).trim() || "divisor";
      state.warnings.push(
        scalarWarning(
          "W10173",
          `Runtime divisor '${divisorName}' is not proven nonzero — zero has an unspecified valid-width result; guard it or use '--division-zero-check'`,
          operation.rightSpan ?? operation.span,
        ),
      );
    }
    return retained.instructions;
  }
  if (operation.kind === "memory-read") {
    if (
      state.wordAddLeftHighInY.has(operation.result) ||
      state.wordSubtractLeftHighInY.has(operation.result) ||
      state.wordSubtractRightLowStaged.has(operation.result)
    ) {
      const lowered = lowerBcdTwoReadWord(
        operation,
        state,
        state.wordAddLeftHighInY.has(operation.result)
          ? "add-first"
          : state.wordSubtractLeftHighInY.has(operation.result)
            ? "sub-first"
            : "sub-second",
      );
      state.values.set(operation.result, lowered.result);
      return lowered.instructions;
    }
    const shifted = state.shiftCountsInX.get(operation.result);
    const countInX = shifted !== undefined && !xMayBeHeld(state, shifted);
    const instructions = lowerMemoryRead(operation, {
      observerEvidence: state.input.observerEvidence === true,
      cpu: state.input.profile.cpu,
      owner: state.owner,
      values: state.values,
      byteRegister: state.subtractRightInX.has(operation.result) || countInX ? "x" : "a",
      pointerRequest: (source) =>
        requestStorage(
          state,
          "dynamic-memory-pointer",
          "pointer",
          2,
          "zero-page-required",
          source.span,
          "Page-safe indirect address pair",
        ),
      lowByteRequest: (source) => {
        const requestId = `${bindingIdentityKey(state.owner)}:temporary:word-read-low:${source.result}`;
        if (declaredStorage(state.input, (id) => id === requestId) !== undefined) return requestId;
        // The plan omits this home when the address is fixed at link time. A
        // fixed address that still reaches the pointer path gets a temporary
        // that lives only for this read's value.
        return requestStorage(
          state,
          `word-read-low:${source.result}`,
          "temporary",
          1,
          "ram",
          source.span,
          "Low byte retained while the high byte is read",
          null,
          source.result,
        ).id;
      },
    });
    if (countInX) {
      // The next operation is the shift that consumes X; nothing may stage it.
      state.values.set(
        operation.result,
        Object.freeze({
          kind: "register",
          registers: "x",
          bytes: 1,
          signed: operation.integer?.signed ?? false,
        }),
      );
      return instructions;
    }
    const retained = retainMachineValue(
      operation.result,
      Object.freeze({
        kind: "register",
        registers:
          operation.width === 1 ? (state.subtractRightInX.has(operation.result) ? "x" : "a") : "ax",
        bytes: operation.width,
        signed: operation.integer?.signed ?? false,
      }),
      instructions,
      operation.type,
      operation.span,
      state,
    );
    state.values.set(operation.result, retained.value);
    return retained.instructions;
  }
  if (operation.kind === "memory-write") {
    if (state.directBcdWrites.get(operation.value) === operation) return Object.freeze([]);
    const value = state.values.get(operation.value);
    if (value?.kind === "register" && !state.forwardedRegisterValues.has(operation.value)) {
      throw loweringFailure("Raw-memory register value was not proved current", operation.span);
    }
    if (value?.kind === "stack") {
      const loaded: MachineInstruction[] = [];
      appendLoadA(loaded, value, 0, state, operation.span);
      const values = new Map(state.values);
      values.set(
        operation.value,
        Object.freeze({
          kind: "register" as const,
          registers: "a" as const,
          bytes: 1,
          signed: false,
        }),
      );
      return Object.freeze([
        ...loaded,
        ...lowerMemoryWrite(operation, {
          observerEvidence: state.input.observerEvidence === true,
          cpu: state.input.profile.cpu,
          owner: state.owner,
          values,
          pointerRequest: (source) =>
            requestStorage(
              state,
              "dynamic-memory-pointer",
              "pointer",
              2,
              "zero-page-required",
              source.span,
              "Page-safe indirect address pair",
            ),
        }),
      ]);
    }
    return lowerMemoryWrite(operation, {
      observerEvidence: state.input.observerEvidence === true,
      cpu: state.input.profile.cpu,
      owner: state.owner,
      values: state.values,
      ...(previous !== undefined &&
      state.input.optimizationFacts !== undefined &&
      state.input.metadataOnly !== true
        ? {
            precedingColorStore: {
              instruction: previous,
              base: state.input.profile.machine.spriteColorBase,
            },
          }
        : {}),
      pointerRequest: (source) =>
        requestStorage(
          state,
          "dynamic-memory-pointer",
          "pointer",
          2,
          "zero-page-required",
          source.span,
          "Page-safe indirect address pair",
        ),
    });
  }
  if (operation.kind === "platform")
    return lowerPlatformOperation(operation, state, selectedInterruptRoute);
  if (operation.kind === "load-unit") return lowerLoadUnit(operation, state);
  if (operation.kind === "call")
    return lowerDirectCall(operation, state, originalCall, resultOccurrence);
  if (operation.kind === "embedded-address") {
    state.values.set(
      operation.result,
      Object.freeze({
        kind: "symbol-address",
        label: `asset.${operation.asset}`,
        bytes: 2,
      }),
    );
    return Object.freeze([]);
  }
  if (operation.kind === "function-address") {
    state.values.set(
      operation.result,
      Object.freeze({
        kind: "symbol-address",
        label: bindingLabel("fn", operation.function),
        bytes: 2,
      }),
    );
    return Object.freeze([]);
  }
  if (operation.kind === "place-address") {
    const folded = state.blockIndexAddresses?.get(operation.result);
    if (folded !== undefined) {
      state.values.set(
        operation.result,
        Object.freeze({
          kind: "label" as const,
          label: folded.label,
          ...(folded.offset === 0 ? {} : { offset: folded.offset }),
          bytes: 2,
          signed: false,
        }),
      );
      return Object.freeze([]);
    }
    if (operation.captureValue === true) {
      const captured = lowerCapturedAggregatePlace(operation, state);
      state.values.set(operation.result, captured.result);
      return captured.instructions;
    }
    // Field offsets and constant indices add a fixed displacement to a root
    // whose own address is fixed, so the element address is fixed too. Any
    // runtime index, or a displacement past the object, keeps the pointer path.
    const fixedPath =
      operation.place.path.length === 0 ||
      operation.place.rootType === undefined ||
      state.staticRawAddresses?.has(operation.result) !== true
        ? { staticOffset: 0, indices: [], fixedInBounds: operation.place.path.length === 0 }
        : aggregateAddressPlan(operation.place, state, operation.span);
    if (
      state.staticRawAddresses?.has(operation.result) &&
      fixedPath.indices.length === 0 &&
      fixedPath.fixedInBounds &&
      (operation.place.rootType?.kind === "array" ||
        operation.place.rootType?.kind === "struct" ||
        operation.place.rootType?.kind === "scalar") &&
      !isReturnedLocalPlace(operation.place, state)
    ) {
      const owner = state.input.program.semantic.functions.find(
        ({ id }) => bindingIdentityKey(id) === bindingIdentityKey(state.owner),
      );
      const parameter = owner?.parameters.some(
        ({ id }) => bindingIdentityKey(id) === bindingIdentityKey(operation.place.root),
      );
      // A borrowed aggregate parameter's own home holds a pointer; only a scalar
      // value parameter is safe to address as its copied storage.
      const aggregate =
        operation.place.rootType?.kind === "array" || operation.place.rootType?.kind === "struct";
      const placed = loweredPlace(operation.place, 2, false, state);
      // A private home is addressed by request and offset, so every byte the
      // raw access touches must lie inside it. A read or write that runs past
      // the object is still legal raw memory access and keeps the pointer path.
      const accessWidth = state.staticRawAddresses?.get(operation.result) ?? 2;
      const insideHome =
        operation.place.rootType !== undefined &&
        fixedPath.staticOffset + accessWidth <= typeBytes(operation.place.rootType);
      if (!(parameter === true && aggregate) && placed.kind === "storage" && insideHome) {
        state.values.set(
          operation.result,
          Object.freeze({
            kind: "static-address" as const,
            requestId: placed.requestId,
            offset: (placed.offset ?? 0) + fixedPath.staticOffset,
            bytes: 2 as const,
            signed: false as const,
          }),
        );
        return Object.freeze([]);
      }
      if (!(parameter === true && aggregate) && placed.kind === "label") {
        state.values.set(
          operation.result,
          Object.freeze({
            kind: "static-address" as const,
            label: placed.label,
            offset: (placed.offset ?? 0) + fixedPath.staticOffset,
            bytes: 2,
            signed: false,
            ...(placed.zeroPage === true ? { zeroPage: true } : {}),
          }),
        );
        return Object.freeze([]);
      }
    }
    if (operation.type.kind === "array" || operation.type.kind === "struct") {
      state.aggregatePlaces.set(operation.result, operation.place);
      if (operation.place.path.length === 0 && isReturnedLocalPlace(operation.place, state)) {
        state.values.set(operation.result, loweredPlace(operation.place, 2, false, state));
        state.directCallerResults.add(operation.result);
        return Object.freeze([]);
      }
      const fixed = fixedAggregateSource(operation.place, state, operation.span, operation.result);
      if (fixed !== null) {
        state.values.set(operation.result, fixed);
        return Object.freeze([]);
      }
    }
    if (operation.place.rootType === undefined) {
      state.values.set(
        operation.result,
        Object.freeze({
          kind: "label",
          label: bindingLabel("global", operation.place.root),
          bytes: 2,
          signed: false,
        }),
      );
      return Object.freeze([]);
    }
    const address = lowerAggregateAddress(operation.place, state, operation.span, operation.result);
    state.values.set(operation.result, address.pointer);
    return address.instructions;
  }
  throw loweringFailure("Semantic operation needs a storage form not admitted by this phase", null);
}

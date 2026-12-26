import type { SemanticOperation, SemanticPlace } from "../semantic/operations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { isPalKernalPrg } from "../target/profile.js";
import { lowerAggregateAddress } from "./lower-aggregate.js";
import { aggregateAddressPlan } from "./lower-aggregate-place.js";
import {
  machineCost,
  machineInstruction,
  machineState,
  type LoweredValue,
} from "./lower-control.js";
import type { MachineBlock, MachineInstruction } from "./machine-types.js";
import {
  appendLoadA,
  bindingLabel,
  isReturnedLocalPlace,
  loweredPlace,
  loweringFailure,
  typeBytes,
  type FunctionLoweringState,
} from "./lower-state.js";

/** Match an effect-free immediate load in an already selected construction. */
function loadsLiteral(instruction: MachineInstruction | undefined, opcode: string, value: number) {
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined
  );
}

/** Instruction count of the original complete construction, before its status save. */
export const WRAPPING_RESULT_PREFIX_INSTRUCTIONS = 27;

/** Match every original store, index step and pointer definition for this result label. */
export function matchesWrappingResultClearPrefix(
  prefix: readonly MachineInstruction[],
  label: string,
): boolean {
  const pointer = prefix[1]?.operand;
  if (
    prefix.length !== WRAPPING_RESULT_PREFIX_INSTRUCTIONS ||
    pointer?.kind !== "storage" ||
    prefix.some(
      (instruction) => instruction.memory.length !== 0 || instruction.observerOrigins !== undefined,
    ) ||
    !loadsLiteral(prefix[4], "lda", 0) ||
    !loadsLiteral(prefix[5], "ldy", 0)
  )
    return false;
  for (const [offset, byte] of ["low", "high"].entries()) {
    const load = prefix[2 * offset]!;
    const store = prefix[2 * offset + 1]!;
    if (
      load.opcode !== "lda" ||
      load.mode !== "immediate" ||
      load.operand?.kind !== "label" ||
      load.operand.label !== label ||
      load.operand.addressByte !== byte ||
      (load.operand.offset ?? 0) !== 0 ||
      load.operand.transform !== undefined ||
      load.operand.addressTransform !== undefined ||
      store.opcode !== "sta" ||
      store.mode !== "storage" ||
      store.operand?.kind !== "storage" ||
      store.operand.requestId !== pointer.requestId ||
      (store.operand.offset ?? 0) !== offset ||
      store.operand.addressByte !== undefined
    )
      return false;
  }
  for (let index = 6; index <= 20; index += 2) {
    const store = prefix[index]!;
    const increment = prefix[index + 1]!;
    if (
      store.opcode !== "sta" ||
      store.mode !== "indirect-indexed-y" ||
      store.operand?.kind !== "indirect-y" ||
      store.operand.requestId !== pointer.requestId ||
      (store.operand.offset ?? 0) !== 0 ||
      (index !== 20 &&
        (increment.opcode !== "iny" || increment.mode !== "implied" || increment.operand !== null))
    )
      return false;
  }
  for (let offset = 8; offset <= 10; offset += 1) {
    const index = 21 + (offset - 8) * 2;
    const store = prefix[index + 1]!;
    if (
      !loadsLiteral(prefix[index], "lda", offset === 10 ? 2 : 0) ||
      store.opcode !== "sta" ||
      store.mode !== "absolute" ||
      store.operand?.kind !== "label" ||
      store.operand.label !== label ||
      store.operand.offset !== offset ||
      store.operand.addressByte !== undefined ||
      store.operand.transform !== undefined ||
      store.operand.addressTransform !== undefined
    )
      return false;
  }
  return true;
}

/**
 * Replace a complete entry construction of ten zeros and one status byte.
 * The old selection already addresses a fixed caller-owned result. The
 * final observer must still prove the actual placed accesses and their bounds.
 */
export function lowerWrappingResultClear(
  prefix: readonly MachineInstruction[],
  entry: string,
  state: FunctionLoweringState,
): {
  readonly blocks: readonly MachineBlock[];
  readonly continuation: string;
  readonly pending: readonly MachineInstruction[];
} | null {
  const { input, sourceFacts } = state;
  const result = sourceFacts?.storage?.result?.origin.place;
  if (
    input.optimizationFacts?.mode !== "size" ||
    input.boundsCheck === true ||
    !isPalKernalPrg(input.profile) ||
    result?.rootType?.kind !== "struct" ||
    result.path.length !== 0 ||
    typeBytes(result.rootType) !== 11
  )
    return null;

  const label = bindingLabel("global", result.root);
  if (!matchesWrappingResultClearPrefix(prefix, label)) return null;

  const cpu = input.profile.cpu;
  const source = prefix[4]!.source;
  const loop = `${entry}.fill.result-clear`;
  const tail = `${loop}.done`;
  // Y visits F6–FF in increasing order. Wrap makes Z true without touching
  // carry; restoring Y and replaying the old final store reproduce A/N/Z at PHP.
  return {
    blocks: [
      {
        label: entry,
        instructions: [
          prefix[4]!,
          machineInstruction(
            cpu,
            "ldy",
            "immediate",
            { kind: "immediate", value: 0xf6 },
            [],
            source,
          ),
        ],
        terminator: { kind: "fallthrough", target: loop },
      },
      {
        label: loop,
        instructions: [
          machineInstruction(
            cpu,
            "sta",
            "absolute-y",
            { kind: "label", label, offset: -0xf6 },
            [],
            source,
          ),
          prefix[7]!,
        ],
        terminator: {
          kind: "branch",
          opcode: "bne",
          target: loop,
          fallthrough: tail,
          uses: machineState([], ["z"]),
          cost: machineCost(cpu, "bne", "relative"),
        },
      },
    ],
    continuation: tail,
    pending: [
      machineInstruction(cpu, "ldy", "immediate", { kind: "immediate", value: 7 }, [], source),
      prefix[25]!,
      prefix[26]!,
    ],
  };
}

/** One member of a packed aggregate in its final byte position. */
export interface MemberWrite {
  /** Previously evaluated source value. */
  readonly valueId: string;
  /** Member start relative to the destination object. */
  readonly start: number;
  /** Complete packed member extent. */
  readonly bytes: number;
}

/** An existing aggregate object's bytes, rather than its lowered address value. */
export interface MemberSource {
  /** Direct object home or retained pointer to the object. */
  readonly value: LoweredValue;
  /** Whether the value is an address pair instead of object bytes. */
  readonly indirect: boolean;
}

/** Expand declared members into final offsets after their expressions were evaluated. */
export function memberWrites(
  operation: Extract<SemanticOperation, { readonly kind: "aggregate" }>,
): readonly MemberWrite[] {
  if (operation.type.kind === "array") {
    if (operation.elements.length > operation.type.length) {
      throw loweringFailure(
        "Aggregate has more elements than its fixed array type",
        operation.span,
      );
    }
    const bytes = typeBytes(operation.type.element);
    const writes: MemberWrite[] = [];
    for (let index = 0; index < operation.type.length; index += 1) {
      const valueId = operation.elements[index]?.value ?? operation.fill;
      // Omitted elements keep their indeterminate stored bits. The frontend
      // warns for a partial mutable initializer; lowering must not invent a
      // zero fill the source never wrote.
      if (valueId === null || valueId === undefined) continue;
      writes.push(Object.freeze({ valueId, start: index * bytes, bytes }));
    }
    return Object.freeze(writes);
  }
  if (operation.type.kind !== "struct") {
    throw loweringFailure("Aggregate construction requires an aggregate type", operation.span);
  }
  const byField = new Map(
    operation.elements.flatMap(({ field, value }) =>
      field === null ? [] : [[field, value] as const],
    ),
  );
  return Object.freeze(
    operation.type.fields.map((field) => {
      const valueId = byField.get(field.name);
      if (valueId === undefined) {
        throw loweringFailure(
          `Struct construction is missing field '${field.name}'`,
          operation.span,
        );
      }
      return Object.freeze({ valueId, start: field.offset, bytes: typeBytes(field.type) });
    }),
  );
}

/** Resolve a complete source object without interpreting its address bytes as content. */
export function placeSource(
  place: SemanticPlace,
  bytes: number,
  valueId: string,
  state: FunctionLoweringState,
  operation: Extract<SemanticOperation, { readonly kind: "aggregate" | "place-address" }>,
): { readonly setup: readonly MachineInstruction[]; readonly source: MemberSource } {
  if (place.path.length === 0) {
    const value = loweredPlace(place, bytes, false, state);
    if (value.kind !== "storage" || !value.requestId.includes(":parameter:")) {
      return { setup: Object.freeze([]), source: { value, indirect: false } };
    }
  }
  const address = lowerAggregateAddress(
    place,
    state,
    operation.span,
    `construct-source:${valueId}`,
  );
  return { setup: address.instructions, source: { value: address.pointer, indirect: true } };
}

/** Read one byte from either an object home or a retained page pointer. */
export function readMemberByte(
  instructions: MachineInstruction[],
  source: MemberSource,
  offset: number,
  state: FunctionLoweringState,
  operation: Extract<SemanticOperation, { readonly kind: "aggregate" | "place-address" }>,
): void {
  if (!source.indirect) {
    appendLoadA(instructions, source.value, offset, state, operation.span);
    return;
  }
  if (source.value.kind !== "storage") {
    throw loweringFailure("Aggregate source has no pointer home", operation.span);
  }
  if (offset > 0 && (offset & 0xff) === 0) {
    instructions.push(
      machineInstruction(
        state.input.profile.cpu,
        "inc",
        "storage",
        Object.freeze({ kind: "storage", requestId: source.value.requestId, offset: 1 }),
        [],
        operation.span,
      ),
    );
  }
  instructions.push(
    machineInstruction(
      state.input.profile.cpu,
      "ldy",
      "immediate",
      Object.freeze({ kind: "immediate", value: offset & 0xff }),
      [],
      operation.span,
    ),
    machineInstruction(
      state.input.profile.cpu,
      "lda",
      "indirect-indexed-y",
      Object.freeze({ kind: "indirect-y", requestId: source.value.requestId, offset: 0 }),
      [],
      operation.span,
    ),
  );
}

/**
 * Exclude a child only when its entire completed object is already the final member.
 * Direct homes need equal request identities and full intervals. A certified
 * indirect root additionally proves exact parent/child packed offsets and extent;
 * pointer bytes themselves are never mistaken for the child object's contents.
 */
export function remainingMemberWrites(
  operation: Extract<SemanticOperation, { readonly kind: "aggregate" }>,
  destination: { readonly result: LoweredValue; readonly indirect: boolean },
  state: FunctionLoweringState,
): readonly MemberWrite[] {
  const writes = memberWrites(operation);
  if (
    operation.destination?.kind === "place" &&
    operation.destination.freshConstant === true &&
    destination.indirect &&
    isReturnedLocalPlace(operation.destination.place, state)
  ) {
    const parent = operation.destination.place;
    const target = aggregateAddressPlan(parent, state, operation.span);
    return Object.freeze(
      writes.filter(({ valueId, start, bytes }) => {
        const source = state.aggregatePlaces.get(valueId);
        if (
          source === undefined ||
          !state.values.has(valueId) ||
          bindingIdentityKey(source.root) !== bindingIdentityKey(parent.root)
        )
          return true;
        let type = source.rootType;
        for (const step of source.path) {
          type =
            step.kind === "field" && type?.kind === "struct"
              ? type.fields.find(({ name }) => name === step.name)?.type
              : step.kind === "index" && type?.kind === "array"
                ? type.element
                : undefined;
        }
        const child = aggregateAddressPlan(source, state, operation.span);
        const complete =
          type !== undefined &&
          typeBytes(type) === bytes &&
          target.fixedInBounds &&
          child.fixedInBounds &&
          child.staticOffset === target.staticOffset + start &&
          start >= 0 &&
          start + bytes <= typeBytes(operation.type);
        return !complete;
      }),
    );
  }
  if (
    operation.destination?.kind !== "place" ||
    operation.destination.freshConstant !== true ||
    destination.indirect ||
    destination.result.kind !== "storage"
  )
    return writes;
  const target = destination.result;
  return Object.freeze(
    writes.filter(({ valueId, start, bytes }) => {
      const source = state.values.get(valueId);
      const completed =
        state.aggregatePlaces.has(valueId) &&
        source?.kind === "storage" &&
        source.requestId === target.requestId &&
        source.bytes === bytes &&
        (source.offset ?? 0) === (target.offset ?? 0) + start &&
        start >= 0 &&
        start + bytes <= target.bytes;
      return !completed;
    }),
  );
}

/**
 * Keep A and Y local to one complete byte-array child of a selected returned object.
 * The existing object recipe proves its destination. Here we also check the emitted
 * suffix: one equal immediate value and one ascending index for each store through
 * the same pointer. Keep address setup and the store instructions themselves intact.
 * @returns Whether this appended the complete construction; no edits on refusal.
 */
export function tryAppendFixedResultByteArray(
  target: MachineInstruction[],
  selected: readonly MachineInstruction[],
  operation: Extract<SemanticOperation, { readonly kind: "aggregate" }>,
  requestId: string,
  state: FunctionLoweringState,
): boolean {
  const { destination, type, elements, fill } = operation;
  const storage = state.sourceFacts?.storage;
  if (
    state.input.optimizationFacts?.mode !== "size" ||
    state.input.sourceFacts?.nonLoopBundle !== "closed" ||
    storage?.result == null ||
    storage.resultLocal === null ||
    destination?.kind !== "place" ||
    destination.freshConstant !== true ||
    destination.place.path.length === 0 ||
    bindingIdentityKey(destination.place.root) !== bindingIdentityKey(storage.resultLocal) ||
    type.kind !== "array" ||
    type.element.kind !== "scalar" ||
    type.element.name !== "byte" ||
    type.length < 2 ||
    type.length > 256 ||
    elements.length !== type.length ||
    fill !== null
  )
    return false;

  const start = selected.length - type.length * 3;
  const first = selected[start]?.operand;
  if (first?.kind !== "immediate") return false;
  for (let offset = 0; offset < type.length; offset += 1) {
    const position = start + offset * 3;
    const load = selected[position];
    const index = selected[position + 1];
    const store = selected[position + 2];
    if (
      load?.opcode !== "lda" ||
      load.mode !== "immediate" ||
      load.memory.length !== 0 ||
      load.operand?.kind !== "immediate" ||
      load.operand.value !== first.value ||
      index?.opcode !== "ldy" ||
      index.mode !== "immediate" ||
      index.memory.length !== 0 ||
      index.operand?.kind !== "immediate" ||
      index.operand.value !== offset ||
      store?.opcode !== "sta" ||
      store.mode !== "indirect-indexed-y" ||
      store.operand?.kind !== "indirect-y" ||
      store.operand.requestId !== requestId ||
      store.operand.offset !== 0 ||
      store.memory.some(({ volatile }) => volatile)
    )
      return false;
  }
  target.push(...selected.slice(0, start));
  appendConstantConstruction(target, selected.slice(start), null, requestId, true);
  return true;
}

/**
 * Append one proved private construction without reloading known constant bytes.
 * Private direct stores leave A unchanged. The hidden return pointer and a
 * separately proved fixed-result array may also retain A across Y offsets and
 * matching pointer stores. Consecutive Y offsets use INY, preserving the Y/N/Z
 * result, carry and two-cycle cost of LDY immediate. Only the hidden return
 * construction may retain A across a private high-byte pointer step.
 * The retained A fact describes its value, not status flags. The caller clears
 * it at unrelated source operations and split control flow; no general register
 * optimization or control-flow inference is performed here.
 */
export function appendConstantConstruction(
  target: MachineInstruction[],
  selected: readonly MachineInstruction[],
  literalInA: number | null,
  requestId: string,
  fixedResultArray = false,
): number | null {
  const returnedTarget = requestId.endsWith(":pointer:aggregate-return-destination");
  const indexedStores = returnedTarget || fixedResultArray;
  let offsetInY: number | null = null;
  for (const instruction of selected) {
    const operand = instruction.operand;
    let appended = instruction;
    if (
      instruction.opcode === "lda" &&
      instruction.mode === "immediate" &&
      operand?.kind === "immediate" &&
      instruction.memory.length === 0
    ) {
      if (literalInA === operand.value) continue;
      literalInA = operand.value;
    } else if (
      indexedStores &&
      instruction.opcode === "ldy" &&
      instruction.mode === "immediate" &&
      operand?.kind === "immediate" &&
      Number.isInteger(operand.value) &&
      operand.value >= 0 &&
      operand.value <= 0xff &&
      instruction.memory.length === 0
    ) {
      if (offsetInY !== null && ((offsetInY + 1) & 0xff) === operand.value) {
        appended = Object.freeze({
          ...instruction,
          opcode: "iny",
          mode: "implied",
          operand: null,
          uses: machineState(["y"]),
          cost: Object.freeze({ bytes: 1, minCycles: 2, maxCycles: 2 }),
        });
      }
      offsetInY = operand.value;
    } else if (
      !(
        (returnedTarget &&
          (instruction.opcode === "inc" || instruction.opcode === "dec") &&
          instruction.mode === "storage" &&
          operand?.kind === "storage" &&
          operand.requestId === requestId &&
          operand.offset === 1 &&
          instruction.memory.every(({ volatile }) => !volatile)) ||
        (instruction.opcode === "sta" &&
          ((instruction.mode === "storage" && operand?.kind === "storage") ||
            (indexedStores &&
              instruction.mode === "indirect-indexed-y" &&
              operand?.kind === "indirect-y")) &&
          operand.requestId === requestId &&
          instruction.memory.every(({ volatile }) => !volatile))
      )
    ) {
      literalInA = null;
      offsetInY = null;
    }
    target.push(appended);
  }
  return literalInA;
}

import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticType, StructFieldType } from "../frontend/semantic-types.js";
import type {
  MemoryWriteOperation,
  SemanticBlock,
  SemanticOperation,
  SemanticPlace,
} from "../semantic/operations.js";
import {
  literalResolver,
  ordinalBoundResolver,
  placeMayEscapeRoot,
  placeUses,
  rawAccessFootprint,
  rawAddressBoundResolver,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import type { FunctionLoweringState } from "./lower-state.js";
import type { MachineInstruction, MachineProgram, MachineStoreLabel } from "./machine-types.js";
import type { StorageClosureCertificate, StorageHome } from "../storage/storage-types.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";

/** Original typed destinations visited by lowering, including accesses without a numeric bound. */
const destinations = new WeakMap<WholeProgram, WeakMap<SemanticPlace, Set<number>>>();

/**
 * Authenticate the exact source destination before a final stored-value proof is attempted.
 * A copied source graph or place record cannot acquire another lowering's authority.
 */
export function validTypedStoreDestination(
  program: WholeProgram,
  place: SemanticPlace,
  byte: number,
): boolean {
  return destinations.get(program)?.get(place)?.has(byte) === true;
}

/** Only this producer can create an envelope for one original destination and logical byte. */
const ranges = new WeakMap<
  NonNullable<MachineStoreLabel["range"]>,
  {
    readonly place: SemanticPlace | MemoryWriteOperation;
    readonly byte: number;
    readonly zeroFloor: number;
  }
>();

/**
 * Retain a raw write's existing use-site address bounds without changing its code.
 * The complete body is captured by the same region producer as cached typed stores,
 * so a final consumer must authenticate both the guard and the actual writer.
 * Wrapped intervals keep their mathematical end until the consumer splits them.
 * @param instruction Actual volatile byte writer emitted for this operation.
 * @param operation Original raw write, including its complete width.
 * @param state The same use-site bounds and source identities used by typed stores.
 * @returns The same instruction, optionally carrying an authentic bounded destination.
 */
export function labelRawStoreRange(
  instruction: MachineInstruction,
  operation: MemoryWriteOperation,
  state: FunctionLoweringState,
): MachineInstruction {
  if (!["indirect-indexed-y", "absolute-x", "absolute-y"].includes(instruction.mode))
    return instruction;
  const byte = instruction.memory.find(
    (effect) => effect.kind === "write" && effect.volatile,
  )?.order;
  if (byte === undefined || instruction.opcode !== "sta" || instruction.source !== operation.span)
    return instruction;
  const owner =
    state.input.program.semantic.functions.find((fn) => fn.id === state.owner) ??
    state.input.program.semantic.globals.find((global) => global.id === state.owner);
  if (!owner) return instruction;
  const definitions = valueDefinitions(owner.blocks);
  const literal = literalResolver(definitions);
  const ordinary = rawAddressBoundResolver(definitions, literal);
  const footprint = rawAccessFootprint(
    operation,
    definitions,
    literal,
    (value) => state.storeRangeBounds?.get(value) ?? ordinary(value),
  );
  if (!footprint?.length) return instruction;
  const first = footprint[0]!;
  const last = footprint.at(-1)!;
  const range = Object.freeze({
    start: first.start,
    end: last.end + (footprint.length > 1 ? 65536 : 0),
    program: state.input.program,
    premises: Object.freeze([]),
  });
  ranges.set(range, { place: operation, byte, zeroFloor: first.start });
  return Object.freeze({
    ...instruction,
    storeLabel: Object.freeze({
      kind: "store" as const,
      span: operation.span,
      place: null,
      byte,
      access: Object.freeze({
        kind: "raw" as const,
        operation,
        recipe:
          instruction.mode === "indirect-indexed-y"
            ? ("raw-indirect" as const)
            : ("raw-indexed" as const),
        position: 0,
        length: 1,
        byte,
      }),
      range,
    }),
  });
}

/** Authenticate the original raw operation and byte; copied range packets have no authority. */
export function validRawStoreRange(
  range: NonNullable<MachineStoreLabel["range"]>,
  operation: MemoryWriteOperation,
  byte: number,
): boolean {
  const origin = ranges.get(range);
  return origin?.place === operation && origin.byte === byte;
}

/**
 * Recover the original maximum-only start without trusting any dynamic minimum.
 * Fixed fields and literal indices stay anchored to the same root object.
 * @param range An authentic range from this producer.
 * @returns Its conservative start, or nothing for a copied proof packet.
 */
export function typedStoreZeroFloor(
  range: NonNullable<MachineStoreLabel["range"]>,
): number | undefined {
  const origin = ranges.get(range);
  return origin !== undefined && "root" in origin.place ? origin.zeroFloor : undefined;
}

/** One recipe's producer lineage and the exact storage binding that later closed it. */
interface IndexFormation {
  /** Binder-owned map; a public lookalike map cannot close another recipe. */
  readonly homes?: ReadonlyMap<string, StorageHome>;
  /** Exact final certificate, never a structurally equal copy. */
  certificate?: StorageClosureCertificate;
  /** Exact final ordered home collection, not a copied public array. */
  homeList?: readonly StorageHome[];
  /** Original home identities and immutable value snapshots detect replacement and mutation. */
  snapshot?: readonly {
    readonly home: StorageHome;
    readonly value: StorageHome;
  }[];
}

/** A missing range alone is not evidence; this packet authenticates only the unchecked source occurrence. */
const unboundedIndices = new WeakMap<
  NonNullable<MachineStoreLabel["unboundedIndex"]>,
  {
    readonly place: SemanticPlace;
    readonly byte: number;
    readonly formations: WeakMap<readonly MachineInstruction[], IndexFormation>;
    initialized: boolean;
  }
>();

/**
 * Authenticate an unchecked-index packet for its exact destination and logical byte.
 * Copies, a missing packet and reassignment to another place cannot grant an assumption.
 */
export function validUnboundedStoreIndex(
  proof: NonNullable<MachineStoreLabel["unboundedIndex"]>,
  place: SemanticPlace,
  byte: number,
): boolean {
  const origin = unboundedIndices.get(proof);
  return origin?.place === place && origin.byte === byte;
}

/**
 * Retain recipe authority only from its genuine producer or an authenticated
 * predecessor. Composition and proved cleanup may extend the recipe; replacing
 * its public array, even with equal instructions, cannot acquire authority.
 * @returns Whether this recipe belongs to the original unchecked source occurrence.
 * @example recordUnboundedStoreFormation(packet, previousRecipe, composedRecipe)
 */
export function recordUnboundedStoreFormation(
  proof: NonNullable<MachineStoreLabel["unboundedIndex"]>,
  original: readonly MachineInstruction[] | undefined,
  formation: readonly MachineInstruction[],
): boolean {
  const origin = unboundedIndices.get(proof);
  if (!origin) return false;
  const previous = original === undefined ? undefined : origin.formations.get(original);
  if (origin.initialized && previous === undefined) return false;
  origin.initialized = true;
  origin.formations.set(formation, previous ?? {});
  return true;
}

/**
 * Transfer a genuine recipe through the actual binder and its exact home map.
 * Every bound step must equal what that binder produces from the original step.
 */
export function bindUnboundedStoreFormation(
  proof: NonNullable<MachineStoreLabel["unboundedIndex"]>,
  original: readonly MachineInstruction[],
  formation: readonly MachineInstruction[],
  bind: (instruction: MachineInstruction) => MachineInstruction | null,
  homes: ReadonlyMap<string, StorageHome>,
): void {
  const origin = unboundedIndices.get(proof);
  if (!origin?.formations.has(original) || original.length !== formation.length) return;
  for (const [index, step] of original.entries()) {
    const expected = bind(step);
    const actual = formation[index]!;
    if (
      !expected ||
      expected.source !== actual.source ||
      expected.opcode !== actual.opcode ||
      expected.mode !== actual.mode ||
      JSON.stringify(expected.operand) !== JSON.stringify(actual.operand)
    )
      return;
  }
  origin.formations.set(formation, { homes });
}

/**
 * Close authenticated bound recipes over the certificate whose homes the real
 * binder used. Later layout may copy instructions, but not invent a certificate.
 * @example closeUnboundedStoreCertificates(boundProgram, certificate, selectedHomes)
 */
export function closeUnboundedStoreCertificates(
  program: MachineProgram,
  certificate: StorageClosureCertificate,
  homes: ReadonlyMap<string, StorageHome>,
): void {
  let snapshot: IndexFormation["snapshot"];
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks)
      for (const instruction of block.instructions) {
        const label = instruction.storeLabel;
        const proof = label?.unboundedIndex;
        const formation = label?.formation;
        if (!proof || !formation) continue;
        const record = unboundedIndices.get(proof)?.formations.get(formation);
        if (record?.homes !== homes) continue;
        snapshot ??= Object.freeze(
          certificate.homes.map((home) =>
            Object.freeze({ home, value: Object.freeze({ ...home }) }),
          ),
        );
        record.certificate = certificate;
        record.homeList = certificate.homes;
        record.snapshot = snapshot;
      }
}

/** Authenticate the final recipe, certificate identity and unchanged final physical homes. */
export function validUnboundedStoreFormation(
  proof: NonNullable<MachineStoreLabel["unboundedIndex"]>,
  formation: readonly MachineInstruction[] | undefined,
  certificate: StorageClosureCertificate,
): boolean {
  const origin = unboundedIndices.get(proof);
  const record = formation === undefined ? undefined : origin?.formations.get(formation);
  return (
    record?.certificate === certificate &&
    record.homeList === certificate.homes &&
    record.snapshot !== undefined &&
    record.snapshot.length === certificate.homes.length &&
    record.snapshot.every(
      ({ home, value }, index) =>
        certificate.homes[index] === home &&
        home.requestId === value.requestId &&
        home.address === value.address &&
        home.bytes === value.bytes &&
        home.region === value.region,
    )
  );
}

/** Whether each operation stayed inside its array in every lowering, by exact source program. */
const insideStores = new WeakMap<WholeProgram, WeakMap<SemanticOperation, boolean>>();

/**
 * Keep which operations of one body stay inside their arrays. The bounds come
 * from masks, comparisons and counted loops, and hold while no other store
 * leaves its own array. They may therefore leave out a cycle assumption, but
 * never authorize an address range or a different instruction. One program can
 * be lowered more than once: one lowering without a proof is enough to lose it.
 * @param program Exact source program being lowered.
 * @param blocks Blocks of the body, as the bounds were worked out for them.
 * @param bounds Largest index values per operation, or null when every index is checked.
 */
export function recordInsideStores(
  program: WholeProgram,
  blocks: readonly SemanticBlock[],
  bounds: ReadonlyMap<SemanticOperation, ReadonlyMap<string, bigint>> | null,
): void {
  const inside = insideStores.get(program) ?? new WeakMap<SemanticOperation, boolean>();
  insideStores.set(program, inside);
  const literal = literalResolver(valueDefinitions(blocks));
  for (const operation of blocks.flatMap(({ operations }) => operations)) {
    const maximum = (value: string) => literal(value) ?? bounds?.get(operation)?.get(value);
    const safe =
      bounds === null || !placeUses(operation).some((use) => placeMayEscapeRoot(use, maximum));
    inside.set(operation, safe && inside.get(operation) !== false);
  }
}

/**
 * Whether every lowering found that all indexes of a store stay inside their
 * arrays. A store that was never lowered counts as open.
 * @example storeStaysInside(program, store) // `grid[k] = 1` after `k = b & 7`
 */
export function storeStaysInside(program: WholeProgram, store: SemanticOperation): boolean {
  return insideStores.get(program)?.get(store) === true;
}

/**
 * Record an unchecked source occurrence eligible for a later positive input proof.
 * A known bound outside the array is not an unbounded index. Neither a byte index,
 * zero extension, missing lowering value nor a checked access qualifies.
 *
 * This is metadata only: it does not change the address, emit a check, or permit
 * removing or moving the store. Consumers must authenticate the final address recipe
 * and positively establish every runtime input byte's ordinary-RAM provenance.
 * @param place Actual typed destination, not a hidden result pointer.
 * @param byte Logical byte of the value written.
 * @param state The lowering's current per-use bounds and values.
 * @returns An authentic occurrence packet, or nothing for a bounded, checked or missing word value.
 */
export function unboundedStoreIndex(
  place: SemanticPlace,
  byte: number,
  state: FunctionLoweringState,
): MachineStoreLabel["unboundedIndex"] {
  if (state.input.boundsCheck === true || state.storeRangePremises === undefined) return undefined;
  const rootType = place.rootType;
  if (rootType === undefined) return undefined;
  let type: SemanticType = rootType;
  let unbounded = false;
  for (const part of place.path) {
    if (part.kind === "field") {
      if (type.kind !== "struct") return undefined;
      const field: StructFieldType | undefined = type.fields.find(
        (field) => field.name === part.name,
      );
      if (field === undefined) return undefined;
      type = field.type;
      continue;
    }
    if (type.kind !== "array") return undefined;
    const value = state.values.get(part.split?.variable ?? part.value);
    if (value === undefined) return undefined;
    const maximum =
      value.kind === "constant"
        ? BigInt(value.value) + BigInt(part.split?.offset ?? 0)
        : (state.storeIndexBounds?.get(part.value) ?? state.storeRangeBounds?.get(part.value));
    if (maximum !== undefined) {
      if (maximum < 0n || maximum >= BigInt(type.length)) return undefined;
    } else {
      if (!("bytes" in value) || value.bytes !== 2 || value.kind === "zero-extended")
        return undefined;
      unbounded = true;
    }
    type = type.element;
  }
  if (!unbounded) return undefined;
  const proof = Object.freeze({ program: state.input.program });
  unboundedIndices.set(proof, {
    place,
    byte,
    formations: new WeakMap(),
    initialized: false,
  });
  return proof;
}

/**
 * Reject missing, copied or reassigned proof packets at final consumption.
 * The logical byte is checked independently of its later physical placement.
 */
export function validTypedStoreRange(
  range: NonNullable<MachineStoreLabel["range"]>,
  place: SemanticPlace,
  byte: number,
): boolean {
  const origin = ranges.get(range);
  return origin?.place === place && origin.byte === byte;
}

/**
 * Scale existing per-use ordinal bounds into one root-relative byte envelope.
 * The array's declared length is a check, never the source of an index bound.
 * Guard premises stay attached until final placed-code noninterference closes.
 * @param bytes Constant width emitted by a scalar store or an authenticated counted-copy region.
 */
export function typedStoreRange(
  place: SemanticPlace,
  byte: number,
  state: FunctionLoweringState,
  bytes = 1,
): MachineStoreLabel["range"] {
  let places = destinations.get(state.input.program);
  if (!places) {
    places = new WeakMap();
    destinations.set(state.input.program, places);
  }
  const emitted = places.get(place) ?? new Set<number>();
  emitted.add(byte);
  places.set(place, emitted);
  const literal = (value: string) => {
    const lowered = state.values.get(value);
    return lowered?.kind === "constant" ? BigInt(lowered.value) : undefined;
  };
  const premises = state.storeRangePremises ?? [];
  let minimumOf: ((value: string) => bigint | undefined) | undefined;
  if (
    place.path.some(
      (part) =>
        part.kind === "index" &&
        literal(part.value) === undefined &&
        state.storeRangeBounds?.has(part.value),
    )
  ) {
    const owner =
      state.input.program.semantic.functions.find((fn) => fn.id === state.owner) ??
      state.input.program.semantic.globals.find((global) => global.id === state.owner);
    if (owner) {
      const definitions = valueDefinitions(owner.blocks);
      const sourceLiteral = literalResolver(definitions);
      const ordinary = ordinalBoundResolver(definitions, sourceLiteral);
      const bounds = new Map(state.storeRangeBounds);
      for (const loop of premises)
        for (const [value, maximum] of loop.valueBounds) {
          const previous = bounds.get(value);
          if (previous === undefined || maximum < previous) bounds.set(value, maximum);
        }
      minimumOf = storedOrdinalMinimumResolver(
        definitions,
        sourceLiteral,
        (value) => bounds.get(value) ?? ordinary(value),
        premises,
      );
    }
  }
  return storedTypedStoreRange(
    place,
    byte,
    state.input.program,
    (value) => state.storeRangeBounds?.get(value),
    literal,
    premises,
    bytes,
    minimumOf,
  );
}

/**
 * Keep the counter minimum expressible by independent low/high byte intervals.
 * A domain crossing a byte boundary loses its low-byte minimum, not its proved
 * high-byte floor. The source and emitted-byte queries use the same floor.
 * @param loop Existing body-domain proof, including its non-wrapping counter.
 * @returns A conservative nonnegative floor representable without byte correlation.
 * @example storedCounterMinimum(loop) // 256 for a domain spanning 258 through 767
 */
export function storedCounterMinimum(loop: FixedLoopFacts): number {
  if (loop.bodyDomain === null) return 0;
  const { minimum, maximum } = loop.bodyDomain;
  if (
    !Number.isSafeInteger(minimum) ||
    !Number.isSafeInteger(maximum) ||
    minimum < 0 ||
    maximum < minimum ||
    maximum > 65535
  )
    return 0;
  return Math.floor(minimum / 256) === Math.floor(maximum / 256)
    ? minimum
    : Math.floor(minimum / 256) * 256;
}

/**
 * Derive a minimum using the same unsigned maxima and loop premises as the
 * existing ordinal proof. Constants and non-wrapping additions/scales retain
 * their floor; masks and opaque bounded inputs start at zero. A conversion or
 * arithmetic step that may wrap supplies no tighter minimum.
 *
 * The iterative dependency walk is finite even for cycles and long source
 * expressions. Its memo belongs only to this one use-site maximum query.
 * @param definitions Original body-local value definitions.
 * @param literal Existing exact literal/conversion proof.
 * @param maximumOf The same proved nonnegative maxima used by the envelope.
 * @param premises Existing loop guards retained on that envelope.
 * @param charge Existing finite proof budget; failure leaves the minimum unknown.
 * @returns A per-use query whose unknown answers must be treated as zero.
 * @example storedOrdinalMinimumResolver(definitions, literal, maximum, loops)(index)
 */
export function storedOrdinalMinimumResolver(
  definitions: ReadonlyMap<string, SemanticOperation>,
  literal: (value: string) => bigint | undefined,
  maximumOf: (value: string) => bigint | undefined,
  premises: readonly FixedLoopFacts[],
  charge: (amount: number) => boolean = () => true,
): (value: string) => bigint | undefined {
  const counters = new Map<string, bigint>();
  for (const loop of premises) {
    if (loop.bodyDomain === null) continue;
    for (const value of loop.valueBounds.keys()) {
      const load = definitions.get(value);
      if (
        load?.kind === "load" &&
        load.place.path.length === 0 &&
        bindingIdentityKey(load.place.root) === bindingIdentityKey(loop.counter)
      ) {
        const minimum = BigInt(storedCounterMinimum(loop));
        const previous = counters.get(value);
        counters.set(value, previous === undefined || minimum < previous ? minimum : previous);
      }
    }
  }
  const memo = new Map<string, bigint | undefined>();
  return (value) => {
    const active = new Set<string>();
    const pending = [{ value, expanded: false }];
    while (pending.length) {
      const point = pending.pop()!;
      if (memo.has(point.value)) continue;
      if (!charge(1)) return undefined;
      const exact = literal(point.value);
      const maximum = exact ?? maximumOf(point.value);
      if (maximum === undefined || maximum < 0n) {
        memo.set(point.value, undefined);
        continue;
      }
      if (exact !== undefined) {
        memo.set(point.value, exact);
        continue;
      }
      const operation = definitions.get(point.value);
      const operands =
        operation?.kind === "convert"
          ? [operation.operand]
          : operation?.kind === "binary" && ["+", "*", ">>"].includes(operation.operator)
            ? [operation.left, operation.right]
            : [];
      if (!point.expanded && operands.length) {
        if (active.has(point.value)) {
          memo.set(point.value, undefined);
          continue;
        }
        active.add(point.value);
        pending.push({ ...point, expanded: true });
        for (const operand of operands) pending.push({ value: operand, expanded: false });
        continue;
      }
      let minimum: bigint | undefined = counters.get(point.value) ?? 0n;
      if (operation?.kind === "convert" || operation?.kind === "binary") {
        minimum = undefined;
        const integer = operation.integer;
        if (integer?.signed === false && (integer.width === 8 || integer.width === 16)) {
          const limit = (1n << BigInt(integer.width)) - 1n;
          if (operation.kind === "convert") {
            const upper = literal(operation.operand) ?? maximumOf(operation.operand);
            if (upper !== undefined && upper >= 0n && upper <= limit)
              minimum = memo.get(operation.operand);
          } else if (operation.operator === "&") minimum = 0n;
          else if (operation.operator === "+" || operation.operator === "*") {
            const left = literal(operation.left) ?? maximumOf(operation.left);
            const right = literal(operation.right) ?? maximumOf(operation.right);
            const lowLeft = memo.get(operation.left);
            const lowRight = memo.get(operation.right);
            if (
              left !== undefined &&
              right !== undefined &&
              left >= 0n &&
              right >= 0n &&
              lowLeft !== undefined &&
              lowRight !== undefined
            ) {
              const upper = operation.operator === "+" ? left + right : left * right;
              if (upper <= limit)
                minimum = operation.operator === "+" ? lowLeft + lowRight : lowLeft * lowRight;
            }
          } else if (operation.operator === ">>") {
            const shift = literal(operation.right);
            const low = memo.get(operation.left);
            if (shift !== undefined && shift >= 0n && low !== undefined)
              minimum = shift >= BigInt(integer.width) ? 0n : low >> shift;
          }
        }
      }
      memo.set(point.value, minimum !== undefined && minimum <= maximum ? minimum : undefined);
      active.delete(point.value);
    }
    return memo.get(value);
  };
}

/**
 * Scale recovered stored-value bounds through the existing typed destination proof.
 * Only a place visited by the real lowering may acquire this late, costing-only range.
 * Loop premises remain conditional until the placed writer closure authenticates them.
 * @param minimumOf Optional minimum from the same proved facts; unknown keeps the zero floor.
 */
export function storedTypedStoreRange(
  place: SemanticPlace,
  byte: number,
  program: WholeProgram,
  maximumOf: (value: string) => bigint | undefined,
  literal: (value: string) => bigint | undefined,
  premises: readonly FixedLoopFacts[],
  bytes = 1,
  minimumOf?: (value: string) => bigint | undefined,
): MachineStoreLabel["range"] {
  if (!validTypedStoreDestination(program, place, byte)) return undefined;
  const rootType = place.rootType;
  if (rootType === undefined) return undefined;
  let type: SemanticType = rootType;
  let start = byte;
  let zeroFloor = byte;
  if (!Number.isSafeInteger(bytes) || bytes < 1) return undefined;
  let end = byte + bytes - 1;
  let conditional = false;
  for (const part of place.path) {
    if (part.kind === "field") {
      if (type.kind !== "struct") return undefined;
      const field: StructFieldType | undefined = type.fields.find(
        (field) => field.name === part.name,
      );
      if (!field) return undefined;
      start += field.offset;
      zeroFloor += field.offset;
      end += field.offset;
      type = field.type;
    } else {
      if (type.kind !== "array") return undefined;
      const exact = literal(part.value);
      const maximum = exact ?? maximumOf(part.value);
      if (maximum === undefined || maximum < 0n || maximum >= BigInt(type.length)) return undefined;
      const minimum = exact ?? minimumOf?.(part.value) ?? 0n;
      if (minimum < 0n || minimum > maximum) return undefined;
      conditional ||= exact === undefined;
      const stride = semanticTypeSize(type.element);
      start += Number(minimum) * stride;
      zeroFloor += Number(exact ?? 0n) * stride;
      end += Number(maximum) * stride;
      type = type.element;
    }
  }
  if (!Number.isSafeInteger(end) || end >= semanticTypeSize(rootType)) return undefined;
  const range = Object.freeze({
    start,
    end,
    program,
    premises: Object.freeze(conditional ? [...premises] : []),
  });
  ranges.set(range, { place, byte, zeroFloor });
  return range;
}

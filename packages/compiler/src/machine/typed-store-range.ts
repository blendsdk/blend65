import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import type { SemanticType, StructFieldType } from "../frontend/semantic-types.js";
import type { SemanticPlace } from "../semantic/operations.js";
import type { FunctionLoweringState } from "./lower-state.js";
import type { MachineInstruction, MachineProgram, MachineStoreLabel } from "./machine-types.js";
import type { StorageClosureCertificate, StorageHome } from "../storage/storage-types.js";

/** Only this producer can create a proved envelope for a particular logical byte. */
const ranges = new WeakMap<
  NonNullable<MachineStoreLabel["range"]>,
  { readonly place: SemanticPlace; readonly byte: number }
>();

/** One recipe's producer lineage and the exact storage binding that later closed it. */
interface IndexFormation {
  /** Binder-owned map; a public lookalike map cannot close another recipe. */
  readonly homes?: ReadonlyMap<string, StorageHome>;
  /** Exact final certificate, never a structurally equal copy. */
  certificate?: StorageClosureCertificate;
  /** Exact final ordered home collection, not a copied public array. */
  homeList?: readonly StorageHome[];
  /** Original home identities and immutable value snapshots detect replacement and mutation. */
  snapshot?: readonly { readonly home: StorageHome; readonly value: StorageHome }[];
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
    const value = state.values.get(part.value);
    if (value === undefined) return undefined;
    const maximum =
      value.kind === "constant"
        ? BigInt(value.value)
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
  unboundedIndices.set(proof, { place, byte, formations: new WeakMap(), initialized: false });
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
  const rootType = place.rootType;
  if (rootType === undefined) return undefined;
  let type: SemanticType = rootType;
  let start = byte;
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
      end += field.offset;
      type = field.type;
    } else {
      if (type.kind !== "array") return undefined;
      const lowered = state.values.get(part.value);
      const exact = lowered?.kind === "constant" ? BigInt(lowered.value) : undefined;
      const maximum = exact ?? state.storeRangeBounds?.get(part.value);
      if (maximum === undefined || maximum < 0n || maximum >= BigInt(type.length)) return undefined;
      conditional ||= exact === undefined;
      const stride = semanticTypeSize(type.element);
      start += Number(exact ?? 0n) * stride;
      end += Number(maximum) * stride;
      type = type.element;
    }
  }
  if (!Number.isSafeInteger(end) || end >= semanticTypeSize(rootType)) return undefined;
  const range = Object.freeze({
    start,
    end,
    program: state.input.program,
    premises: Object.freeze(conditional ? [...(state.storeRangePremises ?? [])] : []),
  });
  ranges.set(range, { place, byte });
  return range;
}

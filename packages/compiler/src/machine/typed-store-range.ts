import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import type { SemanticType, StructFieldType } from "../frontend/semantic-types.js";
import type { SemanticPlace } from "../semantic/operations.js";
import type { FunctionLoweringState } from "./lower-state.js";
import type { MachineStoreLabel } from "./machine-types.js";

/** Only this producer can create a proved envelope for a particular logical byte. */
const ranges = new WeakMap<
  NonNullable<MachineStoreLabel["range"]>,
  { readonly place: SemanticPlace; readonly byte: number }
>();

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

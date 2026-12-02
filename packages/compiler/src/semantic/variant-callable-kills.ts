import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import type {
  AggregateOperation,
  IndirectCallOperation,
  MemoryWriteOperation,
  SemanticBlock,
  SemanticOperation,
  SemanticPlace,
  ValueId,
} from "./operations.js";
import {
  constantValue,
  indexLowerBound,
  indexUpperBound,
  normalizeKills,
  placeByteRange,
  possiblePlaceRanges,
  rangeIsKilled,
  subtractStore,
  unionKills,
} from "./raw-write-kills.js";
import type { Definitions, EvaluatedIndex, KilledFacts, KilledRange } from "./raw-write-kills.js";

/** Evaluated values have their own namespace and cannot alias a named storage root. */
function valueRange(value: ValueId, bytes: number): KilledRange {
  return { root: `\0value:${value}`, start: 0, end: bytes };
}

/** Translate only the intersecting part of the source slice into its destination. */
function copyKills(kills: KilledFacts, source: KilledRange, destination: KilledRange): KilledFacts {
  const delta = destination.start - source.start;
  return kills.flatMap((range) => {
    if (range.root !== source.root) return [];
    const start = Math.max(range.start, source.start);
    const end = Math.min(range.end, source.end, source.start + destination.end - destination.start);
    return start < end ? [{ root: destination.root, start: start + delta, end: end + delta }] : [];
  });
}

/** Invalid bytes still attributable to one constant raw write. */
export type VariantKills = readonly (readonly [origin: number, kills: KilledFacts])[];

/** Source events for one body/frame, called from the ordered execution walk. */
export interface VariantKillTransfer {
  /** Apply one operation to the current path's byte facts. */
  readonly operation: (
    operation: SemanticOperation,
    kills: VariantKills,
    evaluated: EvaluatedIndex,
  ) => VariantKills;
  /** Bind merge values from this actual incoming edge. */
  readonly edge: (
    predecessor: string,
    successor: SemanticBlock,
    kills: VariantKills,
    evaluated: EvaluatedIndex,
  ) => VariantKills;
}

/** A selected bounds check ends this path before an out-of-range access can execute. */
export function checkedCallableAccessStops(
  operation: SemanticOperation,
  evaluated: EvaluatedIndex,
): boolean {
  const place =
    operation.kind === "load" || operation.kind === "store" || operation.kind === "place-address"
      ? operation.place
      : operation.kind === "aggregate" && operation.destination?.kind === "place"
        ? operation.destination.place
        : undefined;
  if (place === undefined) return false;
  let type = place.rootType;
  for (const step of place.path) {
    if (step.kind === "field") {
      if (type?.kind !== "struct") return false;
      type = type.fields.find(({ name }) => name === step.name)?.type;
    } else {
      if (type?.kind !== "array") return false;
      const index = evaluated(step.value);
      if (type.length > 0 && index !== undefined && (index < 0 || index >= type.length))
        return true;
      type = type.element;
    }
  }
  return false;
}

/**
 * Replay exact literal kills through one body's selected control flow. A load
 * captures the byte facts at that instruction; later raw writes do not corrupt
 * the captured value. A typed store clears old facts before copying the actual
 * input's byte facts. No state is transferred to another source body or ABI.
 * @param definitions Value definitions of the analyzed source body.
 * @param writes Exact per-origin kills invalidated by each proved write in this frame.
 * @param boundsChecked Whether a failed typed index stops before the next operation.
 * @param onFailure Record the origins of the invalid bytes read by a selected call.
 * @returns Transfers that preserve guard/byte correlations in the caller's worklist.
 */
export function variantKillTransfer(
  definitions: Definitions,
  writes: ReadonlyMap<MemoryWriteOperation, VariantKills>,
  boundsChecked: boolean,
  onFailure: (call: IndirectCallOperation, origins: readonly number[]) => void,
): VariantKillTransfer {
  /** Track typed elements within their declared object, even with bounds checks disabled. */
  const readPlace = (
    kills: KilledFacts,
    place: SemanticPlace,
    to: KilledRange,
    evaluated: EvaluatedIndex,
  ): KilledFacts =>
    (possiblePlaceRanges(place, definitions, boundsChecked, evaluated) ?? []).flatMap((source) =>
      copyKills(kills, source, to),
    );
  /** An uncaptured aggregate names its bytes at use. An evaluated value keeps the earlier load. */
  const readValue = (
    kills: KilledFacts,
    value: ValueId,
    to: KilledRange,
    evaluated: EvaluatedIndex,
  ): KilledFacts => {
    const producer = definitions.get(value);
    if (
      producer?.kind === "place-address" &&
      !producer.captureValue &&
      (producer.type.kind === "array" || producer.type.kind === "struct")
    )
      return readPlace(kills, producer.place, to, evaluated);
    return copyKills(kills, valueRange(value, to.end - to.start), to);
  };
  /** A definite store removes old facts; an indexed store can only add possible copy facts. */
  const writeValue = (
    kills: KilledFacts,
    value: ValueId,
    place: SemanticPlace,
    evaluated: EvaluatedIndex,
  ): KilledFacts => {
    const exact = placeByteRange(place, definitions, evaluated);
    const possible =
      exact === null
        ? (possiblePlaceRanges(place, definitions, boundsChecked, evaluated) ?? [])
        : [];
    // A checked access with one possible element either restores that element
    // or traps; only the restoring execution reaches the following call.
    const fixedIndex = place.path.every(
      (step) =>
        step.kind === "field" ||
        evaluated(step.value) !== undefined ||
        constantValue(definitions.get(step.value), definitions) !== null ||
        (indexUpperBound(step.value, definitions) === 0 &&
          indexLowerBound(step.value, definitions) === 0),
    );
    const definite =
      exact ?? ((boundsChecked || fixedIndex) && possible.length === 1 ? possible[0]! : null);
    if (definite !== null)
      return normalizeKills([
        ...subtractStore(kills, definite),
        ...readValue(kills, value, definite, evaluated),
      ]);
    // An indexed store can copy corrupted bytes to any possible destination.
    // It does not definitely restore any of those destinations.
    return normalizeKills([
      ...kills,
      ...possible.flatMap((range) => readValue(kills, value, range, evaluated)),
    ]);
  };
  /** Construction restores just the elements it writes; omitted bytes are not a typed restore. */
  const writeAggregate = (
    kills: KilledFacts,
    operation: AggregateOperation,
    evaluated: EvaluatedIndex,
  ): KilledFacts => {
    const { destination, type, elements, fill } = operation;
    const produced = valueRange(operation.result, semanticTypeSize(type));
    const target =
      destination?.kind === "place"
        ? (placeByteRange(destination.place, definitions, evaluated) ?? produced)
        : produced;
    const writes: { readonly value: ValueId; readonly range: KilledRange }[] = [];
    if (type.kind === "array") {
      const stride = semanticTypeSize(type.element);
      for (let index = 0; index < type.length; index += 1) {
        const value = elements[index]?.value ?? fill;
        if (value === null) break;
        const start = target.start + index * stride;
        writes.push({ value, range: { root: target.root, start, end: start + stride } });
      }
    } else if (type.kind === "struct") {
      for (const element of elements) {
        const field = type.fields.find(({ name }) => name === element.field);
        if (field === undefined) continue;
        const start = target.start + field.offset;
        writes.push({
          value: element.value,
          range: { root: target.root, start, end: start + semanticTypeSize(field.type) },
        });
      }
    }
    let updated = subtractStore(kills, produced);
    for (const { range, value } of writes)
      updated = normalizeKills([
        ...subtractStore(updated, range),
        ...readValue(kills, value, range, evaluated),
      ]);
    return target === produced
      ? updated
      : normalizeKills([...updated, ...copyKills(updated, target, produced)]);
  };
  /** Replay writes, restores and evaluated values in source order. */
  const transfer = (
    operation: SemanticOperation,
    kills: KilledFacts,
    evaluated: EvaluatedIndex,
  ): KilledFacts => {
    if (kills.length === 0 || operation.kind === "merge") return kills;
    if (operation.kind === "store")
      return writeValue(kills, operation.value, operation.place, evaluated);
    if (operation.kind === "aggregate") return writeAggregate(kills, operation, evaluated);
    if (!("result" in operation) || operation.result === null) return kills;
    const value = valueRange(operation.result, semanticTypeSize(operation.type));
    const remaining = subtractStore(kills, value);
    if (operation.kind === "load" || (operation.kind === "place-address" && operation.captureValue))
      return normalizeKills([...remaining, ...readPlace(kills, operation.place, value, evaluated)]);
    if (operation.kind === "convert")
      return normalizeKills([
        ...remaining,
        ...readValue(kills, operation.operand, value, evaluated),
      ]);
    return remaining;
  };
  /** Read just the merge operands selected on this CFG edge. */
  const edge = (
    predecessor: string,
    successor: SemanticBlock,
    kills: KilledFacts,
    evaluated: EvaluatedIndex,
  ): KilledFacts => {
    if (kills.length === 0) return kills;
    let selected = kills;
    for (const operation of successor.operations) {
      if (operation.kind !== "merge") continue;
      const incoming = operation.incoming.find(({ block }) => block === predecessor);
      if (incoming === undefined) continue;
      const to = valueRange(operation.result, semanticTypeSize(operation.type));
      selected = normalizeKills([
        ...subtractStore(selected, to),
        ...readValue(kills, incoming.value, to, evaluated),
      ]);
    }
    return selected;
  };
  return {
    operation(operation, kills, evaluated) {
      if (operation.kind === "memory-write") {
        const written = writes.get(operation);
        if (written === undefined) return kills;
        const next = new Map(kills);
        for (const [origin, bytes] of written)
          next.set(origin, unionKills(next.get(origin) ?? [], bytes));
        return [...next].sort(([left], [right]) => left - right);
      }
      if (operation.kind === "indirect-call") {
        const target = valueRange(operation.target, semanticTypeSize(operation.signature));
        const origins = kills
          .filter(([, bytes]) => rangeIsKilled(bytes, target))
          .map(([origin]) => origin);
        if (origins.length > 0) onFailure(operation, origins);
      }
      return kills.flatMap(([origin, bytes]) => {
        const updated = transfer(operation, bytes, evaluated);
        return updated.length === 0 ? [] : [[origin, updated] as const];
      });
    },
    edge(predecessor, successor, kills, evaluated) {
      return kills.flatMap(([origin, bytes]) => {
        const updated = edge(predecessor, successor, bytes, evaluated);
        return updated.length === 0 ? [] : [[origin, updated] as const];
      });
    },
  };
}

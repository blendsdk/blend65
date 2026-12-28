import { literalResolver, placeUses, valueDefinitions } from "./aggregate-place-proof.js";
import type { SemanticBlock, SemanticOperation, SemanticPlace, ValueId } from "./operations.js";
import { valueReaders } from "./value-rewrite.js";

/** Element count of the array each index of a place selects from. */
function indexedLengths(place: SemanticPlace): readonly (readonly [ValueId, number])[] {
  let type = place.rootType;
  return place.path.flatMap((step) => {
    const owner = type;
    type =
      owner?.kind === "array"
        ? owner.element
        : owner?.kind === "struct" && step.kind === "field"
          ? owner.fields.find(({ name }) => name === step.name)?.type
          : undefined;
    return step.kind === "field" ? [] : [[step.value, owner?.kind === "array" ? owner.length : 0]];
  });
}

/**
 * Take the constant out of an index such as `i + 5`, so that it goes into the address.
 *
 * Only a 16-bit sum qualifies: it wraps exactly where an address wraps, so an index past the end
 * of the array still reaches the same memory. An 8-bit sum wraps at 256 and the address does not.
 * The split is made only when it saves the sum, so when nothing but such accesses reads it.
 * @param blocks Blocks of one body, built without run-time bounds checks: a check needs the sum.
 * @returns The same blocks with a split at every index that qualifies.
 * @example splitIndexes(blocks)
 */
export function splitIndexes(blocks: readonly SemanticBlock[]): readonly SemanticBlock[] {
  const definitions = valueDefinitions(blocks);
  const literal = literalResolver(definitions);
  const access = (operation: SemanticOperation | null) =>
    (operation?.kind === "load" || operation?.kind === "store") && operation.type.kind === "scalar"
      ? operation
      : null;
  const splits = new Map<ValueId, { readonly variable: ValueId; readonly offset: number }>();
  for (const [value, readers] of valueReaders(blocks)) {
    const sum = definitions.get(value);
    if (sum?.kind !== "binary" || sum.operator !== "+" || sum.integer?.width !== 16) continue;
    const right = literal(sum.right);
    const offset = Number(right ?? literal(sum.left) ?? 0n);
    /** The constant stays inside every array, so that the address of the access stays valid. */
    const fits = readers.every((reader) => {
      const found = access(reader);
      return (
        found !== null &&
        (found.kind === "load" || found.value !== value) &&
        indexedLengths(found.place).every(([index, length]) => index !== value || offset < length)
      );
    });
    const variable = right === undefined ? sum.right : sum.left;
    if (offset > 0 && fits) splits.set(value, Object.freeze({ variable, offset }));
  }
  // A read and a write of one element share their place, and go on sharing the new one.
  const places = new Map<SemanticPlace, SemanticPlace>();
  const place = (from: SemanticPlace): SemanticPlace => {
    const path = from.path.map((step) => {
      const split = step.kind === "index" ? splits.get(step.value) : undefined;
      return split === undefined ? step : Object.freeze({ ...step, split });
    });
    const made = places.get(from) ?? Object.freeze({ ...from, path: Object.freeze(path) });
    places.set(from, made);
    return made;
  };
  return blocks.map((block) => {
    const operations = block.operations.map((operation) => {
      const found = access(operation);
      return found?.place.path.some((step) => step.kind === "index" && splits.has(step.value))
        ? Object.freeze({ ...found, place: place(found.place) })
        : operation;
    });
    return Object.freeze({ ...block, operations: Object.freeze(operations) });
  });
}

/**
 * The sums that need no code and no memory, because every access takes them apart.
 * @param blocks Blocks of one body.
 * @returns The values of those sums.
 * @example splitSums(fn.blocks).has(operation.result)
 */
export function splitSums(blocks: readonly SemanticBlock[]): ReadonlySet<ValueId> {
  /** The sums an access takes apart: the ordinal itself, and its variable part in a loop. */
  const apart = (operation: SemanticOperation): readonly ValueId[] =>
    placeUses(operation).flatMap(({ place }) =>
      place.path.flatMap((step) =>
        step.kind === "field" || (step.split === undefined && step.walk === undefined)
          ? []
          : step.walk === undefined || step.split === undefined
            ? [step.value]
            : [step.value, step.split.variable],
      ),
    );
  const sums = new Set(blocks.flatMap(({ operations }) => operations.flatMap(apart)));
  if (sums.size === 0) return sums;
  // In a loop the address moves out even when the sum is also needed as a value. That one stays.
  const readers = valueReaders(blocks);
  for (let changed = true; changed; ) {
    changed = false;
    for (const sum of [...sums]) {
      const free = readers.get(sum)!.every(
        (reader) =>
          reader !== null &&
          ((reader.kind === "binary" && sums.has(reader.result)) ||
            (apart(reader).includes(sum) && (reader.kind !== "store" || reader.value !== sum))),
      );
      if (!free) changed = sums.delete(sum);
    }
  }
  return sums;
}

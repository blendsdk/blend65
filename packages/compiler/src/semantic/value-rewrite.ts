import type { SemanticBlock, SemanticOperation, SemanticPlace, ValueId } from "./operations.js";
import { potentialValueInputs } from "./value-lifetimes.js";

/** Everything that reads each value; null stands for the end of a block. */
export type ValueReaders = ReadonlyMap<ValueId, readonly (SemanticOperation | null)[]>;

/** Computations without any effect, so one that nothing reads can go. */
const PURE: ReadonlySet<string> = new Set(["constant", "convert", "unary", "binary", "load"]);

/**
 * Collect who reads each value of a body.
 * @param blocks Blocks of one function or initializer.
 * @returns Readers per value; a value nobody reads has no entry.
 * @example valueReaders(fn.blocks).get(sum)?.length
 */
export function valueReaders(blocks: readonly SemanticBlock[]): ValueReaders {
  const readers = new Map<ValueId, (SemanticOperation | null)[]>();
  const add = (value: ValueId, reader: SemanticOperation | null) =>
    readers.set(value, [...(readers.get(value) ?? []), reader]);
  for (const { operations, terminator } of blocks) {
    for (const operation of operations)
      for (const value of potentialValueInputs(operation)) add(value, operation);
    if (terminator.kind === "branch") add(terminator.condition, null);
    if (terminator.kind === "return" && terminator.value !== null) add(terminator.value, null);
  }
  return readers;
}

/**
 * Let calculations and indexes read an equal value instead of the one they name.
 *
 * The other value stays where it is, so any other reader simply keeps it.
 * @param blocks Blocks of one body.
 * @param renamed The value to read instead, for each value that has one.
 * @returns The changed blocks. A load and a store that share one place go on sharing it, so that
 *   an assignment such as `list[i] += 1` still finds its element once.
 * @example renameOperands(blocks, new Map([["v9", "v4"]]))
 */
export function renameOperands(
  blocks: readonly SemanticBlock[],
  renamed: ReadonlyMap<ValueId, ValueId>,
): readonly SemanticBlock[] {
  const one = (value: ValueId): ValueId => renamed.get(value) ?? value;
  const places = new Map<SemanticPlace, SemanticPlace>();
  const at = (from: SemanticPlace): SemanticPlace => {
    if (!from.path.some((step) => step.kind === "index" && renamed.has(step.value))) return from;
    const path = from.path.map((step) =>
      step.kind === "index" ? Object.freeze({ ...step, value: one(step.value) }) : step,
    );
    const place = places.get(from) ?? Object.freeze({ ...from, path: Object.freeze(path) });
    places.set(from, place);
    return place;
  };
  const changed = (from: SemanticOperation): SemanticOperation => {
    if (from.kind === "binary")
      return Object.freeze({ ...from, left: one(from.left), right: one(from.right) });
    if (from.kind !== "load" && from.kind !== "store") return from;
    const place = at(from.place);
    return place === from.place ? from : Object.freeze({ ...from, place });
  };
  return blocks.map((block) => ({
    ...block,
    operations: Object.freeze(block.operations.map(changed)),
  }));
}

/**
 * Leave out computations whose last reader is gone.
 * @param blocks Blocks after the changes.
 * @param before Readers in the source. What the source itself never read stays as it was.
 * @returns The blocks without the computations that lost their readers.
 * @example withoutUnread(changed, valueReaders(original))
 */
export function withoutUnread(
  blocks: readonly SemanticBlock[],
  before: ValueReaders,
): readonly SemanticBlock[] {
  const now = valueReaders(blocks);
  const kept = blocks.map((block) => {
    const operations = block.operations.filter(
      (operation) =>
        !PURE.has(operation.kind) ||
        !("result" in operation) ||
        now.has(operation.result!) ||
        !before.has(operation.result!),
    );
    return Object.freeze({ ...block, operations: Object.freeze(operations) });
  });
  const shorter = kept.some(
    ({ operations }, at) => operations.length < blocks[at]!.operations.length,
  );
  return shorter ? withoutUnread(kept, before) : kept;
}

import type { LoopBorrow } from "./entry-loop-borrows.js";

/** One selected lent object per incoming pointer slot: slot address to object start. */
export type BorrowContext = ReadonlyMap<number, number>;

/** Largest number of separate borrow combinations evaluated for one destination. */
export const MAXIMUM_BORROW_CONTEXTS = 64;

/**
 * Enumerate every combination of distinct lent objects a body can receive.
 *
 * Joining the pointers of different objects into one interval makes an indexed
 * read cover the bytes between them, such as a neighbouring record's field. Each
 * actual activation receives exactly one authenticated object per slot, so
 * evaluating the emitted code once per combination covers every activation
 * without that blur. When the product is too large, the single joined context
 * (an empty map) keeps the earlier conservative behaviour.
 *
 * @param borrows Authenticated incoming slots of one body.
 * @param charge Shared finite proof-work budget.
 * @returns Contexts to evaluate, or undefined when the budget refuses.
 * @example for (const context of borrowContexts(borrows, charge) ?? []) check(context);
 */
export function borrowContexts(
  borrows: ReadonlyMap<number, LoopBorrow> | undefined,
  charge: (amount: number) => boolean,
): readonly BorrowContext[] | undefined {
  let contexts: Map<number, number>[] = [new Map()];
  for (const borrow of borrows?.values() ?? []) {
    const starts = [
      ...new Set([borrow.range, ...(borrow.range.alternatives ?? [])].map((r) => r.start)),
    ];
    if (contexts.length * starts.length > MAXIMUM_BORROW_CONTEXTS) return [new Map()];
    if (!charge(contexts.length * starts.length)) return undefined;
    contexts = contexts.flatMap((context) =>
      starts.map((start) => new Map([...context, [borrow.home, start]])),
    );
  }
  return contexts;
}

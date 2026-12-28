import { createImmutableArray, createImmutableRecord } from "../internal/sealed-data.js";
import type { SemanticFunction } from "./operations.js";
import { splitSums } from "./split-indexes.js";
import { valueLifetimes } from "./value-lifetimes.js";
import type { SemanticPosition, ValueLifetime } from "./whole-program.js";

/**
 * Construct the lifetime graph owned by a newly published source program. The
 * general liveness analysis also serves storage and binder proofs, so its
 * temporary results must not acquire source-publication registration.
 *
 * Only these new records/arrays are registered. Binding IDs and source spans
 * retain their original identities and remain borrowed. The position map
 * preserves original aliases; it never interns equal-looking positions.
 * @param fn Actual source body whose completed lifetime graph is being published.
 * @returns Newly constructed source lifetime containers, with unchanged facts.
 * @example const lifetimes = publishValueLifetimes(fn);
 */
export function publishValueLifetimes(
  fn: Pick<SemanticFunction, "id" | "entry" | "blocks">,
): readonly ValueLifetime[] {
  const positions = new Map<SemanticPosition, SemanticPosition>();
  /** Reuse one constructed copy for each original analysis identity, not each equal value. */
  const publishPosition = (position: SemanticPosition): SemanticPosition => {
    const previous = positions.get(position);
    if (previous !== undefined) return previous;
    const published = createImmutableRecord(position).value;
    positions.set(position, published);
    return published;
  };
  return createImmutableArray(
    valueLifetimes(fn, splitSums(fn.blocks)).map(
      (lifetime) =>
        createImmutableRecord({
          ...lifetime,
          definition: publishPosition(lifetime.definition),
          liveAt: createImmutableArray(lifetime.liveAt.map(publishPosition)).value,
          callsCrossed: createImmutableArray(lifetime.callsCrossed).value,
        }).value,
    ),
  ).value;
}

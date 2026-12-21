/**
 * A memoised recursive query that answers a cyclic request with Unknown.
 *
 * @typeParam K Query key, compared by identity or value as in a `Map`.
 * @typeParam V Proved fact.
 */
export type StoredQuery = <K, V>(
  cache: Map<K, V | undefined>,
  key: K,
  compute: () => V | undefined,
) => V | undefined;

/**
 * Create one scope of memoised stored-value queries that never caches a temporary Unknown.
 *
 * A query that re-enters an active query must stop with Unknown, or the proof would
 * assume its own result. That Unknown is final only for the query it cut: a byte that
 * depends on itself, such as a counter incremented without a mask, stays Unknown.
 * Every query between the two depended on an ancestor that was still unfinished, so
 * its result is provisional and is not cached. Asking again later recomputes it from
 * the facts finished since, inside the same work budget. No initial value is assumed
 * for any cut.
 *
 * @returns The query function for this scope; keys are tracked separately per cache.
 * @example
 * const query = storedQueryScope();
 * const value = query(bytes, address, () => computeByte(address));
 */
export function storedQueryScope(): StoredQuery {
  const active = new Map<object, Map<unknown, number>>();
  let depth = 0;
  let lowest = Number.POSITIVE_INFINITY;
  return <K, V>(cache: Map<K, V | undefined>, key: K, compute: () => V | undefined) => {
    if (cache.has(key)) return cache.get(key);
    let levels = active.get(cache);
    if (!levels) {
      levels = new Map();
      active.set(cache, levels);
    }
    const cut = levels.get(key);
    if (cut !== undefined) {
      lowest = Math.min(lowest, cut);
      return undefined;
    }
    const outer = lowest;
    lowest = Number.POSITIVE_INFINITY;
    depth += 1;
    const level = depth;
    levels.set(key, level);
    const value = compute();
    levels.delete(key);
    depth -= 1;
    // A cut of this query itself is resolved here; a cut of an ancestor travels up.
    const provisional = lowest < level;
    lowest = Math.min(outer, provisional ? lowest : Number.POSITIVE_INFINITY);
    if (!provisional) cache.set(key, value);
    return value;
  };
}

import type { SlicePair, RouteWorkBudget } from "./route-admission.js";
import type { EntryCycleRegion } from "./entry-cycle-differences.js";
import { deriveCycleRegionBounds } from "./entry-path-cycles.js";
import type { RouteSegmentTable } from "./route-segments.js";

/**
 * Collapse uncorrelated decisions only through a common mandatory continuation.
 * Each construction is measured independently: its arms need not take the same
 * route, and their deltas are never maximized as if they were correlated.
 * Nested regions are subsumed by the outer envelope, not double charged.
 * @param pairs Complete one-to-one fragment correspondence.
 * @param baseline Actual published direct construction.
 * @param candidate Actual challenger construction.
 * @param budget Shared finite graph-work budget.
 * @returns Region prices keyed by direct entry, or no proof if a mandatory join is unavailable.
 */
export function opaqueRouteRegions(
  pairs: readonly SlicePair[],
  baseline: RouteSegmentTable,
  candidate: RouteSegmentTable,
  budget: RouteWorkBudget,
): ReadonlyMap<string, EntryCycleRegion> | undefined {
  if (!pairs.some((pair) => pair.uncorrelated)) return new Map();
  // Charge the postdominator sets before allocating their quadratic initial state.
  budget.remaining -= pairs.length * pairs.length;
  if (budget.remaining < 0) return undefined;
  const byEntry = new Map(pairs.map((pair) => [pair.baseline.blocks[0]!.label, pair]));
  const next = (pair: SlicePair) =>
    pair.edges.map((edge) => byEntry.get(baseline.blocks.get(edge.baselineTarget)?.label ?? ""));
  const all = new Set(pairs);
  const post = new Map(
    pairs.map((pair) => [pair, pair.edges.length === 0 ? new Set([pair]) : new Set(all)]),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const pair of pairs) {
      if (--budget.remaining < 0) return undefined;
      const successors = next(pair);
      if (successors.length === 0) continue;
      if (successors.some((successor) => successor === undefined)) return undefined;
      const common = new Set<SlicePair>([pair]);
      for (const item of post.get(successors[0]!)!) {
        budget.remaining -= successors.length;
        if (budget.remaining < 0) return undefined;
        if (successors.every((successor) => post.get(successor!)!.has(item))) common.add(item);
      }
      const previous = post.get(pair)!;
      if (common.size !== previous.size || [...common].some((item) => !previous.has(item))) {
        post.set(pair, common);
        changed = true;
      }
    }
  }
  const regions = new Map<string, EntryCycleRegion>();
  for (const pair of pairs) {
    if (!pair.uncorrelated) continue;
    // The nearest postdominator contains every later postdominator in its own set.
    const choices = [...post.get(pair)!]
      .filter((other) => other !== pair)
      .sort((a, b) => post.get(b)!.size - post.get(a)!.size);
    const join = choices[0];
    if (join === undefined) return undefined;
    budget.remaining -= pairs.length * 2;
    if (budget.remaining < 0) return undefined;
    const leftEntry = pair.baseline.blocks[0]!.label;
    const rightEntry = pair.candidate.blocks[0]!.label;
    const leftJoin = join.baseline.blocks[0]!.label;
    const rightJoin = join.candidate.blocks[0]!.label;
    const a = deriveCycleRegionBounds(baseline.program, leftEntry, leftJoin);
    const b = deriveCycleRegionBounds(candidate.program, rightEntry, rightJoin);
    if (a === undefined || b === undefined) return undefined;
    const delta = b.maximum - a.minimum;
    if (!Number.isSafeInteger(delta)) return undefined;
    regions.set(leftEntry, {
      join: leftJoin,
      minimum: a.minimum,
      maximum: a.maximum,
      difference: {
        maximum: delta,
        leaves: [
          {
            kind: "opaque",
            delta,
            sourceSites: pair.baseline.segment.sites,
          },
        ],
      },
    });
  }
  return regions;
}

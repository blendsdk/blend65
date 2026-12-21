import type { MachineBlock } from "../machine/machine-types.js";
import type { RouteProofLeaf } from "../machine/route-proof.js";
import type { LoopControlCycles } from "./entry-loop-cycles.js";
import type { SourceSpan } from "../project/types.js";

/** An upper bound and the source contributions that add up to it. */
export interface CycleDifference {
  /** Candidate clocks minus direct-build clocks, possibly negative. */
  readonly maximum: number;
  /** Contributions for one maximizing alternative, not a sum of mutually exclusive arms. */
  readonly leaves: readonly RouteProofLeaf[];
}

/** A counted loop's already validated physical control, excluding its body. */
export interface CountedCycleControl extends LoopControlCycles {
  /** Number of normally completed iterations proved against the placed code. */
  readonly trips: number;
}

/**
 * Relative prices attached to the ordinary absolute-cost traversal.
 * The callbacks must cover every visited operation; absence fails the entire proof.
 */
export interface EntryCycleDifferences {
  /** Replace one uncorrelated decision-to-join region, leaving subsequent work correlated. */
  readonly region?: (block: MachineBlock) => EntryCycleRegion | undefined;
  /** Price the instructions only; the walker separately adds contextual callee summaries. */
  readonly instructions: (block: MachineBlock) => CycleDifference | null;
  /** Price this particular transfer, not the branch's aggregate interval. */
  readonly edge: (block: MachineBlock, target: string, clocks: number) => CycleDifference | null;
  /** Price a return's six clocks after closing stack safety. */
  readonly returned: (block: MachineBlock) => CycleDifference | null;
  /** Price normal control or the prefix before any possible abrupt loop exit. */
  readonly control: (
    header: string,
    control: CountedCycleControl,
    outcome: "normal" | "prefix",
  ) => CycleDifference | null;
}

/** A complete finite governed region measured independently in both constructions. */
export interface EntryCycleRegion {
  /** Actual direct continuation; no work at this join is included in the envelope. */
  readonly join: string;
  /** Direct construction's inclusive minimum clocks before the join. */
  readonly minimum: number;
  /** Direct construction's inclusive maximum clocks before the join. */
  readonly maximum: number;
  /** One opaque candidate-maximum minus direct-minimum contribution. */
  readonly difference: CycleDifference;
}

/**
 * Join sequential work, preserving the selected route's source contributions.
 * The explanation budget includes source references, not only leaf objects.
 * @param left Already accumulated prefix, absent for ordinary absolute costing.
 * @param right Following work on this same route.
 * @returns The sum, or an invalid bound when arithmetic or explanation limits are exceeded.
 */
export function addCycleDifferences(
  left: CycleDifference | undefined,
  right: CycleDifference | undefined,
): CycleDifference | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  const maximum = left.maximum + right.maximum;
  const references = (cost: CycleDifference) =>
    cost.leaves.reduce((sum, leaf) => sum + leaf.sourceSites.length, 0);
  if (
    !Number.isSafeInteger(maximum) ||
    left.leaves.length + right.leaves.length > 200_000 ||
    references(left) + references(right) > 200_000
  )
    return { maximum: NaN, leaves: [] };
  return {
    maximum,
    leaves: [...left.leaves, ...right.leaves],
  };
}

/**
 * Maximize a repeated contribution at the count interval's appropriate endpoint.
 * A saving is largest at the smallest count, including zero; a cost increase is
 * largest at the greatest count. This also covers prefixes before early exits.
 * @param cost One repeated body's upper difference.
 * @param minimum Smallest reachable occurrence count.
 * @param maximum Greatest reachable occurrence count.
 * @returns The endpoint-maximized difference and scaled source contributions.
 */
export function repeatCycleDifference(
  cost: CycleDifference | undefined,
  minimum: number,
  maximum: number,
): CycleDifference | undefined {
  if (cost === undefined) return undefined;
  if (!Number.isSafeInteger(cost.maximum)) return { maximum: NaN, leaves: [] };
  const count = cost.maximum < 0 ? minimum : maximum;
  const difference = count === 0 ? 0 : cost.maximum * count;
  if (!Number.isSafeInteger(difference)) return { maximum: NaN, leaves: [] };
  return {
    maximum: difference,
    leaves: cost.leaves.map((leaf) => ({ ...leaf, delta: count === 0 ? 0 : leaf.delta * count })),
  };
}

/**
 * Choose the greatest summed route difference, independently of absolute cost.
 * @param left One reachable alternative.
 * @param right Another reachable alternative.
 * @returns One maximizing witness; mutually exclusive leaves are never added together.
 */
export function worstCycleDifference(
  left: CycleDifference | undefined,
  right: CycleDifference | undefined,
): CycleDifference | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  if (!Number.isSafeInteger(left.maximum) || !Number.isSafeInteger(right.maximum))
    return { maximum: NaN, leaves: [] };
  return right.maximum > left.maximum ? right : left;
}

/**
 * Retain the actual call occurrence when a context-independent callee summary
 * is reused. Two calls can share physical instructions without sharing their
 * source invocation or being charged only once.
 * @param cost Callee's complete relative return-inclusive summary.
 * @param site Actual source call; compiler-owned calls may have no source extent.
 * @returns The same numeric bound with this caller added to every contribution.
 * @example const called = withCycleCallSite(summary, instruction.source);
 */
export function withCycleCallSite(
  cost: CycleDifference | undefined,
  site: SourceSpan | null,
): CycleDifference | undefined {
  if (cost === undefined || site === null) return cost;
  if (cost.leaves.reduce((sum, leaf) => sum + leaf.sourceSites.length + 1, 0) > 200_000)
    return { maximum: NaN, leaves: [] };
  const callSite = { path: site.sourceId, startByte: site.start, endByte: site.end };
  return {
    maximum: cost.maximum,
    leaves: cost.leaves.map((leaf) => {
      const sites = new Map(leaf.sourceSites.map((source) => [JSON.stringify(source), source]));
      sites.set(JSON.stringify(callSite), callSite);
      return {
        ...leaf,
        sourceSites: [...sites.values()].sort(
          (left, right) =>
            Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)) ||
            left.startByte - right.startByte ||
            left.endByte - right.endByte,
        ),
      };
    }),
  };
}

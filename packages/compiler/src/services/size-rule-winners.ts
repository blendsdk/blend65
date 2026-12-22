import {
  selectFeasibleBalancedCandidate,
  selectOptimizationCandidate,
} from "../machine/optimization-cost.js";
import type { OptimizationCandidate } from "../machine/optimization-cost.js";
import type { RouteAdmissionProver } from "../machine/route-proof.js";

/** The three selection rules every optimized mode discovers candidates for. */
export const SELECTION_RULES = ["balanced", "speed", "size"] as const;

/** One selection rule. */
export type SelectionRule = (typeof SELECTION_RULES)[number];

/**
 * The winner of each selection rule over one shared frontier.
 *
 * Follow-up constructions, such as a known-Y rebuild, start from these winners in
 * every mode, so `balanced`, `speed` and `size` discover the same candidates and
 * only their selection differs. A rule that selects nothing contributes its own
 * fallback: the direct build for `balanced`, the size-quality incumbent otherwise.
 *
 * @param entrants Every feasible candidate with its closed cost.
 * @param directId The feasible direct build's identity, when there is one.
 * @param sizeWinnerId The size-quality incumbent that seeds construction.
 * @param proveRoutes Route proof for `balanced` admission against the direct build.
 * @returns Distinct winner identities in stable byte order.
 * @example const seeds = ruleWinnerIds(entrants, directId, sizeWinnerId, prover);
 */
export function ruleWinnerIds(
  entrants: readonly OptimizationCandidate[],
  directId: string | undefined,
  sizeWinnerId: string,
  proveRoutes?: RouteAdmissionProver,
): readonly string[] {
  const winners = new Set<string>();
  for (const rule of SELECTION_RULES) {
    const baselineId = rule === "balanced" && directId !== undefined ? directId : sizeWinnerId;
    const baseline = entrants.find(({ id }) => id === baselineId);
    if (baseline === undefined) continue;
    const others = entrants.filter(({ id }) => id !== baselineId);
    const chosen =
      rule === "balanced" && directId === undefined
        ? selectFeasibleBalancedCandidate([baseline, ...others])
        : selectOptimizationCandidate(
            rule,
            baseline,
            others,
            rule === "balanced" ? proveRoutes : undefined,
          );
    winners.add(chosen.kind === "selected" ? chosen.candidateId : baselineId);
  }
  return [...winners].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}

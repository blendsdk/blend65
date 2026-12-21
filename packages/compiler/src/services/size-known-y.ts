import {
  compareOptimizationCosts,
  selectFeasibleBalancedCandidate,
  selectOptimizationCandidate,
} from "../machine/optimization-cost.js";
import type { OptimizationCandidate, OptimizationSelection } from "../machine/optimization-cost.js";
import type { RouteAdmissionProver } from "../machine/route-proof.js";
import { closeSizeCandidate } from "./size-selection.js";
import type { SizeCandidateInput, SizeCandidateResult } from "./size-selection.js";

/** Candidate identity suffix for a winner rebuilt with known-Y reuse. */
export const KNOWN_Y_SUFFIX = "known-y";

/**
 * Rebuild one selected size candidate with known-Y reuse switched on.
 *
 * Reusing a Y index across blocks is only proved when the whole final program
 * is checked again, so it is never applied to the proof reference or to the
 * ordinary candidate search: there, a Y value carried from one compared window
 * into the next would make proved windows look unsafe. Instead the winner is
 * rebuilt once through the real lowering, storage, layout and every observer
 * against the unchanged reference. The caller keeps the original winner unless
 * this rebuild completes and is strictly cheaper.
 * @param input Exact construction that produced the selected candidate.
 * @returns The rebuilt candidate or its refusal; null when the input already reuses Y
 *   or has no optimization facts to extend.
 * @example const sibling = tryKnownYCandidate(winnerInput);
 */
export function tryKnownYCandidate(input: SizeCandidateInput): SizeCandidateResult | null {
  const facts = input.optimizationFacts;
  if (facts === undefined || facts.knownYIndex === true) return null;
  return closeSizeCandidate({
    ...input,
    plan: Object.freeze({ ...input.plan, id: `${input.plan.id}:${KNOWN_Y_SUFFIX}` }),
    optimizationFacts: Object.freeze({ ...facts, knownYIndex: true as const }),
  });
}

/**
 * Decide whether a known-Y rebuild replaces the selected winner.
 *
 * A rebuild is only an improvement of a winner the mode actually chose: when
 * selection left a real tradeoff or an unknown cost unresolved, publishing a
 * rebuild of the fallback would quietly decide that tradeoff. The rebuild must
 * also be strictly cheaper than the winner and then win an ordinary selection
 * over the same feasible inventory. When the direct build is feasible, balanced
 * applies baseline admission again; excluded alternatives do not gain a vote.
 * A selected direct balanced baseline is evidence of keeping the existing
 * program, not permission to start another candidate search, so it cannot
 * acquire a rebuild here.
 *
 * If the direct baseline was infeasible, balanced reruns its unfiltered feasible
 * frontier instead. The surrogate has no privileged route-safety threshold;
 * imposing one could refuse an overlapping range that ordinary ranking improves.
 * @param mode Optimization mode whose ordering decides.
 * @param baseline Selection baseline used for the original decision.
 * @param competitors Every other feasible candidate of that decision.
 * @param initial The original selection.
 * @param sibling The rebuilt winner's identity and cost, or null when none closed.
 * @param hasFeasibleDirectBaseline Whether balanced has a genuine direct baseline;
 *   defaults to true. False preserves rebuild admission for a selected feasible surrogate.
 * @param proveRoutes The same final-layout relation used by the original balanced selection.
 * @returns The selection to publish: the rebuild's when it wins, otherwise `initial`.
 * @example const published = knownYSelection(mode, baseline, others, selection, rebuilt);
 */
export function knownYSelection(
  mode: "size" | "balanced" | "speed",
  baseline: OptimizationCandidate,
  competitors: readonly OptimizationCandidate[],
  initial: OptimizationSelection,
  sibling: OptimizationCandidate | null,
  hasFeasibleDirectBaseline = true,
  proveRoutes?: RouteAdmissionProver,
): OptimizationSelection {
  if (
    sibling === null ||
    initial.kind !== "selected" ||
    (mode === "balanced" && hasFeasibleDirectBaseline && initial.candidateId === baseline.id)
  )
    return initial;
  const winner = [baseline, ...competitors].find(({ id }) => id === initial.candidateId);
  if (
    winner === undefined ||
    compareOptimizationCosts(mode, sibling.cost, winner.cost).kind !== "less"
  )
    return initial;
  const again =
    mode === "balanced" && !hasFeasibleDirectBaseline
      ? selectFeasibleBalancedCandidate([baseline, ...competitors, sibling])
      : selectOptimizationCandidate(mode, baseline, [...competitors, sibling], proveRoutes);
  return again.kind === "selected" && again.candidateId === sibling.id ? again : initial;
}

import {
  compareOptimizationCosts,
  compareKnownOptimizationCosts,
  selectFeasibleBalancedCandidate,
  selectOptimizationCandidate,
} from "../machine/optimization-cost.js";
import type { RouteAdmissionProver } from "../machine/route-proof.js";
import type {
  SizeCostSourceSite,
  SizeCostVector,
  SizeEvidenceCandidate,
  SizeEvidenceDecision,
  SizeEvidenceRejection,
} from "./evidence.js";

/** A closed feasible entrant, as the whole-program decision sees it. */
export interface SelectionEntry {
  /** Exact published cost vector of this entrant. */
  readonly cost: SizeCostVector;
}

/** Everything one whole-program decision reads, after discovery has finished. */
export interface WholeProgramSelectionInput<Entry extends SelectionEntry> {
  /** The optimized mode whose own rule decides. */
  readonly mode: "balanced" | "speed" | "size";
  /**
   * Every feasible entrant: ordinary constructions, known-Y rebuilds, predicate-return
   * images and, when it fits, the unoptimized build. A `speed` startup refusal removes
   * the refused entrant from this map.
   */
  readonly feasible: Map<string, Entry>;
  /** Decision rows in step with `feasible`; a refused entrant's row becomes a rejection. */
  readonly evidence: SizeEvidenceCandidate[];
  /** Identity of the unoptimized build, feasible or not. */
  readonly directId: string;
  /** Whether the unoptimized build is a feasible entrant. */
  readonly directFeasible: boolean;
  /** Whether the canonical reference itself was rejected on resources. */
  readonly referenceRejected: boolean;
  /** The size-quality fallback that `size` compares against. */
  readonly sizeBaselineId: string;
  /** The smallest construction, which `speed` (and `balanced` without the unoptimized build) compares against. */
  readonly sizeWinnerId: string;
  /** Relative route proof for `balanced` admission against the unoptimized build. */
  readonly proveRoutes: RouteAdmissionProver;
  /**
   * In `speed`, a startup check for the chosen baseline: a predicate naming every
   * challenger whose startup capture is not proved equivalent, or undefined when the
   * baseline needs no such check.
   */
  readonly startupGuard?: (baseline: Entry) => ((challenger: Entry) => boolean) | undefined;
  /** The rejection recorded for an entrant refused by the startup check. */
  readonly startupRefusal: SizeEvidenceRejection;
  /** Source scope recorded on the decision. */
  readonly scope: string;
  /** Source sites recorded on the decision. */
  readonly sourceSites: readonly SizeCostSourceSite[];
}

/** The outcome of one whole-program decision. */
export type WholeProgramSelection =
  | {
      readonly kind: "decided";
      /** The complete published decision. */
      readonly decision: SizeEvidenceDecision;
      /** Whether the mode's full rule chose a winner; a fallback does not resolve timing. */
      readonly resolved: boolean;
      /** When unresolved, the components that prevented a choice, in the rule's own order. */
      readonly unresolvedComponents: readonly string[];
    }
  | { readonly kind: "incomplete" };

/** Byte order of stable identities, independent of locale. */
function byIdentity(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

/** Use every eligible entrant's known keys, never an old discovery-time winner. */
function unresolvedFallback<Entry extends SelectionEntry>(
  mode: "size" | "speed",
  feasible: ReadonlyMap<string, Entry>,
  directId: string,
): string | undefined {
  const entrants = [...feasible]
    .filter(([id]) => mode !== "speed" || id !== directId)
    .sort(([left], [right]) => byIdentity(left, right));
  let best = entrants[0];
  if (best === undefined) return undefined;
  for (const entrant of entrants.slice(1)) {
    const comparison = compareKnownOptimizationCosts(mode, entrant[1].cost, best[1].cost);
    if (comparison.kind === "incomparable") return undefined;
    if (comparison.kind === "less") best = entrant;
  }
  return best[0];
}

/**
 * Rank every feasible entrant once with the mode's own rule and record the decision.
 *
 * Rebuilds and images are ordinary entrants, so two of them that the rule cannot
 * order stay unresolved rather than being settled by discovery order, and an exact
 * tie goes to the smallest stable identity, whichever entrant that is. `balanced`
 * keeps its admission against the unoptimized build, including the route proof, and
 * publishes that build when nothing is admitted.
 *
 * @param input The closed frontier and the decision's fixed identities.
 * @returns The decision, or `incomplete` when a recorded entrant has no closed build.
 * @example const outcome = selectWholeProgram({ mode: "size", feasible, evidence, ...ids });
 */
export function selectWholeProgram<Entry extends SelectionEntry>(
  input: WholeProgramSelectionInput<Entry>,
): WholeProgramSelection {
  const { mode, feasible, evidence, directId, directFeasible, proveRoutes } = input;
  const baselineId =
    mode === "balanced" && directFeasible
      ? directId
      : mode === "size"
        ? input.sizeBaselineId
        : input.sizeWinnerId;
  const baselineEntry = feasible.get(baselineId);
  if (baselineEntry === undefined) return { kind: "incomplete" };
  // A faster startup can sample a different byte across a returning NMI. Check
  // the actual baseline before comparing cycle costs, and remove refused
  // entrants from both ranking and tie participation.
  /** Retain refusals from each required startup comparison before choosing a fallback. */
  const pruneStartup = (id: string, baseline: Entry): boolean => {
    const refused = mode === "speed" ? input.startupGuard?.(baseline) : undefined;
    if (refused === undefined) return true;
    for (const [index, row] of evidence.entries()) {
      if (row.id === id || row.feasibility.kind !== "feasible") continue;
      const challenger = feasible.get(row.id);
      if (challenger === undefined) return false;
      if (!refused(challenger)) continue;
      feasible.delete(row.id);
      evidence[index] = {
        id: row.id,
        feasibility: { kind: "rejected", reasons: [input.startupRefusal] },
      };
    }
    return true;
  };
  if (!pruneStartup(baselineId, baselineEntry)) return { kind: "incomplete" };
  // Evidence names the unoptimized build even when it cannot fit and only the
  // remaining feasible entrants take part.
  const recordedBaselineId =
    mode === "balanced"
      ? directId
      : mode === "size" && input.referenceRejected
        ? "reference"
        : baselineId;
  const baseline = { id: baselineId, cost: baselineEntry.cost };
  const competitors = [...feasible.entries()]
    .filter(([id]) => id !== baselineId)
    .map(([id, value]) => ({ id, cost: value.cost }));
  // A rejected unoptimized build supplies no comparison vector; its feasible
  // surrogate is an ordinary entrant, not a new admission threshold.
  const selection =
    mode === "balanced" && !directFeasible
      ? selectFeasibleBalancedCandidate([baseline, ...competitors])
      : selectOptimizationCandidate(
          mode,
          baseline,
          competitors,
          mode === "balanced" ? proveRoutes : undefined,
        );
  const resolved = selection.kind === "selected" && feasible.has(selection.candidateId);
  const chosenId = resolved
    ? selection.candidateId
    : mode === "balanced"
      ? baselineId
      : unresolvedFallback(mode, feasible, directId);
  if (chosenId === undefined) return { kind: "incomplete" };
  const chosen = feasible.get(chosenId)!;
  // A later fallback can introduce a returning startup loop that the original
  // baseline did not have. Preserve earlier refusals, then apply the guard from
  // the actual published build; pruning cannot remove that build itself.
  if (mode === "speed" && chosenId !== baselineId && !pruneStartup(chosenId, chosen))
    return { kind: "incomplete" };
  /** Equal aggregate vectors do not admit an unsafe route into the recorded tie. */
  const admittedTie = (id: string, cost: SizeCostVector): boolean => {
    if (mode !== "balanced" || selection.kind !== "selected" || !selection.routeProof) return true;
    if (id === baselineId) return false;
    const admitted = selectOptimizationCandidate("balanced", baseline, [{ id, cost }], proveRoutes);
    return admitted.kind === "selected" && admitted.candidateId === id;
  };
  const tiedIds =
    selection.kind === "selected" && selection.tieBreak === "stableId"
      ? [...feasible.entries()]
          .filter(
            ([id, value]) =>
              compareOptimizationCosts(mode, chosen.cost, value.cost).kind === "equal" &&
              admittedTie(id, value.cost),
          )
          .map(([id]) => id)
          .sort(byIdentity)
      : [];
  const incomparable = selection.kind === "selected" ? [] : selection.incomparableComponents;
  const decision: SizeEvidenceDecision = Object.freeze({
    id: `${mode}.whole-program`,
    scope: input.scope,
    mode,
    sourceSites: input.sourceSites,
    closurePoint: "postLayout",
    baselineCandidateId: recordedBaselineId,
    selectedCandidateId: chosenId,
    candidates: Object.freeze(evidence.sort((left, right) => byIdentity(left.id, right.id))),
    incomparableComponents: Object.freeze(
      [...incomparable].sort((left, right) => left.localeCompare(right)),
    ),
    tieBreak:
      tiedIds.length > 1
        ? Object.freeze({ kind: "stableId" as const, candidateIds: Object.freeze([...tiedIds]) })
        : Object.freeze({ kind: "none" as const }),
    ...(selection.kind !== "selected" || selection.routeProof === undefined
      ? {}
      : { routeProof: selection.routeProof }),
  });
  return { kind: "decided", decision, resolved, unresolvedComponents: incomparable };
}

import { isDeepStrictEqual } from "node:util";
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

/**
 * Whether the mode's rule could rank a build before this one that prepares no loop addresses.
 *
 * `speed` compares times, so it needs a known one; a counter that the loop scales once per trip can
 * then lose as well as a pointer. In the other modes only a pointer counts, which takes code in
 * front of the loop and two bytes of zero page. `size` ranks without any known time.
 * @param mode The optimized mode whose own rule decides.
 * @param pointers Whether a loop of the program keeps an address in a pointer.
 * @param cost Cost vector of the chosen build.
 * @returns False when a second build could not be published, so that it need not be made.
 * @example if (!couldRankBehindUnprepared(mode, pointers, cost)) return built;
 */
export function couldRankBehindUnprepared(
  mode: "balanced" | "speed" | "size",
  pointers: boolean,
  cost: SizeCostVector,
): boolean {
  const timed = cost.pathCycles.some(({ cycles }) => cycles.kind !== "unknown");
  return (pointers || mode === "speed") && (timed || mode === "size");
}

/** A closed feasible entrant, as the whole-program decision sees it. */
export interface SelectionEntry {
  /** Exact published cost vector of this entrant. */
  readonly cost: SizeCostVector;
  /** Whether this is plain lowering of a program, or a later image of such a build. */
  readonly plain?: true;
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
  /** Optional entrants; each may only take the place of the build that wins without them. */
  readonly optionalEntrants?: ReadonlySet<string>;
  /** Optional entrants judged after those; each has to improve on the best build without any. */
  readonly lastEntrants?: ReadonlySet<string>;
  /** Emitted code of one entrant, the last measure of `size` before the identity. */
  readonly codeBytes?: (entry: Entry) => number;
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

/**
 * In `size`, less emitted code decides between two builds only when their files, every resource
 * and all their times are equal or equally unknown, directly before the identity order.
 *
 * Data at a fixed address keeps a file as long as it was when the code before it shrinks, so
 * the cost vector alone cannot show that difference.
 */
function hasLessCode<Entry extends SelectionEntry>(
  { mode, codeBytes }: WholeProgramSelectionInput<Entry>,
  left: Entry,
  right: Entry,
): boolean {
  return (
    mode === "size" &&
    codeBytes !== undefined &&
    isDeepStrictEqual(left.cost, right.cost) &&
    codeBytes(left) < codeBytes(right)
  );
}

/**
 * Use every eligible entrant's known keys, never an old discovery-time winner. In `speed` a plain
 * build or an image of one takes part only when there is no other build: less memory says nothing
 * about speed.
 */
function unresolvedFallback<Entry extends SelectionEntry>(
  mode: "size" | "speed",
  feasible: ReadonlyMap<string, Entry>,
  directId: string,
): string | undefined {
  const closed = [...feasible].filter(([, { plain }]) => mode !== "speed" || !plain);
  const entrants = (
    closed.length > 0 ? closed : [...feasible].filter(([id]) => id !== directId)
  ).sort(([left], [right]) => byIdentity(left, right));
  let best = entrants[0];
  if (best === undefined) return undefined;
  for (const entrant of entrants.slice(1)) {
    const comparison = compareKnownOptimizationCosts(mode, entrant[1].cost, best[1].cost);
    if (comparison.kind === "incomparable") return undefined;
    if (comparison.kind === "less") best = entrant;
  }
  return best[0];
}

/** The reason recorded for a rewrite that does not take part. */
export const REWRITE_REFUSAL =
  "The rewrite is not shown to be better than the build that wins without it";

/** The reason recorded for rewrites that each improve on that build but have no best one. */
export const REWRITE_CONFLICT =
  "Rewrites that improve on the winning build cannot be ordered among themselves";

/**
 * Whether a rewrite may compete with the build that wins without rewrites. The mode's own
 * comparison has to prefer it. Where no path of either build has a time, that comparison has
 * nothing to go by, and the resources and bytes decide as they do between other builds. A time
 * known on one side only, or two ranges that overlap, never admit a rewrite.
 *
 * In `speed` a plain build and every image of one are no better placed than the unoptimized build:
 * without a time, less memory says nothing about speed. There they take only the place of another
 * plain build.
 */
function admitsRewrite<Entry extends SelectionEntry>(
  input: WholeProgramSelectionInput<Entry>,
  incumbent: Entry & { readonly id: string },
  rewrite: Entry & { readonly id: string },
): boolean {
  const { mode, proveRoutes } = input;
  if (mode === "balanced") {
    const choice = selectOptimizationCandidate(mode, incumbent, [rewrite], proveRoutes);
    return choice.kind === "selected" && choice.candidateId === rewrite.id;
  }
  const { kind } = compareOptimizationCosts(mode, rewrite.cost, incumbent.cost);
  if (kind === "less" || kind === "greater") return kind === "less";
  const untimed = [...incumbent.cost.pathCycles, ...rewrite.cost.pathCycles].every(
    ({ cycles }) => cycles.kind === "unknown",
  );
  if (mode === "speed" && rewrite.plain && !incumbent.plain) return false;
  return (
    (untimed &&
      compareKnownOptimizationCosts(mode, rewrite.cost, incumbent.cost).kind === "less") ||
    hasLessCode(input, rewrite, incumbent)
  );
}

/**
 * Decide without the rewrites first, then let every rewrite that improves on that winner take
 * part. When the rewrites block each other or the winner, that winner stays; the choice never
 * falls back to a build that lost without them. Rewrites that `earlier` names are judged before
 * these in the same way, and one that was left out there stays out.
 */
function selectWithRewrites<Entry extends SelectionEntry>(
  input: WholeProgramSelectionInput<Entry>,
  rewrites: ReadonlySet<string>,
  earlier: ReadonlySet<string> = new Set(),
): WholeProgramSelection {
  const { feasible } = input;
  const ordinary = new Map([...feasible].filter(([id]) => !rewrites.has(id)));
  const alone = { ...input, optionalEntrants: new Set<string>(), lastEntrants: new Set<string>() };
  const incumbent = selectWholeProgram({
    ...alone,
    optionalEntrants: earlier,
    feasible: ordinary,
    evidence: input.evidence.filter(({ id }) => !rewrites.has(id)),
  });
  if (incumbent.kind !== "decided") return incumbent;
  const winner = incumbent.decision.selectedCandidateId;
  const best = { ...feasible.get(winner)!, id: winner };
  const lost = new Map(
    incumbent.decision.candidates
      .filter(({ id, feasibility: { kind } }) => earlier.has(id) && kind === "rejected")
      .map((row) => [row.id, row]),
  );
  const evidence = input.evidence.map((row) => lost.get(row.id) ?? row);
  const admitted = new Map(
    [...feasible].filter(
      ([id, entry]) =>
        !lost.has(id) && (!rewrites.has(id) || admitsRewrite(input, best, { ...entry, id })),
    ),
  );
  /** A build left out of the choice carries its reason, so the record can be decided again. */
  const refused = (row: SizeEvidenceCandidate): SizeEvidenceCandidate =>
    row.feasibility.kind === "rejected"
      ? row
      : Object.freeze({
          id: row.id,
          feasibility: Object.freeze({
            kind: "rejected" as const,
            reasons: [
              {
                kind: "unknownCost" as const,
                detail: admitted.has(row.id) ? REWRITE_CONFLICT : REWRITE_REFUSAL,
                sourceSites: [],
              },
            ],
          }),
        });
  // The full decision refreshes any route proof against its published baseline;
  // the admission proof above belongs only to the exact winner and rewrite.
  const outcome = selectWholeProgram({
    ...alone,
    feasible: new Map(admitted),
    evidence: evidence.map((row) =>
      rewrites.has(row.id) && !admitted.has(row.id) ? refused(row) : row,
    ),
  });
  if (outcome.kind === "decided" && rewrites.has(outcome.decision.selectedCandidateId))
    return outcome;
  const candidates = [
    ...incumbent.decision.candidates,
    ...evidence.filter(({ id }) => rewrites.has(id)).map(refused),
  ].sort((left, right) => byIdentity(left.id, right.id));
  return {
    ...incumbent,
    decision: Object.freeze({ ...incumbent.decision, candidates: Object.freeze(candidates) }),
  };
}

/**
 * Rank every feasible entrant once with the mode's own rule and record the decision.
 *
 * Rebuilds and images are ordinary entrants, so two of them that the rule cannot
 * order stay unresolved rather than being settled by discovery order, and an exact
 * tie goes to the smallest stable identity, whichever entrant that is; in `size` it
 * first goes to the build with less code. `balanced`
 * keeps its admission against the unoptimized build, including the route proof, and
 * publishes that build when nothing is admitted. Optional rewrites can only take
 * the place of the build that wins without them.
 *
 * @param input The closed frontier and the decision's fixed identities.
 * @returns The decision, or `incomplete` when a recorded entrant has no closed build.
 * @example const outcome = selectWholeProgram({ mode: "size", feasible, evidence, ...ids });
 */
export function selectWholeProgram<Entry extends SelectionEntry>(
  input: WholeProgramSelectionInput<Entry>,
): WholeProgramSelection {
  const { mode, feasible, evidence, directId, directFeasible, proveRoutes } = input;
  if (input.lastEntrants?.size)
    return selectWithRewrites(input, input.lastEntrants, input.optionalEntrants);
  if (input.optionalEntrants?.size) return selectWithRewrites(input, input.optionalEntrants);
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
  const rankedId = resolved
    ? selection.candidateId
    : mode === "balanced"
      ? baselineId
      : unresolvedFallback(mode, feasible, directId);
  if (rankedId === undefined) return { kind: "incomplete" };
  // This can only move the choice to a build with the very same cost vector.
  const chosenId = [...feasible.keys()]
    .sort(byIdentity)
    .reduce(
      (best, id) => (hasLessCode(input, feasible.get(id)!, feasible.get(best)!) ? id : best),
      rankedId,
    );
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
              !hasLessCode(input, chosen, value) &&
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

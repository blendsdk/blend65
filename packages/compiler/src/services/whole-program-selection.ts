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
import type { FasterPlace } from "./known-values-timing.js";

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
  /** A proof that this build is faster than the one it was made from. It says nothing about others. */
  readonly gain?: { readonly original: string; readonly faster: FasterPlace };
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

/**
 * The row of a closed build that is left out of the choice. In `size` it keeps the cost it was
 * judged by, so the choice can be made again from the record alone.
 * @param id Identity of the build.
 * @param cost Its cost.
 * @param detail Why it does not take part.
 * @returns The rejected row.
 * @example evidence[index] = leftOutRow(id, cost, REWRITE_REFUSAL);
 */
export function leftOutRow(
  id: string,
  cost: SizeCostVector,
  detail: string,
): SizeEvidenceCandidate {
  return Object.freeze({
    id,
    feasibility: Object.freeze({
      kind: "rejected" as const,
      reasons: [{ kind: "unknownCost" as const, detail, sourceSites: [] }],
      ...(cost.usedBytes === undefined ? {} : { vector: cost }),
    }),
  });
}

/** The reason recorded for the best build of a second search that is not published. */
export const SECOND_SEARCH_REFUSAL =
  "Not shown to be better than the build that another search of the program found";

/**
 * Add the best build of a second search to the decision of the search that is published. Both
 * searches can choose the same recipe, so the added row says in its name which search it is from.
 * @param decision Decision of the published search.
 * @param lost Decision of the other search.
 * @param search Name of the other search.
 * @returns The decision with that row in its place.
 * @example const decision = withLostSearch(published, other, "without-loop-addresses");
 */
export function withLostSearch(
  decision: SizeEvidenceDecision,
  lost: SizeEvidenceDecision,
  search: string,
): SizeEvidenceDecision {
  const best = lost.candidates.find(({ id }) => id === lost.selectedCandidateId)?.feasibility;
  if (best?.kind !== "feasible") return decision;
  const row = leftOutRow(
    `${lost.selectedCandidateId}:${search}`,
    best.vector,
    SECOND_SEARCH_REFUSAL,
  );
  const candidates = [...decision.candidates, row].sort((a, b) => byIdentity(a.id, b.id));
  return Object.freeze({ ...decision, candidates: Object.freeze(candidates) });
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
    untimed && compareKnownOptimizationCosts(mode, rewrite.cost, incumbent.cost).kind === "less"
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
  const incumbent = selectByRule({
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
      : leftOutRow(
          row.id,
          row.feasibility.vector,
          admitted.has(row.id) ? REWRITE_CONFLICT : REWRITE_REFUSAL,
        );
  // The full decision refreshes any route proof against its published baseline;
  // the admission proof above belongs only to the exact winner and rewrite.
  const outcome = selectByRule({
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
 * In `speed`, let a build with a proved gain on its original take the original's place, when that
 * original wins and both cost vectors are equal, with the same times unknown. A build that was
 * left out for any other reason than that nothing showed it to be better stays out.
 *
 * The order stays total. Among equal vectors every such build comes directly before its original,
 * and several of one original go by identity. A third build is only ever compared with the
 * original: nothing was proved against that one. One step is enough, because no such build is made
 * from another one.
 */
function withProvedGain<Entry extends SelectionEntry>(
  { mode, feasible, startupGuard }: WholeProgramSelectionInput<Entry>,
  outcome: WholeProgramSelection,
): WholeProgramSelection {
  if (mode !== "speed" || outcome.kind !== "decided") return outcome;
  const { decision } = outcome;
  const originalCandidateId = decision.selectedCandidateId;
  const original = feasible.get(originalCandidateId)!;
  const refused = startupGuard?.(original);
  const open = new Set(
    decision.candidates.flatMap(({ id, feasibility }) =>
      feasibility.kind === "feasible" ||
      feasibility.reasons.every(({ detail }) => detail === REWRITE_REFUSAL)
        ? id
        : [],
    ),
  );
  const [first] = [...feasible]
    .filter(
      ([id, entry]) =>
        entry.gain?.original === originalCandidateId &&
        open.has(id) &&
        isDeepStrictEqual(entry.cost, original.cost) &&
        refused?.(entry) !== true,
    )
    .sort(([left], [right]) => byIdentity(left, right));
  if (first === undefined) return outcome;
  const [imageCandidateId, { cost, gain }] = first;
  const feasibility = Object.freeze({ kind: "feasible" as const, vector: cost });
  const candidates = decision.candidates.map((row) =>
    row.id === imageCandidateId ? Object.freeze({ id: imageCandidateId, feasibility }) : row,
  );
  return {
    ...outcome,
    decision: Object.freeze({
      ...decision,
      selectedCandidateId: imageCandidateId,
      candidates: Object.freeze(candidates),
      provedGain: Object.freeze({ originalCandidateId, imageCandidateId, faster: gain!.faster }),
    }),
  };
}

/**
 * Rank every feasible entrant once with the mode's own rule and record the decision.
 *
 * Rebuilds and images are ordinary entrants, so two of them that the rule cannot
 * order stay unresolved rather than being settled by discovery order, and an exact
 * tie goes to the smallest stable identity, whichever entrant that is. `balanced`
 * keeps its admission against the unoptimized build, including the route proof, and
 * publishes that build when nothing is admitted. Optional rewrites can only take
 * the place of the build that wins without them. Last of all, in `speed`, a build proved faster
 * than the winner it was made from takes its place.
 *
 * @param input The closed frontier and the decision's fixed identities.
 * @returns The decision, or `incomplete` when a recorded entrant has no closed build.
 * @example const outcome = selectWholeProgram({ mode: "size", feasible, evidence, ...ids });
 */
export function selectWholeProgram<Entry extends SelectionEntry>(
  input: WholeProgramSelectionInput<Entry>,
): WholeProgramSelection {
  return withProvedGain(input, selectByRule(input));
}

/** The decision by the mode's own rule alone. */
function selectByRule<Entry extends SelectionEntry>(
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

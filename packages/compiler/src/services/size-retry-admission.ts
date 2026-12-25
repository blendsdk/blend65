import { compareOptimizationCosts } from "../machine/optimization-cost.js";
import type { SizeCostVector, SizeEvidenceCandidate } from "./evidence.js";
import { retryOf } from "./size-selection.js";

/**
 * How builds that kept private values apart take part in the decision.
 *
 * Such a build exists only because the first build of its recipe was refused. Without it the
 * compiler would have published something else, and that must never get worse because the extra
 * build is there. Three rules see to that: the canonical program still competes, the extra
 * build is never the one others are measured against, and it steps back where it would leave a
 * decision open that is settled without it.
 */

/** Optimization modes that decide between builds. */
type Mode = "balanced" | "speed" | "size";

/** A closed build with its cost. */
interface Build {
  readonly cost: SizeCostVector;
}

/** The refusal of a build that would leave the decision open. */
export const OPEN_DECISION_REFUSAL =
  "Cost cannot be compared with that of a build which needed no second attempt";

/** Whether a build closed only after private values were kept apart. */
const isSeparate = (id: string) => retryOf({ id }) === "separate-reference";

/**
 * The optimized builds that would be there without keeping private values apart. When there is
 * none, the canonical program would have been published, so it has to compete. When there is
 * one, it is what the others are measured against: an undecided comparison falls back to that.
 * @param feasible Every closed build.
 * @param directId Identity of the unoptimized build.
 * @returns Those builds with their identities, in the given order.
 * @example if (firstAttempts(feasible, directId).length === 0) enterCanonicalFallback();
 */
export function firstAttempts<Entry extends Build>(
  feasible: ReadonlyMap<string, Entry>,
  directId: string,
): [string, Entry][] {
  return [...feasible].filter(([id]) => id !== directId && !isSeparate(id));
}

/**
 * Whether a build's cycles are known on every path where another build's are. In `speed` an
 * unmeasured build cannot show that it is faster than a measured one.
 * @param mode The mode that decides.
 * @param base Cost of the build it would replace.
 * @param candidate Cost of the build itself.
 * @returns False only in `speed`, for a path measured in `base` but not in `candidate`.
 * @example cyclesMeasured("speed", published.cost, retried.cost);
 */
export function cyclesMeasured(
  mode: Mode,
  base: SizeCostVector,
  candidate: SizeCostVector,
): boolean {
  if (mode !== "speed") return true;
  return candidate.pathCycles.every(
    ({ pathId, cycles }) =>
      cycles.kind !== "unknown" ||
      base.pathCycles.every((path) => path.pathId !== pathId || path.cycles.kind === "unknown"),
  );
}

/**
 * Whether a retried build could step back although its recipe needs no second attempt while
 * records and arrays keep their wider lives. A shorter life can give a private value the byte
 * of a record, and only then is the first build refused. When the cycles of the retried build
 * are unknown, `speed` would prefer the canonical program to it, which can be larger and slower
 * than that first build. So the recipe is built with the wider lives as well.
 * @param mode The mode that decides.
 * @param plan Recipe of the closed build, with the mark of a retry.
 * @param cost Its cost.
 * @returns True when the recipe should be built with the wider lives too.
 * @example if (needsOwnAttempt("speed", plan, cost)) close({ ...input, optimizationFacts: wider });
 */
export function needsOwnAttempt(
  mode: Mode,
  { id }: { readonly id: string },
  cost: SizeCostVector,
): boolean {
  return (
    mode === "speed" &&
    isSeparate(id) &&
    cost.pathCycles.some(({ cycles }) => cycles.kind === "unknown")
  );
}

/**
 * Whether a retried build may compete with one that needed no second attempt. In `speed` there
 * are two ways to have unknown cycles:
 *
 * - Only the retried build has them: it may not compete, because nothing shows it is faster.
 * - Both have them: cycles decide nothing, and the mode goes by resources before bytes. A
 *   retried build could then win on memory and be larger without being faster, so it competes
 *   only when it is not larger.
 */
function mayCompete(mode: Mode, retried: SizeCostVector, other: SizeCostVector): boolean {
  if (compareOptimizationCosts(mode, retried, other).kind !== "incomparable") return true;
  return (
    mode === "speed" &&
    cyclesMeasured(mode, other, retried) &&
    other.pathCycles.some(({ cycles }) => cycles.kind === "unknown") &&
    retried.programBytes <= other.programBytes
  );
}

/**
 * Refuse every build that closed only after private values were kept apart and whose cost
 * cannot be compared with that of an ordinary one. One such pair is enough to leave the whole
 * decision open, and a worse fallback would be published instead of the ordinary winner.
 * @param mode The mode that decides.
 * @param directId Identity of the unoptimized build, which the mode's own rule admits against.
 * @param feasible Every closed build; the refused ones are removed.
 * @param evidence Decision rows in step with `feasible`; a refused build's row says why.
 * @example refuseOpenRetries(mode, directId, feasible, evidenceCandidates);
 */
export function refuseOpenRetries(
  mode: Mode,
  directId: string,
  feasible: Map<string, Build>,
  evidence: SizeEvidenceCandidate[],
): void {
  const own = firstAttempts(feasible, directId);
  for (const [id, { cost }] of [...feasible]) {
    if (!isSeparate(id) || own.every(([, other]) => mayCompete(mode, cost, other.cost))) continue;
    feasible.delete(id);
    evidence[evidence.findIndex((row) => row.id === id)] = Object.freeze({
      id,
      feasibility: Object.freeze({
        kind: "rejected" as const,
        reasons: [{ kind: "unknownCost" as const, detail: OPEN_DECISION_REFUSAL, sourceSites: [] }],
      }),
    });
  }
}

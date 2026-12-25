import type { MachineSourceFacts } from "../machine/machine-types.js";
import type { SourceSpan } from "../project/types.js";
import type { ConstantFillLoop } from "../semantic/constant-fill-loops.js";
import type { SizeCostVector } from "./evidence.js";

/** The part of a candidate construction a fill attempt changes. */
interface FillCandidateInput {
  readonly plan: { readonly id: string; readonly sourceFacts: MachineSourceFacts };
}

/** The part of a candidate result a fill attempt reads. */
type FillCandidateResult =
  | { readonly kind: "complete" | "failure" }
  | { readonly kind: "rejected"; readonly reason: string; readonly source: SourceSpan | null };

/** Refusal of a `speed` fill candidate whose cycles are not measured. */
export const FILL_UNMEASURED_CYCLES_REFUSAL =
  "A fill's cycles are not measured, and the build it extends has known cycles";

/**
 * Whether a closed fill candidate may enter selection. In `speed`, a fill
 * whose cycles on some path are unknown must not take the place of the build
 * it extends where that build's cycles on the path are known: the unknown
 * cost could hide a slower program. Every other mode compares sizes first.
 * @param mode The optimization mode being selected.
 * @param base Cost of the build the fills were added to.
 * @param filled Cost of the fill candidate.
 * @returns Whether the fill candidate may compete.
 * @example fillCandidateMeasured("speed", base.cost, filled.value.cost)
 */
export function fillCandidateMeasured(
  mode: "none" | "balanced" | "speed" | "size",
  base: SizeCostVector,
  filled: SizeCostVector,
): boolean {
  if (mode !== "speed") return true;
  return filled.pathCycles.every(
    ({ pathId, cycles }) =>
      cycles.kind !== "unknown" ||
      base.pathCycles.every((path) => path.pathId !== pathId || path.cycles.kind === "unknown"),
  );
}

/**
 * The fill candidate result selection records: the result itself, or in
 * `speed` a refusal when {@link fillCandidateMeasured} keeps it out.
 * @param mode The optimization mode being selected.
 * @param base Cost of the build the fills were added to.
 * @param filled The closed fill candidate's result.
 * @returns What selection records for the candidate.
 * @example recordCandidate(gateFillCandidate(mode, base.cost, filled));
 */
export function gateFillCandidate<
  Plan,
  Result extends
    | {
        readonly kind: "complete";
        readonly value: { readonly plan: Plan; readonly cost: SizeCostVector };
      }
    | { readonly kind: "rejected" },
>(
  mode: "none" | "balanced" | "speed" | "size",
  base: SizeCostVector,
  filled: Result,
):
  | Result
  | {
      readonly kind: "rejected";
      readonly plan: Plan;
      readonly rejectionKind: "unknownCost";
      readonly reason: string;
      readonly source: null;
      readonly objectId: null;
    } {
  if (filled.kind !== "complete" || fillCandidateMeasured(mode, base, filled.value.cost))
    return filled;
  return Object.freeze({
    kind: "rejected" as const,
    plan: filled.value.plan,
    rejectionKind: "unknownCost" as const,
    reason: FILL_UNMEASURED_CYCLES_REFUSAL,
    source: null,
    objectId: null,
  });
}

/** Most builds one fill candidate may take; each refusal leaves out one fill. */
export const MAX_FILL_ATTEMPTS = 8;

/** Whether `inner` lies inside `outer` in the same source. */
function within(inner: SourceSpan, outer: SourceSpan): boolean {
  return inner.sourceId === outer.sourceId && inner.start >= outer.start && inner.end <= outer.end;
}

/**
 * The fill a refusal names: the one whose store it points at, or else the
 * one whose loop contains the refused source.
 */
function refusedFill(
  fills: readonly ConstantFillLoop[],
  source: SourceSpan | null,
): ConstantFillLoop | undefined {
  if (source === null) return undefined;
  const exact = fills.find(({ store }) => within(source, store.span) && within(store.span, source));
  if (exact !== undefined) return exact;
  return fills.find(({ loop, store }) => {
    const spans = [
      loop.initialization.span,
      loop.comparison.span,
      store.span,
      loop.updateStore.span,
    ];
    const sourceId = spans[0]!.sourceId;
    if (spans.some((span) => span.sourceId !== sourceId)) return false;
    const whole = {
      ...spans[0]!,
      start: Math.min(...spans.map(({ start }) => start)),
      end: Math.max(...spans.map(({ end }) => end)),
    };
    return within(source, whole);
  });
}

/**
 * Build the fill candidate on top of `base`, refusing fills one loop at a
 * time. When the candidate is refused for a fill it names, that fill is left
 * out and the other fills stay. A refusal that names no fill drops the last
 * remaining fill in source order. Each step is
 * deterministic, and at most {@link MAX_FILL_ATTEMPTS} builds are made.
 * @param base Construction of the candidate the fills are added to.
 * @param fills Recognized fills in source order.
 * @param close Builds and checks one candidate.
 * @param cancelled Whether the build has been cancelled.
 * @returns The accepted candidate, the last refusal, a terminal failure, or `"cancelled"`.
 * @example const filled = closeFillCandidate(baseInput, fills, closeSizeCandidate, () => false);
 */
export function closeFillCandidate<
  Input extends FillCandidateInput,
  Result extends FillCandidateResult,
>(
  base: Input,
  fills: readonly ConstantFillLoop[],
  close: (input: Input) => Result,
  cancelled: () => boolean,
): Result | "cancelled" {
  let active = [...fills];
  let last: Result | undefined;
  for (let attempt = 0; attempt < MAX_FILL_ATTEMPTS && active.length > 0; attempt += 1) {
    if (cancelled()) return "cancelled";
    last = close({
      ...base,
      plan: Object.freeze({
        ...base.plan,
        id: `${base.plan.id}:fill`,
        sourceFacts: Object.freeze({
          ...base.plan.sourceFacts,
          constantFills: Object.freeze([...active]),
        }),
      }),
    });
    const refusal: FillCandidateResult = last;
    if (refusal.kind !== "rejected") return last;
    const named = refusedFill(active, refusal.source);
    active = named === undefined ? active.slice(0, -1) : active.filter((fill) => fill !== named);
  }
  return last!;
}

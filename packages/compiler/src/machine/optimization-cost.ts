import type { RouteAdmissionProof, RouteAdmissionProver, RouteProofRecord } from "./route-proof.js";

/** Exact, bounded, symbolic or honestly unavailable cycle term. */
export type OptimizationCycleMeasurement =
  | { readonly kind: "exact"; readonly value: number }
  | { readonly kind: "range"; readonly minimum: number; readonly maximum: number }
  | {
      readonly kind: "symbolic";
      readonly expression: string;
      readonly variables: readonly {
        readonly name: string;
        readonly minimum: number;
        readonly maximum: number;
      }[];
    }
  | { readonly kind: "unknown" };

/** Complete B/R/T vector used by all modes. */
export interface OptimizationCostVector {
  readonly programBytes: number;
  /** Loaded bytes that are not padding, where `size` chooses between finished builds. */
  readonly usedBytes?: number;
  readonly pathCycles: readonly {
    readonly pathId: string;
    readonly cycles: OptimizationCycleMeasurement;
  }[];
  readonly resources: readonly {
    readonly kind: "standard";
    readonly id: "zeroPage" | "residentRam" | "hardwareStack" | "scratch";
    readonly value: number;
  }[];
}

/** One stable candidate identity and its closed vector. */
export interface OptimizationCandidate {
  readonly id: string;
  readonly cost: OptimizationCostVector;
}

/** One comparison result; no hidden weights or guessed frequency. */
export type CostComparison =
  | { readonly kind: "less" }
  | { readonly kind: "equal" }
  | { readonly kind: "greater" }
  | { readonly kind: "incomparable"; readonly components: readonly string[] };

/** Selection result for size, speed or balanced. */
export type OptimizationSelection =
  | {
      readonly kind: "selected";
      readonly candidateId: string;
      readonly tieBreak: "none" | "stableId";
      readonly incomparableComponents: readonly string[];
      /** Present only when this winner required the relative route proof for admission. */
      readonly routeProof?: RouteProofRecord;
    }
  | { readonly kind: "none"; readonly incomparableComponents: readonly string[] };

type Mode = "size" | "speed" | "balanced";
type ResourceId = OptimizationCostVector["resources"][number]["id"];

const RESOURCE_ORDER: readonly ResourceId[] = [
  "zeroPage",
  "residentRam",
  "hardwareStack",
  "scratch",
];

/** Return the comparable numeric bounds of one measurement, or null when unknown. */
function bounds(
  measurement: OptimizationCycleMeasurement,
): { readonly minimum: number; readonly maximum: number } | null {
  if (measurement.kind === "exact")
    return { minimum: measurement.value, maximum: measurement.value };
  if (measurement.kind === "range")
    return { minimum: measurement.minimum, maximum: measurement.maximum };
  if (measurement.kind === "symbolic") {
    if (measurement.variables.length === 0) return null;
    return {
      minimum: Math.min(...measurement.variables.map(({ minimum }) => minimum)),
      maximum: Math.max(...measurement.variables.map(({ maximum }) => maximum)),
    };
  }
  return null;
}

/** A symbolic measurement is identical only on the same variable domain. */
function sameFormula(
  left: OptimizationCycleMeasurement,
  right: OptimizationCycleMeasurement,
): boolean {
  return (
    left.kind === "symbolic" &&
    right.kind === "symbolic" &&
    left.expression === right.expression &&
    JSON.stringify(left.variables) === JSON.stringify(right.variables)
  );
}

/**
 * Rank endpoint costs without inventing route frequencies. Endpoint dominance
 * is a preference, not proof that corresponding source routes cannot regress.
 * Admission against the direct baseline uses a separate route-safety check.
 */
function compareMeasurement(
  left: OptimizationCycleMeasurement,
  right: OptimizationCycleMeasurement,
): number | null {
  if (left.kind === "unknown" || right.kind === "unknown") return null;
  if (sameFormula(left, right)) return 0;
  const leftBounds = bounds(left);
  const rightBounds = bounds(right);
  if (leftBounds === null || rightBounds === null) return null;
  if (leftBounds.maximum < rightBounds.minimum) return -1;
  if (leftBounds.minimum > rightBounds.maximum) return 1;
  if (
    leftBounds.minimum === leftBounds.maximum &&
    rightBounds.minimum === rightBounds.maximum &&
    leftBounds.minimum === rightBounds.minimum
  )
    return 0;
  const leftNoWorse =
    leftBounds.minimum <= rightBounds.minimum && leftBounds.maximum <= rightBounds.maximum;
  const rightNoWorse =
    rightBounds.minimum <= leftBounds.minimum && rightBounds.maximum <= leftBounds.maximum;
  if (leftNoWorse && rightNoWorse) return 0;
  if (leftNoWorse) return -1;
  if (rightNoWorse) return 1;
  return null;
}

/**
 * Compare path-cycle vectors after checking that both cover the same semantic paths.
 *
 * With `comparableOnly` (the speed rule), a path unknown on both sides is not
 * comparable and leaves the vector: it is neither a win nor a loss for either side.
 * When no path is left at all, the pair has no timing evidence and stays
 * incomparable; a resource or byte difference never stands in for speed. A path
 * unknown on one side only still blocks the comparison, because the unmeasured
 * side may be slower. Without the option, any unknown path blocks the comparison.
 */
function compareCycles(
  left: OptimizationCostVector,
  right: OptimizationCostVector,
  comparableOnly = false,
): CostComparison {
  const leftPaths = new Map(left.pathCycles.map(({ pathId, cycles }) => [pathId, cycles]));
  const rightPaths = new Map(right.pathCycles.map(({ pathId, cycles }) => [pathId, cycles]));
  if (
    leftPaths.size !== left.pathCycles.length ||
    rightPaths.size !== right.pathCycles.length ||
    leftPaths.size !== rightPaths.size ||
    [...leftPaths.keys()].some((pathId) => !rightPaths.has(pathId))
  ) {
    const ids = [...new Set([...leftPaths.keys(), ...rightPaths.keys()])].sort();
    return { kind: "incomparable", components: ids.map((pathId) => `T:${pathId}`) };
  }
  if (comparableOnly) {
    const unmeasuredOnBoth = [...leftPaths.keys()]
      .filter(
        (id) => leftPaths.get(id)!.kind === "unknown" && rightPaths.get(id)!.kind === "unknown",
      )
      .sort();
    for (const id of unmeasuredOnBoth) {
      leftPaths.delete(id);
      rightPaths.delete(id);
    }
    if (leftPaths.size === 0 && unmeasuredOnBoth.length > 0)
      return { kind: "incomparable", components: unmeasuredOnBoth.map((pathId) => `T:${pathId}`) };
  }
  // A known difference on one path cannot decide while another path is
  // unmeasured: the unmeasured one may have become slower.
  const unmeasured = [...leftPaths.keys()]
    .filter((id) => leftPaths.get(id)!.kind === "unknown" || rightPaths.get(id)!.kind === "unknown")
    .sort();
  if (unmeasured.length > 0)
    return { kind: "incomparable", components: unmeasured.map((pathId) => `T:${pathId}`) };
  // The cycle vector is worst-to-best, independent of declaration order.
  const ordered = (paths: Map<string, OptimizationCycleMeasurement>) =>
    [...paths.entries()].sort(([leftId, leftCycles], [rightId, rightCycles]) => {
      const leftBound = bounds(leftCycles);
      const rightBound = bounds(rightCycles);
      if (leftBound === null || rightBound === null) return leftId.localeCompare(rightId);
      return rightBound.maximum - leftBound.maximum || leftId.localeCompare(rightId);
    });
  const leftOrdered = ordered(leftPaths);
  const rightOrdered = ordered(rightPaths);
  const incomparable: string[] = [];
  for (let index = 0; index < leftOrdered.length; index += 1) {
    const [pathId, leftCycles] = leftOrdered[index]!;
    const [, rightCycles] = rightOrdered[index]!;
    const compared = compareMeasurement(leftCycles, rightCycles);
    if (compared === null) incomparable.push(`T:${pathId}`);
    else if (compared !== 0) return compared < 0 ? { kind: "less" } : { kind: "greater" };
  }
  return incomparable.length > 0
    ? { kind: "incomparable", components: incomparable }
    : { kind: "equal" };
}

/** Return resources in the fixed comparison order, rejecting a different set. */
function resourceValues(cost: OptimizationCostVector): ReadonlyMap<ResourceId, number> | null {
  const values = new Map<ResourceId, number>();
  for (const resource of cost.resources) {
    if (values.has(resource.id)) return null;
    values.set(resource.id, resource.value);
  }
  return values.size === RESOURCE_ORDER.length && RESOURCE_ORDER.every((id) => values.has(id))
    ? values
    : null;
}

/** Compare the fixed resource vector. */
function compareResources(
  left: OptimizationCostVector,
  right: OptimizationCostVector,
): CostComparison {
  const leftValues = resourceValues(left);
  const rightValues = resourceValues(right);
  if (leftValues === null || rightValues === null)
    return {
      kind: "incomparable",
      components: RESOURCE_ORDER.map((id) => `R:${id}`),
    };
  for (const id of RESOURCE_ORDER) {
    const leftValue = leftValues.get(id)!;
    const rightValue = rightValues.get(id)!;
    if (leftValue < rightValue) return { kind: "less" };
    if (leftValue > rightValue) return { kind: "greater" };
  }
  return { kind: "equal" };
}

/**
 * Compare what two builds load, as `size` does before anything else: the file, and between two
 * files of the same length the part that is not padding. Data at a fixed or aligned address keeps
 * a file as long as it was when the code in front of it shrinks, so the length alone hides that.
 */
function loadedDifference(left: OptimizationCostVector, right: OptimizationCostVector): number {
  const file = left.programBytes - right.programBytes;
  if (file !== 0 || left.usedBytes === undefined || right.usedBytes === undefined) return file;
  return left.usedBytes - right.usedBytes;
}

/**
 * Compare only fully known byte/resource keys in the selected mode's own order.
 * This is a fallback preference, never a comparison or resolution of unknown timing.
 * @param mode Size uses loaded bytes then resources; speed uses resources then file bytes.
 * @param left One feasible entrant's closed vector.
 * @param right Another eligible entrant's closed vector.
 * @returns Their known-key order, or refusal for an incomplete resource vector.
 */
export function compareKnownOptimizationCosts(
  mode: "size" | "speed",
  left: OptimizationCostVector,
  right: OptimizationCostVector,
): CostComparison {
  const ordered = (difference: number): CostComparison => ({
    kind: difference < 0 ? "less" : difference > 0 ? "greater" : "equal",
  });
  if (mode === "size") {
    const loaded = ordered(loadedDifference(left, right));
    return loaded.kind === "equal" ? compareResources(left, right) : loaded;
  }
  const resources = compareResources(left, right);
  return resources.kind === "equal" ? ordered(left.programBytes - right.programBytes) : resources;
}

/** Compare one complete vector under the selected mode's exact order. */
export function compareOptimizationCosts(
  mode: Mode,
  left: OptimizationCostVector,
  right: OptimizationCostVector,
): CostComparison {
  if (mode === "balanced") return compareBalanced(left, right);
  if (mode === "size") {
    const known = compareKnownOptimizationCosts(mode, left, right);
    if (known.kind !== "equal") return known;
    return compareCycles(left, right);
  }
  const cycles = compareCycles(left, right, true);
  if (cycles.kind !== "equal") return cycles;
  return compareKnownOptimizationCosts(mode, left, right);
}

/** Balanced compares each named path in place: a cheaper main cannot pay for a slower IRQ. */
function compareBalanced(
  left: OptimizationCostVector,
  right: OptimizationCostVector,
): CostComparison {
  const differences: string[] = [];
  const unproved: string[] = [];
  let better = false;
  let worse = false;
  // An unproved comparison blocks dominance in both directions, including exact ties.
  function record(component: string, order: number | null): void {
    if (order === 0) return;
    if (order === null) {
      unproved.push(component);
      return;
    }
    differences.push(component);
    better ||= order < 0;
    worse ||= order > 0;
  }
  record("B", left.programBytes - right.programBytes);
  const leftResources = resourceValues(left);
  const rightResources = resourceValues(right);
  for (const id of RESOURCE_ORDER) {
    record(
      `R:${id}`,
      leftResources && rightResources ? leftResources.get(id)! - rightResources.get(id)! : null,
    );
  }
  const leftPaths = new Map(left.pathCycles.map(({ pathId, cycles }) => [pathId, cycles]));
  const rightPaths = new Map(right.pathCycles.map(({ pathId, cycles }) => [pathId, cycles]));
  const unique =
    leftPaths.size === left.pathCycles.length && rightPaths.size === right.pathCycles.length;
  for (const id of new Set([...leftPaths.keys(), ...rightPaths.keys()])) {
    const leftCycles = leftPaths.get(id);
    const rightCycles = rightPaths.get(id);
    // Symbol domains do not bound the value of an arbitrary expression over them.
    if (!unique || !leftCycles || !rightCycles) {
      record(`T:${id}`, null);
    } else if (leftCycles.kind === "symbolic" || rightCycles.kind === "symbolic") {
      record(`T:${id}`, sameFormula(leftCycles, rightCycles) ? 0 : null);
    } else {
      record(`T:${id}`, compareMeasurement(leftCycles, rightCycles));
    }
  }
  // When all known differences favor one side, only the missing proof
  // blocks selection. Opposing improvements are a separate real tradeoff.
  if (better && worse) unproved.push(...differences);
  if (unproved.length > 0) return { kind: "incomparable", components: unproved.sort() };
  if (better) return { kind: "less" };
  if (worse) return { kind: "greater" };
  return { kind: "equal" };
}

/** Directional safety is independent of strict improvement and of a complete tie. */
interface AdmissionRelation {
  /** The left component cannot regress against the right on any represented route. */
  readonly leftSafe: boolean;
  /** The reverse route-safety claim, used to prove the baseline already best. */
  readonly rightSafe: boolean;
  /** A safe left component also has a strictly smaller worst-case cost. */
  readonly leftStrict: boolean;
  /** A safe right component also has a strictly smaller worst-case cost. */
  readonly rightStrict: boolean;
  /** Exact equality or the identical symbolic formula over identical domains. */
  readonly equal: boolean;
}

/** Missing proof cannot establish either direction or a tie. */
const UNPROVED_ADMISSION: AdmissionRelation = {
  leftSafe: false,
  rightSafe: false,
  leftStrict: false,
  rightStrict: false,
  equal: false,
};

/** A touching endpoint can prove safety without proving strict improvement or equality. */
function routeAdmission(
  left: OptimizationCycleMeasurement,
  right: OptimizationCycleMeasurement,
): AdmissionRelation {
  if (sameFormula(left, right))
    return { leftSafe: true, rightSafe: true, leftStrict: false, rightStrict: false, equal: true };
  // Variable domains do not bound an arbitrary expression over those variables.
  if (left.kind === "symbolic" || right.kind === "symbolic") return UNPROVED_ADMISSION;
  const a = bounds(left);
  const b = bounds(right);
  if (!a || !b) return UNPROVED_ADMISSION;
  const leftSafe = a.maximum <= b.minimum;
  const rightSafe = b.maximum <= a.minimum;
  return {
    leftSafe,
    rightSafe,
    leftStrict: leftSafe && a.maximum < b.maximum,
    rightStrict: rightSafe && b.maximum < a.maximum,
    equal: left.kind === "exact" && right.kind === "exact" && left.value === right.value,
  };
}

/**
 * Check every named component against the direct baseline before frontier
 * ranking. A byte saving cannot pay for an unproved source route. Safety and
 * strict improvement stay separate: exact nine beats a baseline range [9,10],
 * while [8,9] against exact nine needs another component to improve strictly.
 * Keeping the baseline only requires proving it no worse, not a strict win.
 */
function compareBaselineAdmission(
  left: OptimizationCostVector,
  right: OptimizationCostVector,
  routeProof?: RouteProofRecord,
): CostComparison {
  const rows: (AdmissionRelation & { readonly id: string })[] = [];
  /** Missing resources provide no comparison; ordinary scalar values compare in both directions. */
  const scalar = (id: string, a: number | undefined, b: number | undefined): void => {
    rows.push(
      a === undefined || b === undefined
        ? { id, ...UNPROVED_ADMISSION }
        : {
            id,
            leftSafe: a <= b,
            rightSafe: b <= a,
            leftStrict: a < b,
            rightStrict: b < a,
            equal: a === b,
          },
    );
  };
  scalar("B", left.programBytes, right.programBytes);
  const leftResources = resourceValues(left);
  const rightResources = resourceValues(right);
  for (const id of RESOURCE_ORDER)
    scalar(`R:${id}`, leftResources?.get(id), rightResources?.get(id));
  const leftPaths = new Map(left.pathCycles.map(({ pathId, cycles }) => [pathId, cycles]));
  const rightPaths = new Map(right.pathCycles.map(({ pathId, cycles }) => [pathId, cycles]));
  const unique =
    leftPaths.size === left.pathCycles.length && rightPaths.size === right.pathCycles.length;
  const routePaths = new Map(routeProof?.paths.map((path) => [path.pathId, path]));
  for (const id of new Set([...leftPaths.keys(), ...rightPaths.keys()])) {
    const a = leftPaths.get(id);
    const b = rightPaths.get(id);
    let relation = unique && a && b ? routeAdmission(a, b) : UNPROVED_ADMISSION;
    const path = routePaths.get(id);
    if (!relation.leftSafe && path && a && b) {
      const aMaximum = a.kind === "exact" ? a.value : a.kind === "range" ? a.maximum : undefined;
      const bMaximum = b.kind === "exact" ? b.value : b.kind === "range" ? b.maximum : undefined;
      relation = {
        leftSafe: true,
        rightSafe: false,
        leftStrict:
          path.maxDelta < 0 ||
          (aMaximum !== undefined && bMaximum !== undefined && aMaximum < bMaximum),
        rightStrict: false,
        equal: false,
      };
    }
    rows.push({
      id: `T:${id}`,
      ...relation,
    });
  }
  if (rows.every((row) => row.leftSafe) && rows.some((row) => row.leftStrict))
    return { kind: "less" };
  if (rows.every((row) => row.rightSafe) && !rows.every((row) => row.equal))
    return { kind: "greater" };
  if (rows.every((row) => row.equal)) return { kind: "equal" };
  const missing = rows.filter((row) => !row.leftSafe && !row.rightSafe);
  const directional = rows.filter((row) => !row.equal);
  const opposed = rows.some((row) => row.leftStrict) && rows.some((row) => row.rightStrict);
  // A real tradeoff names both sides. Otherwise report only missing proof,
  // or the one-way bounds that cannot establish a strict winner or a full tie.
  return {
    kind: "incomparable",
    components: (opposed ? directional : missing.length ? missing : directional)
      .map((row) => row.id)
      .sort(),
  };
}

/**
 * Keep relative timing attached to its exact candidate pair and complete path set.
 * The service owns the machine proof; this boundary rejects incomplete numeric
 * claims rather than letting a byte win hide a missing or positive path.
 */
function admittedRouteRecord(
  candidate: OptimizationCandidate,
  baseline: OptimizationCandidate,
  proof: RouteAdmissionProof | undefined,
): RouteProofRecord | undefined {
  if (
    !proof ||
    proof.record.inputModel !== "per-input-value" ||
    proof.baselineCandidateId !== baseline.id ||
    proof.candidateId !== candidate.id
  )
    return undefined;
  const before = new Map(baseline.cost.pathCycles.map((path) => [path.pathId, path.cycles]));
  const after = new Map(candidate.cost.pathCycles.map((path) => [path.pathId, path.cycles]));
  const paths = new Map(proof.record.paths.map((path) => [path.pathId, path]));
  if (
    before.size !== baseline.cost.pathCycles.length ||
    after.size !== candidate.cost.pathCycles.length ||
    paths.size !== proof.record.paths.length ||
    !before.size ||
    before.size !== after.size ||
    before.size !== paths.size
  )
    return undefined;
  for (const [id, cycles] of before) {
    const other = after.get(id);
    const path = paths.get(id);
    if (
      !other ||
      !path ||
      cycles.kind === "unknown" ||
      other.kind === "unknown" ||
      !Number.isSafeInteger(path.maxDelta) ||
      path.maxDelta > 0 ||
      !path.leaves.length
    )
      return undefined;
    let sum = 0;
    for (const leaf of path.leaves) {
      if (
        !["exact", "matched", "opaque"].includes(leaf.kind) ||
        !Number.isSafeInteger(leaf.delta) ||
        !leaf.sourceSites.length ||
        leaf.sourceSites.some(
          (site) =>
            !site.path ||
            !Number.isSafeInteger(site.startByte) ||
            !Number.isSafeInteger(site.endByte) ||
            site.startByte < 0 ||
            site.endByte < site.startByte,
        )
      )
        return undefined;
      sum += leaf.delta;
      if (!Number.isSafeInteger(sum)) return undefined;
    }
    if (sum !== path.maxDelta) return undefined;
  }
  return proof.record;
}

/**
 * Select among all feasible entries when the direct baseline is infeasible.
 *
 * No arbitrary feasible surrogate may exclude a competitor. Keep exactly those
 * entries no peer strictly improves on, then report conflicts among survivors.
 * Complete ties use stable identity, without requiring an improvement over an
 * unavailable baseline.
 * @param all Every feasible candidate, with no privileged surrogate.
 * @returns A complete-vector winner, or the surviving conflict components.
 * @example const result = selectFeasibleBalancedCandidate(feasible);
 */
export function selectFeasibleBalancedCandidate(
  all: readonly OptimizationCandidate[],
): OptimizationSelection {
  if (all.length === 0) return { kind: "none", incomparableComponents: [] };
  const frontier: OptimizationCandidate[] = [];
  const unknown: OptimizationCandidate[] = [];
  // Strict dominance is transitive, so discarded recipes need no further
  // comparisons. Unknowns cannot dominate or be dominated; set them aside.
  next: for (const candidate of all) {
    if (candidate.cost.pathCycles.some(({ cycles }) => cycles.kind === "unknown")) {
      unknown.push(candidate);
      continue;
    }
    for (let i = frontier.length - 1; i >= 0; i--) {
      const comparison = compareBalanced(candidate.cost, frontier[i]!.cost);
      if (comparison.kind === "greater") continue next;
      if (comparison.kind === "less") frontier.splice(i, 1);
    }
    frontier.push(candidate);
  }
  const survivors = frontier.concat(unknown);
  const conflicts = new Set<string>();
  // A third recipe can expose a tradeoff hidden by an unknown on the
  // first. Collect every surviving pair, independent of discovery order.
  for (const [index, candidate] of survivors.entries()) {
    for (let i = 0; i < index; i++) {
      const comparison = compareBalanced(candidate.cost, survivors[i]!.cost);
      if (comparison.kind === "incomparable") {
        for (const component of comparison.components) conflicts.add(component);
      }
    }
  }
  if (conflicts.size > 0) return { kind: "none", incomparableComponents: [...conflicts].sort() };
  const ids = survivors.map(({ id }) => id).sort();
  return {
    kind: "selected",
    candidateId: ids[0]!,
    tieBreak: ids.length > 1 ? "stableId" : "none",
    incomparableComponents: [],
  };
}

/**
 * Admit only alternatives proved weakly no worse than the direct baseline in
 * every byte, named-path cycle and resource component. Unknown or crossing
 * measurements cannot establish admission.
 *
 * A selected competitor must also strictly improve the baseline. Complete ties
 * among improving winners use stable identity. Baseline-equivalent alternatives
 * cannot win and every strict improvement dominates them, so they need no
 * frontier slot. If the baseline is proved no worse than every feasible
 * alternative, select the baseline itself with no tie break, including when
 * identical alternatives exist or the inventory contains only the baseline.
 *
 * Otherwise return `kind: "none"`. Only admitted competitors contribute to the
 * surviving frontier's conflicts. If no strict improvements were admitted,
 * report the sorted baseline-admission blockers instead. These identify both
 * sides of a proved tradeoff, or just the components with missing proof; an equal
 * candidate cannot erase missing proof against another feasible alternative.
 * @param baseline The feasible direct build whose complete vector is preserved.
 * @param candidates Every other feasible entry, including ones refused admission.
 * @returns A strict improvement, a proved baseline winner, or unresolved components.
 */
function selectBalanced(
  baseline: OptimizationCandidate,
  candidates: readonly OptimizationCandidate[],
  proveRoutes?: RouteAdmissionProver,
): OptimizationSelection {
  const improving: OptimizationCandidate[] = [];
  const blockers = new Set<string>();
  const routeRecords = new Map<string, RouteProofRecord>();
  let baselineProvedBest = true;
  for (const candidate of candidates) {
    let comparison = compareBaselineAdmission(candidate.cost, baseline.cost);
    if (comparison.kind === "incomparable" && proveRoutes !== undefined) {
      const record = admittedRouteRecord(candidate, baseline, proveRoutes(candidate, baseline));
      if (record !== undefined) {
        const relative = compareBaselineAdmission(candidate.cost, baseline.cost, record);
        if (relative.kind === "less") {
          comparison = relative;
          routeRecords.set(candidate.id, record);
        }
      }
    }
    if (comparison.kind !== "equal" && comparison.kind !== "greater") baselineProvedBest = false;
    if (comparison.kind === "less") improving.push(candidate);
    else if (comparison.kind === "incomparable")
      for (const component of comparison.components) blockers.add(component);
  }
  if (baselineProvedBest)
    return {
      kind: "selected",
      candidateId: baseline.id,
      tieBreak: "none",
      incomparableComponents: [],
    };
  if (improving.length === 0) return { kind: "none", incomparableComponents: [...blockers].sort() };
  const selected = selectFeasibleBalancedCandidate(improving);
  const routeProof =
    selected.kind === "selected" ? routeRecords.get(selected.candidateId) : undefined;
  return selected.kind === "selected" && routeProof !== undefined
    ? { ...selected, routeProof }
    : selected;
}

/**
 * Select one candidate without inventing a preference for a real tradeoff.
 *
 * Balanced first excludes alternatives not proved no worse than the feasible
 * direct baseline, then requires a complete-vector winner strictly better than
 * that baseline. When no competitor wins and the baseline is proved no worse
 * than every feasible alternative, select the baseline with no tie break.
 * Otherwise `kind: "none"` reports surviving admitted-competitor conflicts or
 * baseline-admission blockers. Unknown and crossing comparisons never prove
 * that the baseline is best.
 * @param mode Preference applied after feasibility has been proved.
 * @param baseline Feasible reference; balanced requires the direct none build, not a surrogate.
 * @param candidates Other feasible alternatives with stable identities.
 * @param proveRoutes Optional final-layout relation; queried only after conservative balanced admission fails.
 * @returns The selected winner or the components preventing selection.
 * @example const choice = selectOptimizationCandidate("balanced", direct, alternatives);
 */
export function selectOptimizationCandidate(
  mode: Mode,
  baseline: OptimizationCandidate,
  candidates: readonly OptimizationCandidate[],
  proveRoutes?: RouteAdmissionProver,
): OptimizationSelection {
  const all = [baseline, ...candidates];
  if (mode === "balanced") return selectBalanced(baseline, candidates, proveRoutes);
  const proved = all.map(() => true);
  const conflicts = new Set<string>();
  // An incumbent scan can discard the first range that exposes a conflict
  // with the eventual winner. Each entry must prove itself against every peer.
  for (const [index, left] of all.entries()) {
    for (let other = 0; other < index; other++) {
      const right = all[other]!;
      const comparison = compareOptimizationCosts(mode, left.cost, right.cost);
      if (comparison.kind === "equal") continue;
      if (comparison.kind !== "less") proved[index] = false;
      if (comparison.kind !== "greater") proved[other] = false;
      if (comparison.kind === "incomparable") {
        for (const component of comparison.components) conflicts.add(component);
        // The ranked cycle vectors can put different path names in the same
        // position. Report the affected names from both sides of that comparison.
        const opposite = compareOptimizationCosts(mode, right.cost, left.cost);
        if (opposite.kind === "incomparable")
          for (const component of opposite.components) conflicts.add(component);
      }
    }
  }
  const sortedIds = [
    ...new Set(all.filter((_, index) => proved[index]).map(({ id }) => id)),
  ].sort();
  const first = sortedIds[0];
  if (first === undefined) return { kind: "none", incomparableComponents: [...conflicts].sort() };
  return {
    kind: "selected",
    candidateId: first,
    tieBreak: sortedIds.length > 1 ? "stableId" : "none",
    incomparableComponents: [],
  };
}

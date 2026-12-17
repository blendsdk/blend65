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
 * Compare two measurements. Unknown terms and crossing ranges are incomparable;
 * a range that is no worse at both its best and worst bound is a real win.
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

/** Compare path-cycle vectors after checking that both cover the same semantic paths. */
function compareCycles(
  left: OptimizationCostVector,
  right: OptimizationCostVector,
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

/** Compare one complete vector under the selected mode's exact order. */
export function compareOptimizationCosts(
  mode: Mode,
  left: OptimizationCostVector,
  right: OptimizationCostVector,
): CostComparison {
  if (mode === "balanced") return compareBalanced(left, right);
  if (mode === "size") {
    if (left.programBytes < right.programBytes) return { kind: "less" };
    if (left.programBytes > right.programBytes) return { kind: "greater" };
    const resources = compareResources(left, right);
    if (resources.kind !== "equal") return resources;
    return compareCycles(left, right);
  }
  const cycles = compareCycles(left, right);
  if (cycles.kind !== "equal") return cycles;
  const resources = compareResources(left, right);
  if (resources.kind !== "equal") return resources;
  if (left.programBytes < right.programBytes) return { kind: "less" };
  if (left.programBytes > right.programBytes) return { kind: "greater" };
  return { kind: "equal" };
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
): OptimizationSelection {
  const improving: OptimizationCandidate[] = [];
  const blockers = new Set<string>();
  let baselineProvedBest = true;
  for (const candidate of candidates) {
    const comparison = compareBalanced(candidate.cost, baseline.cost);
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
  return selectFeasibleBalancedCandidate(improving);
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
 * @returns The selected winner or the components preventing selection.
 * @example const choice = selectOptimizationCandidate("balanced", direct, alternatives);
 */
export function selectOptimizationCandidate(
  mode: Mode,
  baseline: OptimizationCandidate,
  candidates: readonly OptimizationCandidate[],
): OptimizationSelection {
  const all = [baseline, ...candidates];
  if (mode === "balanced") return selectBalanced(baseline, candidates);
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

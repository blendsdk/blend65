import type { MachineProgram } from "../machine/machine-types.js";
import type { OptimizationCycleMeasurement } from "../machine/optimization-cost.js";
import type { CycleRegionCatalogue } from "../semantic/cycle-regions.js";
import { validResultBackingCertificate } from "../storage/result-backings.js";
import type { CountedCycleControl, EntryCycleDifferences } from "./entry-cycle-differences.js";
import type { RouteProofRecord } from "../machine/route-proof.js";
import { EntryPathAnalysis } from "./entry-path-analysis.js";

/** Repeated comparisons reuse measurements only while their source-associated result evidence holds. */
const entryCycles = new WeakMap<MachineProgram, OptimizationCycleMeasurement>();
/** Stable named measurements for both returning and steady-state programs. */
const programCycles = new WeakMap<
  MachineProgram,
  readonly {
    readonly pathId: string;
    readonly cycles: OptimizationCycleMeasurement;
  }[]
>();

/** Nested source collections can change without replacing the placed program's frozen root. */
function currentResultEvidence(program: MachineProgram): boolean {
  const certificate = program.cycleStorage;
  return (
    certificate?.resultBackings === undefined ||
    (program.cycleSource !== undefined &&
      validResultBackingCertificate(certificate, program.cycleSource))
  );
}

/**
 * Derive nominal entry-through-return clocks from the final placed program.
 * Unproved transfers, bounds or exhausted traversal budgets yield unknown.
 * @param program Final machine program after rule, loop and storage closure.
 * @returns Exact, range or unknown for `program.entry-to-return`.
 * @example const cycles = deriveEntryPathCycles(layout.program);
 */
export function deriveEntryPathCycles(program: MachineProgram): OptimizationCycleMeasurement {
  if (!currentResultEvidence(program)) return Object.freeze({ kind: "unknown" });
  const cached = entryCycles.get(program);
  if (cached) return cached;
  const result = new EntryPathAnalysis(program).measure();
  entryCycles.set(program, result);
  return result;
}

/**
 * Derive the cycle paths a final program is compared on. A program whose source
 * never returns is measured on its source-derived steady-state regions instead
 * of the entry-to-return path it does not have.
 * @param program Final machine program after rule, loop and storage closure.
 * @returns Named cycle paths in a fixed order shared by every build of one source.
 * @example const paths = deriveProgramPathCycles(layout.program);
 */
export function deriveProgramPathCycles(
  program: MachineProgram,
): readonly { readonly pathId: string; readonly cycles: OptimizationCycleMeasurement }[] {
  if (!currentResultEvidence(program)) {
    const catalogue = program.cycleRegions;
    const ids = catalogue
      ? [catalogue.startupPathId, catalogue.iterationPathId].sort()
      : ["program.entry-to-return"];
    return Object.freeze(
      ids.map((pathId) =>
        Object.freeze({
          pathId,
          cycles: Object.freeze({ kind: "unknown" as const }),
        }),
      ),
    );
  }
  const cached = programCycles.get(program);
  if (cached) return cached;
  const regions: CycleRegionCatalogue | undefined = program.cycleRegions;
  if (regions === undefined) {
    const result = Object.freeze([
      Object.freeze({ pathId: "program.entry-to-return", cycles: deriveEntryPathCycles(program) }),
    ]);
    programCycles.set(program, result);
    return result;
  }
  const [startup, iteration] = new EntryPathAnalysis(program, regions.loops).measureSteady(
    regions.anchor,
  );
  // Published worst first, as every cycle vector is; unmeasured regions last.
  const worst = (cycles: OptimizationCycleMeasurement) =>
    cycles.kind === "exact" ? cycles.value : cycles.kind === "range" ? cycles.maximum : -1;
  const paths = [
    { pathId: regions.startupPathId, cycles: startup },
    { pathId: regions.iterationPathId, cycles: iteration },
  ].sort(
    (left, right) =>
      worst(right.cycles) - worst(left.cycles) || left.pathId.localeCompare(right.pathId),
  );
  const result = Object.freeze(paths.map((path) => Object.freeze(path)));
  programCycles.set(program, result);
  return result;
}

/**
 * Recover validated counted-control summaries without exposing the walker's mutable state.
 * @param program Complete placed program with source loop evidence.
 * @returns Control-only costs, or undefined for failed analysis. An empty map means no controls.
 * @example const controls = deriveCountedCycleControls(layout.program);
 */
export function deriveCountedCycleControls(
  program: MachineProgram,
): ReadonlyMap<string, CountedCycleControl> | undefined {
  return new EntryPathAnalysis(program, program.cycleRegions?.loops).controls();
}

/**
 * Return the absolute walker's actual repeated-entry boundaries.
 * @param program Complete placed program with source loop evidence.
 * @returns Boundaries, including an empty set when there are none; undefined refuses failed analysis.
 * @example const boundaries = deriveCycleLoopBoundaries(layout.program);
 */
export function deriveCycleLoopBoundaries(
  program: MachineProgram,
): ReadonlySet<string> | undefined {
  return new EntryPathAnalysis(program, program.cycleRegions?.loops).boundaries();
}

/**
 * Measure one decision-to-join region with the ordinary placed-code validator.
 * Any exit bypassing the join, unproved loop or exhausted walk refuses the region.
 * @param program Actual final construction.
 * @param start Inclusive decision fragment entry.
 * @param join Exclusive physical continuation.
 * @returns Inclusive finite absolute bounds, or no usable region.
 */
export function deriveCycleRegionBounds(
  program: MachineProgram,
  start: string,
  join: string,
): { readonly minimum: number; readonly maximum: number } | undefined {
  if (!currentResultEvidence(program)) return undefined;
  return new EntryPathAnalysis(program, program.cycleRegions?.loops).region(start, join);
}

/**
 * Sum relative prices along the same placed routes used for absolute publication.
 * Both proofs share loop counts, call/return safety, zero-trip handling and budgets.
 * @param program Actual direct baseline whose control routes are traversed.
 * @param differences Complete correspondence-derived local prices.
 * @returns Per-path worst summed differences, or no proof if any absolute walk fails.
 * @example const proof = deriveRoutePathDifferences(direct, prices);
 */
export function deriveRoutePathDifferences(
  program: MachineProgram,
  differences: EntryCycleDifferences,
): RouteProofRecord | undefined {
  if (!currentResultEvidence(program)) return undefined;
  const analysis = new EntryPathAnalysis(program, program.cycleRegions?.loops, differences);
  const regions = program.cycleRegions;
  const measurements =
    regions === undefined ? [analysis.measure()] : analysis.measureSteady(regions.anchor);
  return measurements.some((measurement) => measurement.kind === "unknown")
    ? undefined
    : analysis.routeRecord();
}

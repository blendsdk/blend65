import { serializeAcme } from "../artifacts/acme-serializer.js";
import { validateMachineProgram } from "../machine/bind.js";
import { completesAfterRasterLine, rasterPoll } from "../machine/branch-order-cost.js";
import {
  endLabel,
  joinEqualTails,
  labelsWithOffset,
  separateTails,
  withEdits,
} from "../machine/equal-tails.js";
import { checkKnownValues } from "../machine/known-values-check.js";
import type { KnownValueMemory } from "../machine/known-values.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { compareOptimizationCosts } from "../machine/optimization-cost.js";
import { isPalKernalPrg } from "../target/profile.js";
import { cycleWriteAddress } from "./entry-write-address.js";
import { storesTimeReliesOn } from "./entry-store-reliance.js";
import { choiceCost, sizeCostVector } from "./evidence.js";
import type { SizeCostVector } from "./evidence.js";
import { validateFinalRepresentation } from "./final-representation-proof.js";
import { keepsData, keepsKnownPaths, placeAgain } from "./known-values-candidate.js";
import { knownValueMemory } from "./known-values-memory.js";
import { slowerFunctions } from "./known-values-timing.js";
import type { ShapeTiming } from "./known-values-timing.js";
import type { CanonicalPipeline, ClosedSizeCandidate } from "./size-selection.js";
import { timedFunctions } from "./timed-functions.js";

/** The chosen build in a shorter shape: the same instructions on every path, fewer bytes. */
export interface FinalShape {
  /** What was changed, as it follows the candidate's name in the record. */
  readonly suffix: ":shared-ends" | ":placed-again";
  readonly shared: ClosedSizeCandidate["shared"];
  /** Cost the mode chooses by. */
  readonly cost: SizeCostVector;
}

/** Mode of the project. */
type BuildMode = CanonicalPipeline["snapshot"]["manifest"]["optimization"];

/** What turned one program into the other, apart from the order of its blocks. */
type Joins = Omit<ReturnType<typeof joinEqualTails>, "program">;

/**
 * Compare a placed trial with the placed program it came from, without asking the rewrite why.
 *
 * First the changed loads alone, in the old blocks. Then those blocks against the trial, with every
 * shared end shown as part of each block that uses it: the same instructions, accesses and
 * transfers of control on every path. Last the clocks along those paths, function by function.
 * @param before Placed program of the chosen build.
 * @param after The trial, placed.
 * @param joins Changed loads and shared ends between the two.
 * @param memory Facts about private bytes for the check of the loads.
 * @param rule Functions whose clocks matter, and whether `size` chooses.
 * @returns The functions in which something comes too late, or undefined when a path is not
 * proved to do the same.
 * @example lateFunctions(old.program, trial.program, { edits: [], tails: [] }, memory, rule)
 */
export function lateFunctions(
  before: MachineProgram,
  after: MachineProgram,
  { edits, tails }: Joins,
  memory: KnownValueMemory,
  rule: Omit<ShapeTiming, "late">,
): readonly string[] | undefined {
  const loads = withEdits(before, edits);
  const [own, shared] = separateTails(loads, after, tails);
  if (!checkKnownValues(before, loads, edits, memory) || !checkKnownValues(own, shared, [], memory))
    return undefined;
  const arms = tails.flatMap((tail) => tail.arms);
  const entered = labelsWithOffset(before);
  if (arms.some(({ label }) => entered.has(label))) return undefined;
  const late = new Map(arms.map((arm) => [endLabel(arm), arm.late] as const));
  return slowerFunctions(own, shared, [], false, [], { ...rule, late });
}

/**
 * Try the chosen build once more with equal ends shared and far branch targets nearby.
 *
 * Neither step chooses instructions, so they come after the search, on whatever build it found.
 * Each trial is placed and proved as a whole against that build. A function in which something
 * would come too late first gives up its shared ends, then its new order. The result has to win by
 * the mode's own rule; otherwise the chosen build stays as it is.
 * @param base The chosen build, and the mode that chose it: a plain build itself says `none`.
 * @returns The shorter build, or undefined when the chosen one stays.
 * @example const shape = finalShape({ pipeline, shared, mode }) ?? chosen;
 */
export function finalShape(base: {
  readonly pipeline: CanonicalPipeline;
  readonly shared: ClosedSizeCandidate["shared"];
  readonly mode: BuildMode;
}): FinalShape | undefined {
  const { mode } = base;
  const { profile, program: source } = base.pipeline;
  if (mode === "none" || !isPalKernalPrg(profile)) return undefined;
  const { layout: before, certificate } = base.shared;
  const { program } = before;
  const size = mode === "size";
  const ids = program.functions.map(({ id }) => id);
  const timed = size ? timedFunctions(program) : new Set([program.startup.id, ...ids]);
  const relied = storesTimeReliesOn(program);
  const code = program.functions.flatMap(({ blocks }) => blocks.flatMap((b) => b.instructions));
  const fixed = new Set(
    code.filter((i) => relied.has(i) || cycleWriteAddress(program, i).kind === "unbounded"),
  );
  const memory = knownValueMemory(program, certificate, profile.cpu);
  const vector = (layout: typeof before) => sizeCostVector(layout, certificate.certificate);
  const known = vector(before);
  const incumbent = choiceCost(mode, known, before);
  /** Whether a wait for a raster line can end twice on the same line. */
  const hasty = (fn: MachineProgram["functions"][number]) =>
    rasterPoll(fn) !== undefined && !completesAfterRasterLine(fn, profile.packager.residentEnd);
  const calm = new Set(program.functions.flatMap((fn) => (hasty(fn) ? [] : [fn.id])));
  /** The build when it is better, or else the functions that stand in its way. */
  const judge = (layout: typeof before, trial: Joins) => {
    const none: readonly string[] = [];
    if (!validateMachineProgram(layout.program) || !keepsData(before, layout)) return none;
    const late = lateFunctions(program, layout.program, trial, memory, { size, timed });
    if (late === undefined) return none;
    const spoilt = layout.program.functions.filter((fn) => calm.has(fn.id) && hasty(fn));
    if (late.length + spoilt.length > 0) return [...late, ...spoilt.map(({ id }) => id)];
    if (
      validateFinalRepresentation(source, profile, layout, certificate).kind !== "valid" ||
      serializeAcme({ layout, certificate: certificate.certificate, profile }).kind !== "complete"
    )
      return none;
    const now = vector(layout);
    const cost = choiceCost(mode, now, layout);
    return keepsKnownPaths(known, now) &&
      compareOptimizationCosts(mode, cost, incumbent).kind === "less"
      ? { shared: { ...base.shared, layout }, cost }
      : none;
  };
  // Take back what comes too late, function by function, until the rest is a better build.
  const [sharing, moving] = [new Set(ids), new Set(ids)];
  for (;;) {
    const { program: shorter, ...trial } = joinEqualTails(program, profile.cpu, {
      joins: (id) => (!sharing.has(id) ? "nothing" : size && !timed.has(id) ? "returns" : "jumps"),
      fixed,
    });
    const layout = placeAgain(base.shared, shorter, profile, moving);
    if (layout.kind !== "complete") return undefined;
    const suffix = trial.tails.length > 0 ? ":shared-ends" : ":placed-again";
    const verdict = judge(layout, trial);
    if ("cost" in verdict) return { ...verdict, suffix };
    if (verdict.filter((id) => sharing.delete(id) || moving.delete(id)).length === 0)
      return undefined;
  }
}

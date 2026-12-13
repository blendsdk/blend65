import { isDeepStrictEqual } from "node:util";
import { borrowedBasicBytes } from "../layout/startup.js";
import type { MachineProgram } from "../machine/machine-types.js";
import type { SizeEvidenceCandidate } from "./evidence.js";
import type { ClosedSizeCandidate } from "./size-selection.js";

/**
 * Compare the emitted startup and every storage fact, ignoring only the two
 * records of the requested startup policy. Never publish this comparison view.
 */
function programWithoutPolicy(program: MachineProgram) {
  const { c64Startup, storageSelection, ...body } = program;
  if (!c64Startup) return program;
  const { startupPolicy: _policy, ...startup } = c64Startup;
  if (!storageSelection) return { ...body, c64Startup: startup };
  const { startupPolicy: _requested, ...sourceFacts } = storageSelection.sourceFacts;
  return { ...body, c64Startup: startup, storageSelection: { ...storageSelection, sourceFacts } };
}

/** Require a bound, inactive startup and observer acceptance of this exact tuple. */
function inactive(candidate: ClosedSizeCandidate): boolean {
  const { shared, plan, observers, pipeline } = candidate;
  const startup = shared.layout.program.c64Startup;
  return (
    startup !== undefined &&
    startup.borrowedZeroPage !== undefined &&
    borrowedBasicBytes(startup).length === 0 &&
    plan.sourceFacts.startupPolicy === plan.startupPolicy &&
    [shared.machine, shared.layout].every(
      ({ program }) =>
        program.c64Startup?.startupPolicy === plan.startupPolicy &&
        (!program.storageSelection ||
          program.storageSelection.sourceFacts.startupPolicy === plan.startupPolicy),
    ) &&
    observers.candidate.shared === shared &&
    observers.candidate.lowered === pipeline.lowered
  );
}

/** Compare closed code, data, placement and storage, not merely the cost or load image. */
function comparableOutput({ plan, shared, observers, pipeline }: ClosedSizeCandidate) {
  const { machine, layout } = shared;
  const { startupPolicy: _policy, ...facts } = plan.sourceFacts;
  return {
    bundle: plan.nonLoopBundle,
    loop: plan.loopPolicy,
    facts,
    certificate: shared.certificate,
    machine: { ...machine, program: programWithoutPolicy(machine.program) },
    layout: { ...layout, program: programWithoutPolicy(layout.program) },
    originalSpriteLayout: observers.originalSpriteLayout,
    diagnostics: pipeline.diagnostics,
  };
}

/**
 * After successor trials, remove only the inactive looped spelling of the same
 * construction. Exact measured ties already have a stable selection rule. With
 * unknown timing, a second spelling would instead prevent any proof of a winner.
 * @param feasible Final size entrants, including any recipe-free fallback.
 * @param evidence Decision rows to keep in sync with the distinct entrants.
 * @param baselineId Existing fallback, which can itself be the looped spelling.
 * @returns The baseline identity still present in the frontier.
 */
export function collapseInactiveStartups(
  feasible: Map<string, { readonly candidate?: ClosedSizeCandidate }>,
  evidence: SizeEvidenceCandidate[],
  baselineId: string,
): string {
  for (const [id, { candidate: looped }] of feasible) {
    if (
      looped?.plan.startupPolicy !== "compact-looped" ||
      !looped.cost.pathCycles.some(({ cycles }) => cycles.kind === "unknown") ||
      !inactive(looped)
    )
      continue;
    const canonicalId = id.replace(/:compact-looped(?=:|$)/u, ":compact-unrolled");
    const straight = feasible.get(canonicalId)?.candidate;
    if (
      straight?.plan.startupPolicy !== "compact-unrolled" ||
      !inactive(straight) ||
      !isDeepStrictEqual(looped.cost, straight.cost) ||
      !isDeepStrictEqual(comparableOutput(looped), comparableOutput(straight))
    )
      continue;
    const index = evidence.findIndex((row) => row.id === id && row.feasibility.kind === "feasible");
    if (index < 0) continue;
    evidence.splice(index, 1);
    feasible.delete(id);
    if (baselineId === id) baselineId = canonicalId;
  }
  return baselineId;
}

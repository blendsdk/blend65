import type { selectOptimizationCandidate } from "../src/machine/optimization-cost.js";

/** The part of a candidate's identity that says how it was built, without source and target. */
export const buildName = (id: string): string => id.split(":").slice(2).join(":");

/**
 * A selection rule that publishes the one build with a given name whenever it is offered, and
 * otherwise defers to the real rule. Another build may win once it has become better, and would
 * then hide the step a test is about; this keeps the code and evidence of that step in view.
 *
 * Steps after the selection still run, so the published name can carry their suffix.
 *
 * @param select The real selection rule, captured before a spy replaces it.
 * @param name Build name, for example `closed:original:full`.
 * @returns A replacement with the same signature.
 * @example vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(namedBuildSelection(real, "canonical"));
 */
export function namedBuildSelection(
  select: typeof selectOptimizationCandidate,
  name: string,
): typeof selectOptimizationCandidate {
  return (mode, baseline, candidates, proveRoutes) => {
    const wanted = [baseline, ...candidates].find(({ id }) => buildName(id) === name);
    return wanted === undefined
      ? select(mode, baseline, candidates, proveRoutes)
      : { kind: "selected", candidateId: wanted.id, tieBreak: "none", incomparableComponents: [] };
  };
}

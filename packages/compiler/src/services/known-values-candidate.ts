import { layoutC64Program } from "../layout/c64-layout.js";
import { validateMachineProgram } from "../machine/bind.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { reuseKnownValues } from "../machine/known-values.js";
import { checkKnownValues } from "../machine/known-values-check.js";
import { isPalKernalPrg } from "../target/profile.js";
import { sizeCostVector } from "./evidence.js";
import { validateFinalRepresentation } from "./final-representation-proof.js";
import type { CanonicalPipeline, ClosedSizeCandidate } from "./size-selection.js";
import { knownValuesTimingSafe } from "./known-values-timing.js";
import { knownValueMemory } from "./known-values-memory.js";
import { jumpIntoNext } from "../layout/c64-layout-continuation.js";
import { machineCost } from "../machine/lower-control.js";
import { tryC64FunctionOrder } from "../layout/c64-function-order.js";
import type { C64FunctionOrderProof } from "../layout/c64-function-order.js";

/** Reprice one already accepted build; the incumbent always remains in the frontier. */
export function knownValuesEntrant(base: {
  readonly pipeline: CanonicalPipeline;
  readonly shared: ClosedSizeCandidate["shared"];
}) {
  const { profile, program: source } = base.pipeline;
  if (!isPalKernalPrg(profile) || asynchronousWritersPossible(source)) return;
  const { layout: before, certificate } = base.shared;
  const memory = knownValueMemory(before.program, certificate, profile.cpu);
  const proposed = reuseKnownValues(before.program, profile.cpu, memory);
  if (proposed.edits.length === 0) return;
  const dataAddresses = new Map(before.program.cycleData);
  // Keep the existing certificate and every home. This trial changes no
  // inventory or occupancy, so it cannot invent storage after closure.
  const layout = layoutC64Program({
    // Placement will recreate valid fall-throughs after the bodies have shrunk.
    program: {
      ...proposed.program,
      data: proposed.program.data.map((object) => {
        const at = dataAddresses.get(object.id);
        return at === undefined
          ? object
          : {
              ...object,
              placement: { align: 1, noCross: null, region: null, ...object.placement, at },
            };
      }),
      functions: proposed.program.functions.map((fn) =>
        jumpIntoNext(fn, machineCost(profile.cpu, "jmp", "absolute")),
      ),
    },
    certificate: certificate.certificate,
    profile,
    ...(before.bssOrder === undefined ? {} : { bssOrder: before.bssOrder }),
  });
  if (layout.kind !== "complete") return;
  // Non-code objects stay fixed: numeric data addresses and byte-copy aliases
  // must not acquire another meaning when shorter code is placed.
  const stable = (kind: string) => kind !== "code" && kind !== "fill" && kind !== "stub";
  const data = (l: typeof before) => l.intervals.filter((i) => stable(i.kind));
  const mode = base.pipeline.snapshot.manifest.optimization;
  const oldCost = sizeCostVector(before, certificate.certificate);
  /** Recheck a placement against the original seed, never against claimed optimizer facts. */
  const admit = (trial: typeof layout) => {
    if (!validateMachineProgram(trial.program)) return;
    if (!checkKnownValues(before.program, trial.program, proposed.edits, memory)) return;
    if (!knownValuesTimingSafe(before.program, trial.program, proposed.edits)) return;
    if (JSON.stringify(data(before)) !== JSON.stringify(data(trial))) return;
    if (validateFinalRepresentation(source, profile, trial, certificate).kind !== "valid") return;
    const cost = sizeCostVector(trial, certificate.certificate);
    const paths = new Map(cost.pathCycles.map((path) => [path.pathId, path.cycles]));
    // A shorter image must not discard an established path or steady-state bound.
    if (
      oldCost.pathCycles.some(({ pathId, cycles }) => {
        if (cycles.kind === "unknown") return false;
        const next = paths.get(pathId);
        return (
          next === undefined ||
          next.kind === "unknown" ||
          (cycles.kind !== "symbolic" && next.kind === "symbolic")
        );
      })
    )
      return;
    if (mode === "none" || (mode !== "speed" && cost.programBytes > oldCost.programBytes)) return;
    return { shared: { ...base.shared, layout: trial }, cost };
  };
  let selected = admit(layout);
  if (selected === undefined) return;
  let functionOrder: C64FunctionOrderProof | undefined;
  const ordered = tryC64FunctionOrder(layout, profile);
  const reordered = ordered === undefined ? undefined : admit(ordered.layout);
  if (reordered !== undefined) {
    selected = reordered;
    functionOrder = ordered!.proof;
  }
  // The ordinary mode comparator ranks this entrant, including honestly
  // unknown paths. This local proof never substitutes a size win for speed.
  return { ...selected, functionOrder };
}

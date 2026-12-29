import { isDeepStrictEqual } from "node:util";
import { layoutC64Program } from "../layout/c64-layout.js";
import { validateMachineProgram } from "../machine/bind.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { nextWithheld, reuseKnownValues } from "../machine/known-values.js";
import type { KnownValueMemory } from "../machine/known-values.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { refusedKnownValues } from "../machine/known-values-check.js";
import { isPalKernalPrg } from "../target/profile.js";
import { sizeCostVector } from "./evidence.js";
import type { SizeCostVector } from "./evidence.js";
import type { TargetProfile } from "../target/profile.js";
import { validateFinalRepresentation } from "./final-representation-proof.js";
import type { CanonicalPipeline, ClosedSizeCandidate } from "./size-selection.js";
import { provedFasterPlace } from "./known-values-gain.js";
import { slowerFunctions } from "./known-values-timing.js";
import type { FasterPlace } from "./known-values-timing.js";
import { knownValueMemory } from "./known-values-memory.js";
import { jumpIntoNext } from "../layout/c64-layout-continuation.js";
import { machineCost } from "../machine/lower-control.js";
import { continueIntoRestoration } from "../machine/sole-continuation.js";
import { tryC64FunctionOrder } from "../layout/c64-function-order.js";
import type { C64FunctionOrderProof } from "../layout/c64-function-order.js";

type Shared = ClosedSizeCandidate["shared"];

/**
 * Place changed code again. The certificate, every home and every data address stay as they were,
 * so the trial cannot invent storage or give a numeric address another meaning.
 * @param base Accepted build with its closed layout.
 * @param program The same program with changed bodies.
 * @param profile Selected target.
 * @param followFarBranches Functions in which a far branch target may stand behind its branch.
 * @param dataMoves Lets data move up behind shorter code instead of keeping its address.
 * @returns The new layout, or the reason why there is none.
 * @example const layout = placeAgain(base.shared, changed, profile);
 */
export function placeAgain(
  { layout: before, certificate }: Shared,
  program: MachineProgram,
  profile: TargetProfile,
  followFarBranches: ReadonlySet<string> = new Set(),
  dataMoves = false,
) {
  const dataAddresses = new Map(dataMoves ? [] : before.program.cycleData);
  return layoutC64Program({
    // Placement will recreate valid fall-throughs after the bodies have shrunk.
    program: {
      ...program,
      data: program.data.map((object) => {
        const at = dataAddresses.get(object.id);
        return at === undefined
          ? object
          : {
              ...object,
              placement: { align: 1, noCross: null, region: null, ...object.placement, at },
            };
      }),
      functions: program.functions.map((fn) =>
        continueIntoRestoration(jumpIntoNext(fn, machineCost(profile.cpu, "jmp", "absolute"))),
      ),
    },
    certificate: certificate.certificate,
    profile,
    followFarBranches,
    ...(before.bssOrder === undefined ? {} : { bssOrder: before.bssOrder }),
  });
}

/** Whether everything but code and padding is still at its address, with the same bytes. */
export function keepsData(before: Shared["layout"], after: Shared["layout"]): boolean {
  const data = (l: Shared["layout"]) =>
    l.intervals.filter(({ kind }) => kind !== "code" && kind !== "fill" && kind !== "stub");
  return JSON.stringify(data(before)) === JSON.stringify(data(after));
}

/** Whether every path with a known time still has one of the same kind. */
export function keepsKnownPaths(before: SizeCostVector, after: SizeCostVector): boolean {
  const paths = new Map(after.pathCycles.map((path) => [path.pathId, path.cycles]));
  return before.pathCycles.every(({ pathId, cycles }) => {
    const next = paths.get(pathId);
    if (cycles.kind === "unknown") return true;
    return (
      next !== undefined &&
      next.kind !== "unknown" &&
      (cycles.kind === "symbolic" || next.kind !== "symbolic")
    );
  });
}

/** One already accepted build. */
interface KnownValuesBase {
  readonly pipeline: CanonicalPipeline;
  readonly shared: Shared;
}

/** Proves that a placement of one image is slower nowhere, and names a place where it is faster. */
export type FasterPlaceProver = (placed: MachineProgram) => FasterPlace | undefined;

/** One accepted image of such a build. */
interface KnownValuesImage extends Pick<KnownValuesBase, "shared"> {
  readonly cost: SizeCostVector;
  readonly functionOrder: C64FunctionOrderProof | undefined;
  /** The same image before its functions got that order. */
  readonly unordered?: Shared;
  /** One place where it is faster, when it is proved to be slower nowhere. */
  readonly faster?: FasterPlace;
  /** The same proof once more, for this image in another layout. */
  readonly prove?: FasterPlaceProver;
  /** What had to keep its code. */
  readonly withheld: ReadonlySet<string>;
}

/** Attempts per accepted build. A build that still has a refusal after these keeps its old code. */
export const KNOWN_VALUE_ATTEMPTS = 8;

/**
 * Reprice one already accepted build; the incumbent always remains in the frontier.
 * One refusal does not cost the build its other changes. An attempt judges all of them together,
 * then the next attempt leaves out everything that was refused, at once, and is judged anew.
 * What is left out is one change, or one function when its time is the reason. A constant that was
 * to be stored from another register is tried once more in its plain form before that. The changes
 * that relied on what is left out disappear with it, because every attempt starts anew.
 *
 * The first accepted image is what there is without any proof. Only when `speed` finds its cost
 * equal to that of the original can a proof change the choice, so only then the attempts that are
 * left look for an image that is slower nowhere. Without one, the first image stays.
 * @param base The accepted build.
 * @param known What had to keep its code in a build with the same functions. It is left out from
 * the start; everything else is judged as always.
 */
export function knownValuesEntrant(
  base: KnownValuesBase,
  known: Iterable<string> = [],
): KnownValuesImage | undefined {
  const { profile, program: source, snapshot } = base.pipeline;
  if (!isPalKernalPrg(profile) || asynchronousWritersPossible(source)) return;
  const { layout, certificate } = base.shared;
  const memory = knownValueMemory(layout.program, certificate, profile.cpu);
  const oldCost = sizeCostVector(layout, certificate.certificate);
  const withheld = new Set(known);
  let accepted: KnownValuesImage | undefined;
  for (let attempt = 0; attempt < KNOWN_VALUE_ATTEMPTS; attempt++) {
    const outcome = attemptKnownValues(base, memory, withheld, oldCost);
    if (outcome === undefined) return accepted;
    let refused: readonly string[];
    if (outcome.refused !== undefined) refused = outcome.refused;
    else {
      const { edits, ...rest } = outcome;
      const image = { ...rest, withheld: new Set(withheld) };
      accepted ??= image;
      if (snapshot.manifest.optimization !== "speed" || !isDeepStrictEqual(image.cost, oldCost))
        return accepted;
      const prove: FasterPlaceProver = (placed) => provedFasterPlace(layout.program, placed, edits);
      const { program } = image.shared.layout;
      const faster = prove(program);
      if (faster !== undefined) return { ...image, faster, prove };
      refused = slowerFunctions(layout.program, program, edits, true);
    }
    // The same places would only give the same answer again.
    if (refused.every((place) => withheld.has(place))) return accepted;
    for (const place of refused) withheld.add(place);
  }
  return accepted;
}

/**
 * Place and judge all changes outside `withheld` as one program.
 * @returns The proved build, the places to leave out next, or nothing when no smaller set helps.
 */
function attemptKnownValues(
  base: KnownValuesBase,
  memory: KnownValueMemory,
  withheld: ReadonlySet<string>,
  oldCost: SizeCostVector,
) {
  const { profile, program: source } = base.pipeline;
  const { layout: before, certificate } = base.shared;
  const proposed = reuseKnownValues(before.program, profile.cpu, memory, withheld);
  if (proposed.edits.length === 0) return;
  // A function that would lose time keeps its address with its code. Shorter code in front would
  // move it, and with it the pages its branches cross.
  const functions = proposed.program.functions.map((fn) =>
    fn.origin === undefined || !withheld.has(fn.id)
      ? fn
      : {
          ...fn,
          placement: { align: 1, noCross: null, region: null, ...fn.placement, at: fn.origin },
        },
  );
  const layout = placeAgain(base.shared, { ...proposed.program, functions }, profile);
  if (layout.kind !== "complete") return;
  // Reads "none" for plain lowering as well: an optimized search makes such builds and may choose
  // them. A program that is built without optimization never comes here.
  const mode = base.pipeline.snapshot.manifest.optimization;
  /** Recheck a placement against the original seed, never against claimed optimizer facts. */
  const admit = (trial: typeof layout) => {
    if (!validateMachineProgram(trial.program)) return;
    const refused = refusedKnownValues(before.program, trial.program, proposed.edits, memory);
    if (refused === undefined) return;
    if (refused.size > 0)
      return { refused: [...refused].map((edit) => nextWithheld(edit, withheld)) };
    const slower = slowerFunctions(before.program, trial.program, proposed.edits);
    if (slower.length > 0) return { refused: slower };
    if (!keepsData(before, trial)) return;
    if (validateFinalRepresentation(source, profile, trial, certificate).kind !== "valid") return;
    const cost = sizeCostVector(trial, certificate.certificate);
    // A shorter image must not discard an established path or steady-state bound.
    if (!keepsKnownPaths(oldCost, cost)) return;
    if (mode !== "speed" && cost.programBytes > oldCost.programBytes) return;
    return { shared: { ...base.shared, layout: trial }, cost };
  };
  let selected = admit(layout);
  if (selected?.refused !== undefined || selected === undefined) return selected;
  let functionOrder: C64FunctionOrderProof | undefined;
  let unordered: Shared | undefined;
  const ordered = tryC64FunctionOrder(layout, profile);
  const reordered = ordered === undefined ? undefined : admit(ordered.layout);
  if (reordered !== undefined && reordered.refused === undefined) {
    unordered = selected.shared;
    selected = reordered;
    functionOrder = ordered!.proof;
  }
  // The ordinary mode comparator ranks this entrant, including honestly
  // unknown paths. This local proof never substitutes a size win for speed.
  return { ...selected, functionOrder, ...(unordered && { unordered }), edits: proposed.edits };
}

import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { serializeAcme } from "../artifacts/acme-serializer.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { tryC64PredicateReturn } from "../layout/c64-layout.js";
import { comparisonTailReturnSchedule } from "../machine/comparison-tail-return.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { inputGuardShape } from "../machine/input-guard-shape.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import {
  compareKnownOptimizationCosts,
  compareOptimizationCosts,
} from "../machine/optimization-cost.js";
import type { RouteAdmissionProver } from "../machine/route-proof.js";
import { analyzeProjectWithAssets } from "../frontend/service.js";
import type { C64KernalProfileId } from "../profile/c64-kernal.js";
import { projectDiagnostic } from "../project/diagnostics.js";
import { loadProjectWithControls } from "../project/snapshot.js";
import type { ProjectDiagnostic, ProjectSnapshot, SourceSpan } from "../project/types.js";
import { identifyPublicationRoot, publicationRootMatches } from "../publication/lock.js";
import { releaseGenerationPin } from "../publication/pins.js";
import { publishGeneration } from "../publication/publication.js";
import type { GenerationPin, PublishedGeneration } from "../publication/publication.js";
import { buildSemanticProgram } from "../semantic/lower.js";
import type { LoopAddresses } from "../semantic/loop-addresses.js";
import { simplifySemanticProgram } from "../semantic/simplify.js";
import { closeWholeProgram } from "../semantic/whole-program.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { SemanticProgram } from "../semantic/operations.js";
import { createImmutableRecord } from "../internal/sealed-data.js";
import { collectSourceLoopNesting, deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { heldRawRows, orderedScreenFills, rawOrdinalRows } from "../semantic/ordered-raw-writes.js";
import { constantFillLoops } from "../semantic/constant-fill-loops.js";
import { closeFillCandidate, gateFillCandidate } from "./size-fill-candidate.js";
import { isPalKernalPrg, selectTargetProfile } from "../target/profile.js";
import type { TargetProfile } from "../target/profile.js";
import { runAcme } from "../tools/acme.js";
import { discoverAcme } from "../tools/discovery.js";
import { artifactEvidenceDiagnostic } from "./artifact-evidence-diagnostic.js";
import { tryBorrowedFill } from "./borrowed-fill-selection.js";
import { choiceCost, laterBuildDecision, prepareEvidence, sizeCostVector } from "./evidence.js";
import {
  provedRawWrites,
  rawWriteOwnershipWarnings,
  validateFinalRepresentation,
} from "./final-representation-proof.js";
import { buildD64Image, encodeD64Name } from "../packaging/d64/index.js";
import type { D64Image } from "../packaging/d64/index.js";
import { startupVisibilityFailure, validateSizeObservers } from "./size-observers.js";
import {
  closeSharedStorage,
  suffixSpriteReservation,
  tryPlacedFunctionOrder,
} from "./shared-storage.js";
import { tryRetainedAddressFallback } from "./size-fallback-address.js";
import { tryKnownYCandidate } from "./size-known-y.js";
import { finalShape } from "./final-shape.js";
import { registerValuesBuild } from "./register-values-candidate.js";
import type { OriginalBuild } from "./register-values-candidate.js";
import { knownValuesEntrant } from "./known-values-candidate.js";
import type { FasterPlaceProver } from "./known-values-candidate.js";
import type { FasterPlace } from "./known-values-timing.js";
import { ruleWinnerIds } from "./size-rule-winners.js";
import { proveRouteAdmission } from "./route-admission.js";
import { tryActorPublicationCandidates } from "./size-actor-publication.js";
import { tryByteUnitUpdateCandidates } from "./size-byte-unit-updates.js";
import { tryFrameDeliveryCandidates } from "./size-frame-delivery.js";
import { inactiveStartupAliases, sameClosedBuild } from "./size-startup-alias.js";
import {
  couldRankBehindUnprepared,
  selectWholeProgram,
  withLostSearch,
} from "./whole-program-selection.js";
import type { SelectionEntry } from "./whole-program-selection.js";
import type {
  SizeCostSourceSite,
  SizeCostVector,
  SizeEvidenceCandidate,
  SizeEvidenceDecision,
} from "./evidence.js";
import type {
  BuildOptions,
  BuildResult,
  CheckOptions,
  CheckResult,
  FailureCategory,
  RunOptions,
  RunResult,
  ServiceFailure,
  ServiceMeasurements,
} from "./types.js";
import { findVice, launchVice, probeVice } from "./vice.js";
import { resourceSourceSpans } from "./resource-diagnostics.js";
import { firstAttempts, needsOwnAttempt, refuseOpenRetries } from "./size-retry-admission.js";
import {
  RETRY_FACTS,
  closeCanonicalObjectStorage,
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  retryUnavailable,
  proofReference,
  hasReturningStartupLoops,
  sameWrappingClearStartup,
  sizeSelectionPlans,
  tryDeadRestoreCandidate,
  tryEarlierSpriteCandidate,
  trySuffixSpriteCandidate,
  tryWrappingResultClearCandidate,
  validateApplicationCandidateStartup,
  withRetryReferences,
} from "./size-selection.js";
import type {
  CanonicalPipeline,
  CanonicalReferenceOutcome,
  CheckedSourceInput,
  ClosedSizeCandidate,
  SizeCandidateInput,
  SizeCandidateResult,
} from "./size-selection.js";

interface PreparedBuild {
  /** Identity from the same checked snapshot that produced the published generation. */
  readonly profileId: C64KernalProfileId;
  readonly generation: PublishedGeneration;
  readonly pin: GenerationPin | null;
  readonly diagnostics: readonly ProjectDiagnostic[];
}

type PipelineResult =
  | { readonly kind: "complete"; readonly value: CanonicalPipeline }
  | { readonly kind: "failure"; readonly failure: ServiceFailure };

/** Source/type/effect checks complete independently of a successful resource reference. */
type CheckedSourceResult =
  | { readonly kind: "complete"; readonly value: CheckedSourceInput }
  | { readonly kind: "failure"; readonly failure: ServiceFailure };

type PreparedBuildFailure = { readonly kind: "failure"; readonly failure: ServiceFailure };

type PreparedBuildResult =
  | { readonly kind: "complete"; readonly value: PreparedBuild }
  | PreparedBuildFailure;

type CompleteSource = Extract<CheckedSourceResult, { readonly kind: "complete" }>;

/** A build by plain lowering, with its identity. */
type PlainBuild = readonly [
  string,
  Exclude<ReturnType<typeof closePlainBuild>, { readonly kind: "failure" }>,
];

/** The build one search chose, and what its publication still needs. */
interface SearchedBuild {
  readonly source: CompleteSource;
  readonly plainBuilds: readonly PlainBuild[];
  readonly direct: PlainBuild[1];
  /** The best build of a recipe, as opposed to plain lowering; absent when there is none. */
  readonly recipe: string | undefined;
  readonly selectedReference: SizeCandidateInput["reference"] | undefined;
  readonly selectedPipeline: CanonicalPipeline;
  readonly selectedShared: ClosedSizeCandidate["shared"];
  readonly selectedDiagnostics: readonly ProjectDiagnostic[];
  readonly sizeDecision: SizeEvidenceDecision | undefined;
  readonly selectedOriginal: OriginalBuild;
  /** The proof that chose the build, when one did, for the same build in another layout. */
  readonly proveSelected: FasterPlaceProver | undefined;
}

type SearchedBuildResult =
  | { readonly kind: "complete"; readonly value: SearchedBuild }
  | PreparedBuildFailure;

interface OwnedDirectoryIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

/** Return one safe service diagnostic without leaking native errors or absolute paths. */
function serviceDiagnostic(code: string, message: string): ProjectDiagnostic {
  return projectDiagnostic(code, message, null);
}

/** Return one expected service failure as immutable data. */
function failure(
  category: FailureCategory,
  diagnostics: readonly ProjectDiagnostic[],
): ServiceFailure {
  return Object.freeze({ kind: "failure", category, diagnostics: Object.freeze([...diagnostics]) });
}

/** Report elapsed time while avoiding a platform-dependent peak-memory claim. */
function measurements(started: number): ServiceMeasurements {
  return Object.freeze({
    durationMilliseconds: Math.max(0, performance.now() - started),
    peakRssBytes: "Unknown",
  });
}

/** Return a typed cancellation result at a safe service boundary. */
function cancelled(): ServiceFailure {
  return failure("cancelled", [serviceDiagnostic("SERVICE_CANCELLED", "Operation was cancelled")]);
}

/** Read live cancellation state without retaining stale control-flow narrowing across awaits. */
function isCancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** Replace only the three explicitly supported build settings on an immutable snapshot. */
function effectiveSnapshot(
  snapshot: ProjectSnapshot,
  options: BuildOptions,
): ProjectSnapshot | ServiceFailure {
  const optimization: unknown = Reflect.get(options, "optimization");
  const boundsCheck: unknown = Reflect.get(options, "boundsCheck");
  const divisionZeroCheck: unknown = Reflect.get(options, "divisionZeroCheck");
  if (
    (optimization !== undefined &&
      optimization !== "none" &&
      optimization !== "balanced" &&
      optimization !== "speed" &&
      optimization !== "size") ||
    (boundsCheck !== undefined && typeof boundsCheck !== "boolean") ||
    (divisionZeroCheck !== undefined && typeof divisionZeroCheck !== "boolean")
  ) {
    return failure("source", [
      serviceDiagnostic("SERVICE_INVALID_OPTION", "A compiler option has an unsupported value"),
    ]);
  }
  return Object.freeze({
    ...snapshot,
    manifest: Object.freeze({
      ...snapshot.manifest,
      optimization: options.optimization ?? snapshot.manifest.optimization,
      boundsCheck: options.boundsCheck ?? snapshot.manifest.boundsCheck,
      divisionZeroCheck: options.divisionZeroCheck ?? snapshot.manifest.divisionZeroCheck,
    }),
  });
}

/** Convert an incomplete admitted stage into one stable compiler failure. */
function incompleteStage(stage: string): ServiceFailure {
  return failure("compiler", [
    serviceDiagnostic("COMPILER_INCOMPLETE", `The ${stage} stage is not complete for this program`),
  ]);
}

/** Every body the program can run, for a comparison by content. */
function liveBodies({ semantic, reachableFunctions }: WholeProgram) {
  const live = new Set(reachableFunctions.map(bindingIdentityKey));
  return [
    semantic.functions.filter(({ id }) => live.has(bindingIdentityKey(id))),
    semantic.globals,
  ];
}

/**
 * Simplify a program that was closed without an error, and close it again. The source has decided
 * every diagnostic already. A simpler program must never stop a build, so if it does not close,
 * the source program goes on. It also goes on, as the same object, when there was nothing to do.
 */
function closeSimplified(
  source: WholeProgram,
  semantic: SemanticProgram,
  profile: TargetProfile,
  loops: LoopAddresses,
): WholeProgram {
  const simpler = simplifySemanticProgram(semantic, loops);
  const closed = closeWholeProgram(simpler, profile.interrupts, profile.storage, true);
  return closed.kind === "error" ||
    isDeepStrictEqual(liveBodies(source), liveBodies(closed.program))
    ? source
    : createImmutableRecord({ ...closed.program, diagnostics: source.diagnostics ?? [] }).value;
}

/** Everything the loops of the program prepare for their accesses. */
function loopWalks({ semantic }: WholeProgram) {
  return semantic.functions.flatMap(({ blocks }) =>
    blocks.flatMap(({ operations }) =>
      operations.flatMap((one) =>
        one.kind === "load" || one.kind === "store"
          ? one.place.path.flatMap((step) =>
              step.kind === "index" && step.walk !== undefined ? [step.walk] : [],
            )
          : [],
      ),
    ),
  );
}

/** The same source as a build without optional machine rewrites sees it. */
function directSource(source: CheckedSourceInput): CheckedSourceInput {
  if (source.snapshot.manifest.optimization === "none") return source;
  const { loopNesting: _loopNesting, ...rest } = source;
  const manifest = Object.freeze({ ...source.snapshot.manifest, optimization: "none" as const });
  return Object.freeze({ ...rest, snapshot: Object.freeze({ ...source.snapshot, manifest }) });
}

/** Retain checked source before any optional representation depends on allocation success. */
async function checkSource(options: BuildOptions): Promise<CheckedSourceResult> {
  if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
  const loaded = await loadProjectWithControls({
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.project === undefined ? {} : { project: options.project }),
    ...(options.target === undefined ? {} : { target: options.target }),
    ...(options.entry === undefined ? {} : { entry: options.entry }),
  });
  if (loaded.kind === "failure") {
    return { kind: "failure", failure: failure("source", loaded.diagnostics) };
  }
  if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
  const selectedSnapshot = effectiveSnapshot(loaded.snapshot, options);
  if ("category" in selectedSnapshot) {
    return { kind: "failure", failure: selectedSnapshot };
  }
  const selected = selectTargetProfile(selectedSnapshot.effectiveTarget);
  if (selected.kind === "error") {
    return { kind: "failure", failure: failure("source", selected.diagnostics) };
  }
  const analyzed = await analyzeProjectWithAssets(selectedSnapshot);
  if (analyzed.kind === "error") {
    return { kind: "failure", failure: failure("source", analyzed.diagnostics) };
  }
  if (analyzed.kind === "incomplete") {
    return {
      kind: "failure",
      failure:
        analyzed.diagnostics.length > 0
          ? failure("compiler", analyzed.diagnostics)
          : incompleteStage("frontend"),
    };
  }
  if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
  const semantic = buildSemanticProgram(analyzed, {
    boundsCheck: selectedSnapshot.manifest.boundsCheck,
    cpuId: selected.profile.cpu.id,
  });
  if (semantic.kind === "error") {
    return { kind: "failure", failure: failure("source", semantic.diagnostics) };
  }
  if (semantic.kind === "incomplete") {
    return { kind: "failure", failure: incompleteStage("semantic lowering") };
  }
  const closed = closeWholeProgram(
    semantic.program,
    selected.profile.interrupts,
    selected.profile.storage,
  );
  if (closed.kind === "error") {
    return { kind: "failure", failure: failure("compiler", closed.diagnostics) };
  }
  const finish = (program: WholeProgram): CheckedSourceInput =>
    Object.freeze({
      snapshot: Object.freeze({ ...selectedSnapshot, ...analyzed.inputs }),
      resourceSpans: resourceSourceSpans(analyzed.program),
      profile: selected.profile,
      program,
      ...(program === closed.program ? {} : { written: closed.program }),
      ...(selectedSnapshot.manifest.optimization !== "none"
        ? { loopNesting: collectSourceLoopNesting(program, analyzed.program) }
        : {}),
      bindingNames: new Map(
        analyzed.program.bindings.map((binding) => [
          bindingIdentityKey(binding.id),
          binding.qualifiedName ?? binding.name,
        ]),
      ),
      sourceText: (span: SourceSpan) => {
        const source = analyzed.inputs.sources.find(({ sourceId }) => sourceId === span.sourceId);
        return source === undefined
          ? ""
          : Buffer.from(source.text, "utf8").subarray(span.start, span.end).toString("utf8");
      },
      diagnostics: Object.freeze([...loaded.observations, ...analyzed.diagnostics]),
    });
  if (selectedSnapshot.manifest.optimization === "none")
    return Object.freeze({ kind: "complete", value: finish(closed.program) });
  const simplified = (loops: LoopAddresses) =>
    closeSimplified(closed.program, semantic.program, selected.profile, loops);
  // An address in zero page is an extra. Where it does not fit, the program is built without.
  const full = simplified("pointers");
  const fits =
    !loopWalks(full).some(({ base }) => base !== null) ||
    closeCanonicalStorage(directSource(finish(full))).kind !== "resource-rejected";
  const program = fits ? full : simplified("counters");
  const value = finish(program);
  return Object.freeze({
    kind: "complete",
    value:
      loopWalks(program).length === 0
        ? value
        : Object.freeze({ ...value, withoutLoopAddresses: finish(simplified("none")) }),
  });
}

/** The same checked source with another form of its program, for plain lowering. */
function withProgram(source: CheckedSourceInput, program?: WholeProgram): CheckedSourceInput {
  if (program === undefined) return source;
  // The loop nesting belongs to the program that is replaced.
  const {
    written: _written,
    withoutLoopAddresses: _withoutLoopAddresses,
    loopNesting: _loopNesting,
    ...rest
  } = source;
  return Object.freeze({ ...rest, program });
}

/** The same checked source with the program as written: what `none` builds and `check` judges. */
const asWritten = (source: CheckedSourceInput) => withProgram(source, source.written);

/** Name of plain lowering of the program whose loops prepare their addresses. */
const LOOP_ADDRESSES = "simplified:loop-addresses";

/**
 * Every different program that takes part with plain lowering, by name. The first one that fits is
 * what the others are measured against.
 *
 * An address prepared for a loop takes zero page, which a mode can count before bytes and cycles.
 * So the simpler program also takes part without them.
 */
function plainSources(
  source: CheckedSourceInput,
): readonly (readonly [string, CheckedSourceInput])[] {
  const { program, written, withoutLoopAddresses } = source;
  const names = new Map<WholeProgram, string>();
  const add = (name: string, own: WholeProgram): void => {
    if (!names.has(own)) names.set(own, name);
  };
  add("none", written ?? program);
  if (withoutLoopAddresses !== undefined) add("simplified", withoutLoopAddresses.program);
  add(withoutLoopAddresses === undefined ? "simplified" : LOOP_ADDRESSES, program);
  return [...names].map(([own, name]) => [
    name,
    own === program ? source : withProgram(source, own),
  ]);
}

/** Checking keeps the direct pre-layout storage proof regardless of manifest preference. */
async function checkPipeline(options: BuildOptions): Promise<PipelineResult> {
  const source = await checkSource(options);
  if (source.kind === "failure") return source;
  const canonical = closeCanonicalStorage(asWritten(source.value));
  return canonical.kind === "resource-rejected"
    ? { kind: "failure", failure: canonical.failure }
    : canonical;
}

/** Ensure the compiler-owned output root is a stable direct child before staging begins. */
async function prepareOutputRoot(snapshot: ProjectSnapshot): Promise<boolean> {
  try {
    await mkdir(snapshot.outDir, { recursive: false });
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") return false;
  }
  return (await identifyPublicationRoot(snapshot)) !== null;
}

/** Retain the native identity of a compiler-created directory without following a link. */
async function identifyOwnedDirectory(path: string): Promise<OwnedDirectoryIdentity | null> {
  try {
    const metadata = await lstat(path, { bigint: true });
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) return null;
    return Object.freeze({ device: metadata.dev, inode: metadata.ino });
  } catch {
    return null;
  }
}

/** Remove a compiler-created directory only while its retained native identity still matches. */
async function removeOwnedDirectory(
  path: string,
  identity: OwnedDirectoryIdentity,
): Promise<boolean> {
  try {
    const metadata = await lstat(path, { bigint: true });
    if (
      !metadata.isDirectory() ||
      metadata.isSymbolicLink() ||
      metadata.dev !== identity.device ||
      metadata.ino !== identity.inode
    ) {
      return false;
    }
    await rm(path, { recursive: true, force: false });
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
  }
}

/** Map one source span to the costs-evidence source-site shape. */
function costSourceSites(span: SourceSpan | null): readonly SizeCostSourceSite[] {
  return span === null
    ? []
    : Object.freeze([{ path: span.sourceId, startByte: span.start, endByte: span.end }]);
}

/** Map one reference stage to the costs validator's allowed hard-reason family. */
function referenceRejectionKind(stage: string): string {
  if (stage === "zero-page") return "zeroPage";
  if (stage === "storage") return "sfa";
  if (stage === "stack") return "stack";
  if (stage === "payload") return "memory";
  if (stage === "layout") return "layout";
  // A lost source proof is not a capacity result and must not read as one.
  if (stage === "semantics") return "semantics";
  return "memory";
}

/** Convert one rejected canonical reference into an exact rejected candidate. */
function referenceRejection(
  reference: Pick<RejectedReference, "stage" | "failure">,
  id = "reference",
): SizeEvidenceCandidate {
  const detail =
    reference.failure.diagnostics
      .map(({ message }) => message)
      .filter((message) => message.length > 0)
      .join("; ") || `${reference.stage} resource rejection`;
  return Object.freeze({
    id,
    feasibility: Object.freeze({
      kind: "rejected" as const,
      reasons: Object.freeze([
        Object.freeze({
          kind: referenceRejectionKind(reference.stage),
          detail,
          sourceSites: Object.freeze([]),
        }),
      ]),
    }),
  });
}

type FeasibleReference = Extract<CanonicalReferenceOutcome, { readonly kind: "feasible" }>;

/** Emitted code bytes of one complete layout, excluding data, fill and storage. */
function layoutCodeBytes({ shared }: Pick<FeasibleReference, "shared">): number {
  return shared.layout.intervals
    .filter(({ kind }) => kind === "code")
    .reduce((total, { start, end }) => total + end - start + 1, 0);
}

/**
 * Whether a rebuilt canonical program is strictly better than the proof
 * reference under the selected mode's own cost ordering, without growing the
 * emitted code. Each mode decides with its usual rules: `size` reaches cycles
 * only after loaded bytes and resources, while `speed` and `balanced` compare
 * cycles first, so a path whose cycles are unknown there keeps the reference.
 */
function betterCanonical(
  mode: Parameters<typeof compareOptimizationCosts>[0],
  candidate: FeasibleReference,
  incumbent: FeasibleReference,
): boolean {
  return (
    layoutCodeBytes(candidate) <= layoutCodeBytes(incumbent) &&
    compareOptimizationCosts(
      mode,
      sizeCostVector(candidate.shared.layout, candidate.shared.certificate.certificate),
      sizeCostVector(incumbent.shared.layout, incumbent.shared.certificate.certificate),
    ).kind === "less"
  );
}

/** A rejected reference carries partial storage facts for optimized observers. */
type RejectedReference = Extract<CanonicalReferenceOutcome, { readonly kind: "resource-rejected" }>;

/**
 * Price the predicate-return image of one feasible build as a separate entrant.
 *
 * The image is offered only when it keeps every byte and improves the remaining
 * size-quality components; the mode's own rule then decides whether it wins.
 */
function predicateReturnEntrant(base: {
  readonly pipeline: CanonicalPipeline;
  readonly shared: ClosedSizeCandidate["shared"];
  readonly diagnostics: readonly ProjectDiagnostic[];
}):
  | { readonly kind: "failure"; readonly failure: ServiceFailure }
  | {
      readonly kind: "entrant";
      readonly shared: ClosedSizeCandidate["shared"];
      readonly cost: SizeCostVector;
    }
  | undefined {
  const { program, profile } = base.pipeline;
  const { layout: incumbent, certificate } = base.shared;
  if (!isPalKernalPrg(profile)) return;
  const layout = tryC64PredicateReturn(incumbent, program);
  if (layout === incumbent) return;
  const before = sizeCostVector(incumbent, certificate.certificate);
  const after = sizeCostVector(layout, certificate.certificate);
  if (
    after.programBytes !== before.programBytes ||
    compareOptimizationCosts("size", before, after).kind !== "greater"
  )
    return;
  const proof = validateFinalRepresentation(program, profile, layout, certificate);
  if (proof.kind === "invariant")
    return {
      kind: "failure",
      failure: failure("compiler", [serviceDiagnostic("COMPILER_LAYOUT", proof.reason)]),
    };
  if (proof.kind !== "valid") return;
  return { kind: "entrant", shared: { ...base.shared, layout }, cost: after };
}

/** Find ordinary lexical-loop-free owners without a reachable status observer. */
function comparisonTailOwners(checked: CheckedSourceInput) {
  const { program, loopNesting } = checked;
  if (loopNesting === undefined || asynchronousWritersPossible(program)) return [];
  const reached = new Set(program.reachableFunctions.map(bindingIdentityKey));
  const functions = program.semantic.functions.filter((fn) =>
    reached.has(bindingIdentityKey(fn.id)),
  );
  const loops = new Set(loopNesting.loops.map((loop) => loop.function));
  if (
    [...functions, ...program.semantic.globals].some(({ blocks }) =>
      blocks.some(({ operations }) =>
        operations.some((op) => op.kind === "cpu-control" && op.control === "asm_php"),
      ),
    )
  )
    return [];
  return functions.filter((fn) => !loops.has(fn) && comparisonTailReturnSchedule(fn) !== undefined);
}

/** Stop after storage on cancellation, before constructing a layout or optional candidate. */
function closeBuildReference(
  checked: CheckedSourceInput,
  signal: AbortSignal | undefined,
  optimizationFacts?: ReturnType<typeof deriveOptimizationFacts>,
): CanonicalReferenceOutcome {
  const storage = closeCanonicalStorage(checked, optimizationFacts);
  if (
    storage.kind === "failure" ||
    (storage.kind === "resource-rejected" && checked.snapshot.manifest.optimization === "none")
  )
    return storage;
  if (isCancelled(signal)) return { kind: "failure", failure: cancelled() };
  return storage.kind === "resource-rejected" ? storage : closeCanonicalReference(storage.value);
}

/**
 * Close the exact direct representation before assembly. A restricted returned
 * local can replace the generic pointer only after comparison with a metadata-only
 * copy of that same generic construction.
 */
function closeDirectBuild(
  source: CheckedSourceInput,
  signal: AbortSignal | undefined,
):
  | Exclude<CanonicalReferenceOutcome, RejectedReference>
  | Pick<RejectedReference, "kind" | "stage" | "failure"> {
  const checked = directSource(source);
  const reference = closeBuildReference(checked, signal);
  if (reference.kind === "failure") return reference;
  if (reference.kind === "resource-rejected") {
    const { kind, stage, failure } = reference;
    return { kind, stage, failure };
  }
  if ((checked.program.returnedLocalDestinations?.length ?? 0) === 0) return reference;

  const object = closeCanonicalObjectStorage(checked);
  if (object?.kind === "failure") return object;
  if (object?.kind !== "complete") return reference;
  const annotated = closeCanonicalStorage(checked, undefined, undefined, true);
  if (annotated.kind === "failure") return annotated;
  if (annotated.kind !== "complete") return reference;
  const annotatedReference = closeCanonicalReference(annotated.value);
  if (annotatedReference.kind === "failure") return annotatedReference;
  if (annotatedReference.kind !== "feasible") return reference;
  const alternative = closeCanonicalReference(object.value, true);
  if (alternative.kind === "failure") return alternative;
  if (alternative.kind !== "feasible") return reference;

  const observers = validateSizeObservers({
    checked,
    reference: annotatedReference,
    candidate: { lowered: object.value.lowered, shared: alternative.shared },
  });
  if (observers.kind === "error")
    return {
      kind: "failure",
      failure: failure("compiler", [
        projectDiagnostic("COMPILER_INCOMPLETE", observers.reason, observers.source),
      ]),
    };
  return observers.kind === "complete" ? alternative : reference;
}

/** Close a program with plain lowering, as a `none` build publishes it, optional fills included. */
function closePlainBuild(
  source: CheckedSourceInput,
  signal: AbortSignal | undefined,
): ReturnType<typeof closeDirectBuild> {
  const direct = closeDirectBuild(source, signal);
  return direct.kind === "feasible" ? tryBorrowedFill(direct) : direct;
}

/** Give each cost dimension a user-facing name for an unresolved tradeoff. */
function tradeoffComponent(component: string): string {
  switch (component) {
    case "B":
      return "loaded bytes";
    case "R:hardwareStack":
      return "hardware stack";
    case "R:residentRam":
      return "resident RAM";
    case "R:zeroPage":
      return "zero page";
    case "R:scratch":
      return "scratch storage";
    default:
      return component.startsWith("T:") ? `cycles on ${component.slice(2)}` : component;
  }
}

/**
 * Build the representations of one checked source and let its mode choose.
 * @param again Limits a second search to one recipe and hands it the plain builds that exist.
 */
function searchBuild(
  source: CompleteSource,
  options: BuildOptions,
  again?: Pick<SearchedBuild, "plainBuilds"> & { readonly recipe: string },
): SearchedBuildResult {
  const { snapshot, profile } = source.value;
  const mode = snapshot.manifest.optimization;
  // Every mode builds the published none program, from the source as written: it is a
  // candidate in each optimized mode's frontier as well as the balanced baseline.
  const plainBuilds: PlainBuild[] = [...(again?.plainBuilds ?? [])];
  for (const [name, input] of again === undefined ? plainSources(source.value) : []) {
    const build = closePlainBuild(input, options.signal);
    if (build.kind === "failure") return build;
    plainBuilds.push([`${snapshot.inputSha256}:${profile.id}:${name}`, build]);
  }
  const [directId, direct] =
    plainBuilds.find(([, { kind }]) => kind === "feasible") ?? plainBuilds[0]!;
  if (mode === "none" && direct.kind === "resource-rejected")
    return { kind: "failure", failure: direct.failure };
  // The cleaned reference proves changes in optimized constructions. It does
  // not decide which complete representation is the balanced fallback.
  const optimizationFacts =
    mode === "none" ? undefined : deriveOptimizationFacts({ checked: source.value, mode });
  const reference =
    optimizationFacts === undefined
      ? undefined
      : withRetryReferences(
          closeBuildReference(source.value, options.signal, optimizationFacts),
          (retry) =>
            closeBuildReference(
              source.value,
              options.signal,
              Object.freeze({ ...optimizationFacts, ...RETRY_FACTS[retry] }),
            ),
        );
  if (reference?.kind === "failure") return reference;
  let selectedPipeline = direct.kind === "feasible" ? direct.checked : null;
  let selectedShared = direct.kind === "feasible" ? direct.shared : null;
  let selectedOriginal: OriginalBuild | undefined;
  let selectedDiagnostics = direct.kind === "feasible" ? direct.diagnostics : null;
  let sizeDecision: SizeEvidenceDecision | undefined;
  // The reference the selected build was proved against; later placement
  // steps prove the published build against the same one.
  let selectedReference: SizeCandidateInput["reference"] | undefined = reference;
  let recipe: string | undefined;
  let proveSelected: FasterPlaceProver | undefined;
  const provers = new Map<string, FasterPlaceProver | undefined>();
  if (mode !== "none" && reference !== undefined) {
    const evidenceCandidates: SizeEvidenceCandidate[] = [];
    const feasible = new Map<
      string,
      {
        readonly pipeline: CanonicalPipeline;
        readonly shared: ClosedSizeCandidate["shared"];
        readonly diagnostics: readonly ProjectDiagnostic[];
        readonly cost: SizeCostVector;
        readonly candidate?: ClosedSizeCandidate;
        /** Reference the build was proved against, when it is not the program's. */
        readonly proof?: SizeCandidateInput["reference"];
        readonly plain?: true;
        readonly gain?: NonNullable<SelectionEntry["gain"]>;
        /** What it was made from, when it is an image with known values. */
        readonly original?: OriginalBuild;
      }
    >();
    if (reference.kind !== "feasible") evidenceCandidates.push(referenceRejection(reference));
    const baseFacts = optimizationFacts ?? deriveOptimizationFacts({ checked: source.value, mode });
    // Every tuple receives the reference's exact dead-home set. This keeps the
    // canonical and selected layouts structurally identical after cleanup.
    const referenceDeadHomes =
      reference.kind === "feasible" ? reference.checked.deadHomes : undefined;
    // The same holds for single unread bytes: a layout removes a byte store only
    // where the reference has no reader either, because the observers compare a
    // layout with the reference instruction for instruction. With no feasible
    // reference there is nothing to disagree with, and each layout judges from
    // its own lowering.
    const referenceUnreadBytes =
      reference.kind === "feasible"
        ? (reference.checked.unreadBytes ?? new Set<string>())
        : undefined;
    const sizeFacts = Object.freeze({
      ...baseFacts,
      ...(referenceDeadHomes === undefined ? {} : { deadHomes: referenceDeadHomes }),
      ...(referenceUnreadBytes === undefined ? {} : { unreadBytes: referenceUnreadBytes }),
    });
    let baselineRecipe: string | undefined;
    let restoreTrial:
      | {
          readonly input: SizeCandidateInput;
          /** The build made from exactly that input; the incumbent may have its sprites earlier. */
          readonly built: ClosedSizeCandidate;
          readonly incumbent: ClosedSizeCandidate;
        }
      | undefined;
    const spriteBlocks =
      isPalKernalPrg(source.value.profile) && reference.kind === "feasible"
        ? source.value.program.semantic.functions.flatMap(({ blocks }) => blocks)
        : [];
    const comparisonTailReturns = spriteBlocks.length > 0 ? comparisonTailOwners(source.value) : [];
    const considerSpriteCoordinates = spriteBlocks.some(
      ({ operations }) =>
        operations.some(({ kind }) => kind === "convert") &&
        operations.some(
          (operation) =>
            operation.kind === "platform" && operation.capability === "c64.vic.setSpritePosition",
        ),
    );
    const considerSpritePointers = spriteBlocks.some(
      ({ operations }) =>
        operations.some((op) => op.kind === "binary" && op.operator === "+") &&
        operations.some(
          (op) => op.kind === "platform" && op.capability === "c64.vic.setSpritePointer",
        ),
    );
    const rawLoops =
      !asynchronousWritersPossible(source.value.program) &&
      spriteBlocks.some(
        ({ operations }) =>
          operations.some(({ kind }) => kind === "memory-write") &&
          operations.some(({ kind }) => kind === "store"),
      )
        ? deriveFixedLoopFacts(source.value.program, source.value.loopNesting, true)
        : [];
    const rowLoops = rawOrdinalRows(rawLoops);
    const screenFills =
      rawLoops.length > 0 ? orderedScreenFills(source.value.program, rawLoops) : [];
    const considerFullTrial =
      considerSpriteCoordinates ||
      considerSpritePointers ||
      rowLoops.length > 0 ||
      screenFills.length > 0;
    let fullTrial: ClosedSizeCandidate | undefined;
    let fullFallback: SizeCandidateInput["plan"] | undefined;
    /**
     * The exact construction behind each candidate that `closeSizeCandidate`
     * alone produced. Only these can be rebuilt with known-Y reuse after
     * selection; candidates with extra post-checks keep their own result.
     */
    const closedInputs = new WeakMap<ClosedSizeCandidate, SizeCandidateInput>();
    const closeRebuildable = (input: SizeCandidateInput): SizeCandidateResult => {
      const result = closeSizeCandidate(input);
      // A retried recipe comes back marked; a rebuild starts from that marked
      // recipe and so keeps its pair.
      if (result.kind === "complete")
        closedInputs.set(result.value, Object.freeze({ ...input, plan: result.value.plan }));
      return result;
    };
    /** Retain one closed cost or refusal under the exact recipe reported by its owner. */
    const recordCandidate = (given: Exclude<SizeCandidateResult, { kind: "failure" }>) => {
      // A marked build was closed against the reference of its own kind, which
      // is closed once and kept, so its proof is always there. Should it not
      // be, the build is refused rather than proved against the first one.
      const proved =
        given.kind === "complete" ? proofReference(given.value.plan, reference) : undefined;
      const candidate =
        given.kind === "complete" && proved?.kind !== "reference"
          ? retryUnavailable(given.value.plan, source.value)
          : given;
      if (candidate.kind === "complete") {
        const { plan } = candidate.value;
        if (
          considerFullTrial &&
          plan.loopPolicy === "original" &&
          plan.startupPolicy === "full" &&
          (fullTrial === undefined ||
            candidate.value.cost.programBytes < fullTrial.cost.programBytes)
        )
          fullTrial = candidate.value;
        evidenceCandidates.push(
          Object.freeze({
            id: plan.id,
            feasibility: Object.freeze({
              kind: "feasible" as const,
              vector: candidate.value.cost,
            }),
          }),
        );
        const proof = proved?.kind === "reference" ? proved.reference : reference;
        feasible.set(plan.id, {
          pipeline: candidate.value.pipeline,
          shared: candidate.value.shared,
          diagnostics: candidate.value.pipeline.diagnostics,
          cost: candidate.value.cost,
          candidate: candidate.value,
          ...(proof === reference ? {} : { proof }),
        });
        if (
          plan.nonLoopBundle === "closed" &&
          plan.loopPolicy === "original" &&
          plan.startupPolicy === "full" &&
          plan.sourceFacts.omitDeadRestore !== true &&
          plan.sourceFacts.spriteCoordinates !== true &&
          plan.sourceFacts.spritePointers !== true &&
          plan.sourceFacts.rawOrdinalRows === undefined &&
          plan.sourceFacts.heldRawRows === undefined &&
          plan.sourceFacts.inputGuardFunctions === undefined &&
          plan.sourceFacts.actorPublication === undefined &&
          plan.sourceFacts.byteUnitUpdates === undefined &&
          plan.sourceFacts.orderedScreenFills === undefined &&
          plan.sourceFacts.constantFills === undefined &&
          plan.sourceFacts.comparisonTailReturns === undefined
        )
          baselineRecipe = plan.id;
      } else {
        evidenceCandidates.push(
          Object.freeze({
            id: candidate.plan.id,
            feasibility: Object.freeze({
              kind: "rejected" as const,
              reasons: Object.freeze([
                Object.freeze({
                  kind: candidate.rejectionKind,
                  detail: candidate.reason,
                  sourceSites: costSourceSites(candidate.source),
                }),
              ]),
            }),
          }),
        );
      }
    };
    for (const plan of sizeSelectionPlans({ checked: source.value })) {
      if (again !== undefined && !`${again.recipe}:`.startsWith(`${plan.id}:`)) continue;
      if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
      if (
        (considerFullTrial || comparisonTailReturns.length > 0) &&
        plan.loopPolicy === "original" &&
        plan.startupPolicy === "full" &&
        plan.nonLoopBundle === "direct"
      )
        fullFallback = plan;
      const input = {
        checked: source.value,
        reference,
        plan,
        optimizationFacts: sizeFacts,
      };
      const candidate = closeRebuildable(input);
      if (candidate.kind === "failure") return { kind: "failure", failure: candidate.failure };
      recordCandidate(candidate);
      if (candidate.kind !== "complete") continue;
      if (needsOwnAttempt(mode, candidate.value.plan, candidate.value.cost)) {
        const own = closeRebuildable({
          ...input,
          optimizationFacts: Object.freeze({ ...sizeFacts, widerLives: true as const }),
        });
        if (own.kind === "failure") return { kind: "failure", failure: own.failure };
        recordCandidate(own);
      }
      const wrappingClear = tryWrappingResultClearCandidate(input, candidate.value);
      if (wrappingClear?.kind === "failure")
        return { kind: "failure", failure: wrappingClear.failure };
      if (wrappingClear !== null) recordCandidate(wrappingClear);
      const earlier = tryEarlierSpriteCandidate(input, candidate.value);
      if (earlier?.kind === "failure") return { kind: "failure", failure: earlier.failure };
      if (earlier !== null) recordCandidate(earlier);
      if (
        isPalKernalPrg(source.value.profile) &&
        reference.kind === "feasible" &&
        plan.loopPolicy === "original" &&
        plan.startupPolicy === "full" &&
        candidate.value.shared.layout.program.c64Startup?.restoreRequired !== false &&
        source.value.program.interruptOwnership?.returningBodies?.get(
          bindingIdentityKey(source.value.program.semantic.main),
        ) === false
      ) {
        const incumbent =
          earlier?.kind === "complete" &&
          earlier.value.cost.programBytes < candidate.value.cost.programBytes
            ? earlier.value
            : candidate.value;
        if (
          restoreTrial === undefined ||
          incumbent.cost.programBytes < restoreTrial.incumbent.cost.programBytes ||
          (incumbent.cost.programBytes === restoreTrial.incumbent.cost.programBytes &&
            plan.nonLoopBundle === "closed")
        )
          restoreTrial = { input, built: candidate.value, incumbent };
      }
    }
    // The first build without restoration. Faster loops are then offered without it as well;
    // otherwise the smaller program would lose what the larger one has.
    let restoreFree: ClosedSizeCandidate | undefined;
    /** Record `incumbent` without its restoration, and let later rebuilds start from the result. */
    const recordRestoreFree = (
      input: SizeCandidateInput,
      incumbent: ClosedSizeCandidate,
    ): ServiceFailure | undefined => {
      if (isCancelled(options.signal)) return cancelled();
      const alternate = tryDeadRestoreCandidate(input, incumbent);
      if (alternate.kind === "failure") return alternate.failure;
      recordCandidate(
        restoreFree === undefined
          ? alternate
          : gateFillCandidate(mode, restoreFree.cost, alternate),
      );
      if (alternate.kind !== "complete") return undefined;
      const { plan } = alternate.value;
      closedInputs.set(alternate.value, Object.freeze({ ...input, plan }));
      restoreFree ??= alternate.value;
      return undefined;
    };
    if (restoreTrial !== undefined) {
      const failed = recordRestoreFree(restoreTrial.input, restoreTrial.incumbent);
      if (failed !== undefined) return { kind: "failure", failure: failed };
    }
    /** Close and record one sprite construction on top of a full-entry recipe. */
    const projectSprite = (
      base: SizeCandidateInput["plan"],
      suffix: string,
      steps: { readonly spriteCoordinates?: true; readonly spritePointers?: true },
    ): { readonly kind: "failure"; readonly failure: ServiceFailure } | undefined => {
      if (reference.kind !== "feasible") return undefined;
      if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
      const projected = closeRebuildable({
        checked: source.value,
        reference,
        optimizationFacts: sizeFacts,
        plan: Object.freeze({
          ...base,
          id: `${base.id}${suffix}`,
          sourceFacts: Object.freeze({ ...base.sourceFacts, ...steps }),
        }),
      });
      if (projected.kind === "failure") return { kind: "failure", failure: projected.failure };
      recordCandidate(projected);
      return undefined;
    };
    // Close the coordinate-only comparison before testing pointer delivery
    // against the best available sprite construction.
    for (const [eligible, kind, suffix] of [
      [considerSpriteCoordinates, "spriteCoordinates", ":sprite-coordinates"],
      [considerSpritePointers, "spritePointers", ":sprite-pointers"],
    ] as const) {
      const base = fullTrial?.plan ?? fullFallback;
      if (!eligible || base === undefined) continue;
      const failed = projectSprite(base, suffix, { [kind]: true });
      if (failed !== undefined) return failed;
    }
    // A step is kept only when it alone makes the program smaller, but the two
    // sprite steps can save together what neither saves alone: their combined
    // code reduction can remove a whole alignment gap in front of the sprite
    // data. When the coordinate step was not kept, pointer delivery was priced
    // without it and the two were never built together, so offer that one pair
    // too. The pair goes through the same closure and observer checks as each
    // step, and the ordinary cost rule decides whether it is kept.
    const spriteBase = fullTrial?.plan ?? fullFallback;
    if (
      considerSpriteCoordinates &&
      considerSpritePointers &&
      spriteBase !== undefined &&
      spriteBase.sourceFacts.spriteCoordinates !== true
    ) {
      // A base that already kept pointer delivery only needs the coordinates.
      const failed = projectSprite(
        spriteBase,
        spriteBase.sourceFacts.spritePointers === true
          ? ":sprite-coordinates"
          : ":sprite-coordinates:sprite-pointers",
        { spriteCoordinates: true, spritePointers: true },
      );
      if (failed !== undefined) return failed;
    }
    const rowBase = fullTrial?.plan ?? fullFallback;
    let fillBase = rowBase;
    if (rowLoops.length > 0 && rowBase !== undefined && reference.kind === "feasible") {
      if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
      const rows = closeRebuildable({
        checked: source.value,
        reference,
        optimizationFacts: sizeFacts,
        plan: Object.freeze({
          ...rowBase,
          id: `${rowBase.id}:raw-ordinal-rows`,
          sourceFacts: Object.freeze({ ...rowBase.sourceFacts, rawOrdinalRows: rowLoops }),
        }),
      });
      if (rows.kind === "failure") return { kind: "failure", failure: rows.failure };
      recordCandidate(rows);
      if (rows.kind === "complete") fillBase = rows.value.plan;
    }
    if (screenFills.length > 0 && fillBase !== undefined && reference.kind === "feasible") {
      if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
      const fillInput = {
        checked: source.value,
        reference,
        optimizationFacts: sizeFacts,
        plan: Object.freeze({
          ...fillBase,
          id: `${fillBase.id}:ordered-screen-fill`,
          sourceFacts: Object.freeze({
            ...fillBase.sourceFacts,
            orderedScreenFills: screenFills,
          }),
        }),
      };
      const fill = closeRebuildable(fillInput);
      if (fill.kind === "failure") return { kind: "failure", failure: fill.failure };
      recordCandidate(fill);
      const suffix =
        fill.kind === "complete" && fill.value.observers.originalSpriteLayout
          ? suffixSpriteReservation(fill.value.shared.layout, source.value.profile)
          : undefined;
      if (fill.kind === "complete" && suffix !== undefined) {
        const packed = trySuffixSpriteCandidate(
          fillInput,
          fill.value,
          suffix.reservation,
          suffix.suffixId,
        );
        if (packed.kind === "failure") return { kind: "failure", failure: packed.failure };
        recordCandidate(packed);
        if (
          packed.kind === "complete" &&
          screenFills.length === 1 &&
          screenFills[0]?.cells === 1000
        ) {
          if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
          const pointersInput = {
            ...fillInput,
            plan: Object.freeze({
              ...fillInput.plan,
              id: `${fillInput.plan.id}:two-pointers`,
              sourceFacts: Object.freeze({
                ...fillInput.plan.sourceFacts,
                orderedScreenFillUsesPointers: true as const,
              }),
            }),
          };
          const pointers = closeRebuildable(pointersInput);
          if (pointers.kind === "failure") return { kind: "failure", failure: pointers.failure };
          recordCandidate(pointers);
          if (pointers.kind === "complete") {
            const packedPointers = trySuffixSpriteCandidate(
              pointersInput,
              pointers.value,
              suffix.reservation,
              suffix.suffixId,
            );
            if (packedPointers.kind === "failure")
              return { kind: "failure", failure: packedPointers.failure };
            recordCandidate(packedPointers);
          }
        }
      }
    }
    // Offer the fills of fixed arrays on top of the smallest candidate that can
    // be rebuilt, so later steps such as known-Y reuse still apply to it. The
    // reference keeps every loop, so a refused fill costs only this candidate.
    const objects = [...sizeFacts.functions.values()][0]?.objects;
    const constantFills =
      reference.kind === "feasible" && objects !== undefined
        ? constantFillLoops(source.value.program, objects)
        : [];
    if (constantFills.length > 0 && reference.kind === "feasible") {
      const base = [...feasible.values()]
        .flatMap(({ candidate }) =>
          candidate === undefined ||
          !closedInputs.has(candidate) ||
          candidate.plan.sourceFacts.omitDeadRestore === true
            ? []
            : [candidate],
        )
        .sort(
          (left, right) =>
            left.cost.programBytes - right.cost.programBytes ||
            Buffer.compare(Buffer.from(left.plan.id), Buffer.from(right.plan.id)),
        )[0];
      // Restoration is only removed from a build with the same loops, whose startup can be
      // compared. So the build it was removed from gets the fills too, also when it is not the
      // smallest. The fills are judged against the build made from the same input.
      const removable = restoreFree === undefined ? undefined : restoreTrial?.built;
      for (const extended of new Set([base, removable])) {
        const input = extended === undefined ? undefined : closedInputs.get(extended);
        if (extended === undefined || input === undefined) continue;
        const filled = closeFillCandidate(input, constantFills, closeRebuildable, () =>
          isCancelled(options.signal),
        );
        if (filled === "cancelled") return { kind: "failure", failure: cancelled() };
        if (filled.kind === "failure") return { kind: "failure", failure: filled.failure };
        recordCandidate(gateFillCandidate(mode, extended.cost, filled));
        const filledInput = filled.kind === "complete" ? closedInputs.get(filled.value) : undefined;
        if (extended !== removable || filled.kind !== "complete" || filledInput === undefined)
          continue;
        const failed = recordRestoreFree(filledInput, filled.value);
        if (failed !== undefined) return { kind: "failure", failure: failed };
      }
    }
    // An unsupported transformation must not reject otherwise legal source.
    // Reuse the exact canonical objects only after their final observer checks;
    // reconstructed recipes cannot claim this identity proof. This fallback is
    // deliberately absent whenever a transformed recipe closed at first.
    const enterCanonicalFallback = (): PreparedBuildFailure | undefined => {
      if (reference.kind !== "feasible") return undefined;
      // The proof reference keeps whole-function lifetimes for its candidates.
      // Published unchanged, the canonical program takes the same narrowed
      // occupancy as the direct build when the mode's own ordering prefers it,
      // so an optimized fallback does not hold more private storage than the
      // unoptimized one for nothing. Narrowing moves homes, which can change
      // later layout choices, so a form the mode cannot prove better, or one
      // with more code, keeps the declared lifetimes instead.
      const narrowed = closeCanonicalStorage(
        source.value,
        optimizationFacts,
        undefined,
        false,
        undefined,
        true,
      );
      if (narrowed.kind === "failure") return narrowed;
      // The rebuild is optional: a placement-dependent refusal keeps the reference.
      const rebuilt =
        narrowed.kind === "complete" ? closeCanonicalReference(narrowed.value, true) : reference;
      if (rebuilt.kind === "failure") return rebuilt;
      const canonical =
        rebuilt.kind === "feasible" && betterCanonical(mode, rebuilt, reference)
          ? rebuilt
          : reference;
      const observers = validateSizeObservers({
        checked: source.value,
        reference: canonical,
        candidate: { lowered: canonical.checked.lowered, shared: canonical.shared },
      });
      if (observers.kind !== "complete")
        return {
          kind: "failure",
          failure: failure("compiler", [
            projectDiagnostic("COMPILER_INCOMPLETE", observers.reason, observers.source),
          ]),
        };
      const id = `${source.value.snapshot.inputSha256}:${source.value.profile.id}:canonical`;
      const cost = sizeCostVector(
        canonical.shared.layout,
        canonical.shared.certificate.certificate,
      );
      feasible.set(id, {
        pipeline: canonical.checked,
        shared: canonical.shared,
        diagnostics: canonical.diagnostics,
        cost,
      });
      evidenceCandidates.push({ id, feasibility: { kind: "feasible", vector: cost } });
      const retained = tryRetainedAddressFallback(source.value, reference, baseFacts);
      if (retained?.kind === "failure") return retained;
      if (retained !== null) {
        const retainedId = `${id}:retained-high-address`;
        const retainedCost = sizeCostVector(
          retained.shared.layout,
          retained.shared.certificate.certificate,
        );
        feasible.set(retainedId, {
          pipeline: retained.checked,
          shared: retained.shared,
          diagnostics: retained.diagnostics,
          cost: retainedCost,
        });
        evidenceCandidates.push({
          id: retainedId,
          feasibility: { kind: "feasible", vector: retainedCost },
        });
      }
      return undefined;
    };
    if (feasible.size === 0) {
      const failed = enterCanonicalFallback();
      if (failed !== undefined) return failed;
    }
    /** Cost a plain build for the frontier. */
    const plainEntry = ({ checked, shared, diagnostics }: FeasibleReference) => ({
      pipeline: checked,
      shared,
      diagnostics,
      cost: sizeCostVector(shared.layout, shared.certificate.certificate),
      plain: true as const,
    });
    const directEntry = direct.kind === "feasible" ? plainEntry(direct) : undefined;
    if (feasible.size === 0 && directEntry === undefined) {
      // Only balanced is anchored to the direct build; the other modes keep
      // reporting the optimized reference's own refusal.
      if (mode === "balanced" && direct.kind === "resource-rejected")
        return { kind: "failure", failure: direct.failure };
      if (reference.kind === "resource-rejected")
        return { kind: "failure", failure: reference.failure };
      return { kind: "failure", failure: incompleteStage("size cost selection") };
    }
    // Let a feasible direct build carry the empty optimized frontier through
    // to selection, without making it the incumbent for any construction.
    const directOnly = feasible.size === 0;
    if (directOnly && directEntry !== undefined) feasible.set(directId, directEntry);
    // Prefer Closed Original/full as the validated baseline. Exact canonical
    // reuse enters this set only through the empty-frontier validation above.
    const fallbackBaseline = [...feasible.keys()].sort((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    )[0]!;
    const baselineId =
      baselineRecipe !== undefined && feasible.has(baselineRecipe)
        ? baselineRecipe
        : fallbackBaseline;
    // The size-quality recipe seeds construction and speed admission.
    // Balanced selects against the separate direct build after construction.
    // This order compares files and does not see padding, so the search can miss a build that `size`
    // would choose in the end: one that is only reached from a build whose sole gain is more padding.
    type Costed = readonly [string, { readonly cost: SizeCostVector }];
    const bySize = ([leftId, left]: Costed, [rightId, right]: Costed) => {
      const { kind } = compareKnownOptimizationCosts("size", left.cost, right.cost);
      if (kind === "less") return -1;
      if (kind === "greater") return 1;
      return Buffer.compare(Buffer.from(leftId), Buffer.from(rightId));
    };
    // Later steps start from this build. Of the smallest ones with the very same costs that is the
    // one with the least code: padding hides what it saves until a later step moves the code again.
    const [smallest, ...larger] = [...feasible].sort(bySize);
    let sizeWinnerId = larger
      .filter(([, { cost }]) => isDeepStrictEqual(cost, smallest![1].cost))
      .reduce(
        (best, entry) => (layoutCodeBytes(entry[1]) < layoutCodeBytes(best[1]) ? entry : best),
        smallest!,
      )[0];
    const incumbent = feasible.get(sizeWinnerId)!;
    const returnBase = directOnly ? undefined : (incumbent.candidate?.plan ?? fullFallback);
    if (
      comparisonTailReturns.length > 0 &&
      returnBase?.loopPolicy === "original" &&
      !returnBase.id.split(":").includes("earlier-sprite")
    ) {
      if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
      // Reclose the body through ordinary placement; the earlier packed tuple
      // remains a separately selectable incumbent at its actual cost.
      const returnInput = {
        checked: source.value,
        reference,
        optimizationFacts: sizeFacts,
        plan: Object.freeze({
          ...returnBase,
          id: `${returnBase.id.replace(/:sprite-before-suffix$/u, "")}:comparison-tail-return`,
          sourceFacts: Object.freeze({
            ...returnBase.sourceFacts,
            comparisonTailReturns: Object.freeze(comparisonTailReturns),
          }),
        }),
      };
      /** Admit each placement against the same incumbent, then rank admitted peers by size policy. */
      const recordReturnTrial = (candidate: Exclude<SizeCandidateResult, { kind: "failure" }>) => {
        if (candidate.kind === "rejected") {
          recordCandidate(candidate);
          return;
        }
        const { plan, cost } = candidate.value;
        if (cost.programBytes >= incumbent.cost.programBytes) return;
        recordCandidate(candidate);
        const comparison = compareOptimizationCosts("size", cost, feasible.get(sizeWinnerId)!.cost);
        if (
          comparison.kind === "less" ||
          ((comparison.kind === "equal" || comparison.kind === "incomparable") &&
            Buffer.compare(Buffer.from(plan.id), Buffer.from(sizeWinnerId)) < 0)
        )
          sizeWinnerId = plan.id;
      };
      const alternate = validateApplicationCandidateStartup(
        incumbent.shared,
        closeSizeCandidate(returnInput),
      );
      if (alternate.kind === "failure") return { kind: "failure", failure: alternate.failure };
      recordReturnTrial(alternate);
      if (alternate.kind === "complete") {
        // A shorter return can still leave loaded fill. Reprice the existing
        // bounded suffix alternative when the original winner used one.
        const suffix =
          returnBase.id.endsWith(":sprite-before-suffix") &&
          alternate.value.observers.originalSpriteLayout
            ? suffixSpriteReservation(alternate.value.shared.layout, source.value.profile)
            : undefined;
        if (suffix !== undefined) {
          const packed = validateApplicationCandidateStartup(
            incumbent.shared,
            trySuffixSpriteCandidate(
              returnInput,
              alternate.value,
              suffix.reservation,
              suffix.suffixId,
            ),
          );
          if (packed.kind === "failure") return { kind: "failure", failure: packed.failure };
          recordReturnTrial(packed);
        }
      }
    }
    // These follow-up constructions start from the mode-independent size-quality
    // incumbent and run in every mode, so each mode discovers the same candidates.
    {
      const rowIncumbent = feasible.get(sizeWinnerId)!;
      let heldRowWinner: ClosedSizeCandidate | undefined;
      let savedGuardWinner: ClosedSizeCandidate | undefined;
      const plan = rowIncumbent.candidate?.plan;
      const fills = plan?.sourceFacts.orderedScreenFills ?? [];
      const rows = heldRawRows(
        rowLoops.filter((row) => fills.some(({ loop }) => loop.function === row.function)),
      );
      if (rows.length > 0 && plan?.id.endsWith(":sprite-before-suffix")) {
        if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
        const rowInput = {
          checked: source.value,
          reference,
          optimizationFacts: sizeFacts,
          plan: Object.freeze({
            ...plan,
            id: `${plan.id.replace(/:sprite-before-suffix$/u, "")}:held-raw-rows`,
            sourceFacts: Object.freeze({ ...plan.sourceFacts, heldRawRows: Object.freeze(rows) }),
          }),
        };
        const ordinary = validateApplicationCandidateStartup(
          rowIncumbent.shared,
          closeSizeCandidate(rowInput),
        );
        if (ordinary.kind === "failure") return { kind: "failure", failure: ordinary.failure };
        if (
          ordinary.kind === "rejected" ||
          ordinary.value.cost.programBytes < rowIncumbent.cost.programBytes
        )
          recordCandidate(ordinary);
        if (ordinary.kind === "complete" && ordinary.value.observers.originalSpriteLayout) {
          const suffix = suffixSpriteReservation(
            ordinary.value.shared.layout,
            source.value.profile,
          );
          if (suffix !== undefined) {
            const packed = validateApplicationCandidateStartup(
              rowIncumbent.shared,
              trySuffixSpriteCandidate(
                rowInput,
                ordinary.value,
                suffix.reservation,
                suffix.suffixId,
              ),
            );
            if (packed.kind === "failure") return { kind: "failure", failure: packed.failure };
            if (
              packed.kind === "rejected" ||
              packed.value.cost.programBytes < rowIncumbent.cost.programBytes
            ) {
              recordCandidate(packed);
              if (packed.kind === "complete") heldRowWinner = packed.value;
            }
          }
        }
      }
      if (heldRowWinner !== undefined) {
        const base = heldRowWinner;
        const guards = source.value.program.semantic.functions.filter(
          (fn) => inputGuardShape(fn) !== undefined,
        );
        if (guards.length > 0) {
          if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
          const guardInput = {
            checked: source.value,
            reference,
            optimizationFacts: sizeFacts,
            plan: Object.freeze({
              ...base.plan,
              id: `${base.plan.id.replace(/:sprite-before-suffix$/u, "")}:saved-input-guards`,
              sourceFacts: Object.freeze({
                ...base.plan.sourceFacts,
                inputGuardFunctions: Object.freeze(guards),
              }),
            }),
          };
          const winner = (result: Exclude<SizeCandidateResult, { kind: "failure" }>) => {
            if (
              result.kind === "rejected" ||
              result.value.cost.programBytes < base.cost.programBytes
            )
              recordCandidate(result);
          };
          const ordinary = validateApplicationCandidateStartup(
            base.shared,
            closeSizeCandidate(guardInput),
          );
          if (ordinary.kind === "failure") return { kind: "failure", failure: ordinary.failure };
          winner(ordinary);
          if (ordinary.kind === "complete" && ordinary.value.observers.originalSpriteLayout) {
            const suffix = suffixSpriteReservation(
              ordinary.value.shared.layout,
              source.value.profile,
            );
            if (suffix !== undefined) {
              const packed = validateApplicationCandidateStartup(
                base.shared,
                trySuffixSpriteCandidate(
                  guardInput,
                  ordinary.value,
                  suffix.reservation,
                  suffix.suffixId,
                ),
              );
              if (packed.kind === "failure") return { kind: "failure", failure: packed.failure };
              winner(packed);
              if (
                packed.kind === "complete" &&
                packed.value.cost.programBytes < ordinary.value.cost.programBytes &&
                [...feasible.entries()].every(
                  ([id, entry]) =>
                    id === packed.value.plan.id ||
                    packed.value.cost.programBytes < entry.cost.programBytes,
                )
              )
                savedGuardWinner = packed.value;
            }
          }
        }
      }
      if (savedGuardWinner !== undefined) {
        if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
        let actorWinner: ClosedSizeCandidate | undefined;
        for (const result of tryActorPublicationCandidates(
          savedGuardWinner,
          source.value,
          reference,
          sizeFacts,
        )) {
          if (result.kind === "failure") return { kind: "failure", failure: result.failure };
          if (
            result.kind === "rejected" ||
            result.value.cost.programBytes < savedGuardWinner.cost.programBytes
          ) {
            recordCandidate(result);
            if (
              result.kind === "complete" &&
              (actorWinner === undefined ||
                result.value.cost.programBytes < actorWinner.cost.programBytes)
            )
              actorWinner = result.value;
          }
        }
        if (actorWinner !== undefined) {
          if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
          let updateWinner: ClosedSizeCandidate | undefined;
          for (const result of tryByteUnitUpdateCandidates(
            actorWinner,
            source.value,
            reference,
            sizeFacts,
          )) {
            if (result.kind === "failure") return { kind: "failure", failure: result.failure };
            if (
              result.kind === "rejected" ||
              result.value.cost.programBytes < actorWinner.cost.programBytes
            ) {
              recordCandidate(result);
              if (
                result.kind === "complete" &&
                (updateWinner === undefined ||
                  result.value.cost.programBytes < updateWinner.cost.programBytes)
              )
                updateWinner = result.value;
            }
          }
          if (updateWinner !== undefined) {
            if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
            for (const result of tryFrameDeliveryCandidates(
              updateWinner,
              actorWinner,
              source.value,
              reference,
              sizeFacts,
            )) {
              if (result.kind === "failure") return { kind: "failure", failure: result.failure };
              if (
                result.kind === "rejected" ||
                result.value.cost.programBytes < updateWinner.cost.programBytes
              )
                recordCandidate(result);
            }
          }
        }
      }
    }
    if (directEntry !== undefined) {
      feasible.set(directId, directEntry);
      evidenceCandidates.push({
        id: directId,
        feasibility: { kind: "feasible", vector: directEntry.cost },
      });
    }
    for (const [id, build] of plainBuilds)
      if (build.kind === "resource-rejected")
        evidenceCandidates.push(referenceRejection(build, id));
    // A byte-identical looped spelling is removed in every mode before any rule
    // winner is taken, so discovery starts from the same distinct frontier.
    const aliases = inactiveStartupAliases(feasible, evidenceCandidates);
    sizeWinnerId = aliases.get(sizeWinnerId) ?? sizeWinnerId;
    const sizeBaselineId = aliases.get(baselineId) ?? baselineId;
    /** Balanced admission against the direct build may use the relative route proof. */
    const proveRoutes: RouteAdmissionProver = (candidate, baseline) => {
      if (directEntry === undefined || baseline.id !== directId) return undefined;
      const challenger = feasible.get(candidate.id);
      if (challenger === undefined) return undefined;
      const record = proveRouteAdmission(
        directEntry.shared.layout.program,
        challenger.shared.layout.program,
      );
      return record === undefined
        ? undefined
        : { baselineCandidateId: directId, candidateId: candidate.id, record };
    };
    // A known-Y rebuild and a predicate-return image start from the winner of every
    // mode's rule, not only this mode's, so each mode discovers and reports the
    // same inventory. Both then enter the frontier as ordinary entrants.
    const seeds = ruleWinnerIds(
      [...feasible.entries()].map(([id, value]) => ({ id, cost: value.cost })),
      directEntry === undefined ? undefined : directId,
      sizeWinnerId,
      proveRoutes,
    );
    for (const id of seeds) {
      const candidate = feasible.get(id)?.candidate;
      const input = candidate === undefined ? undefined : closedInputs.get(candidate);
      const rebuilt = input === undefined ? null : tryKnownYCandidate(input);
      // A seed without restoration proved its startup; the rebuild has to keep exactly that.
      const sibling =
        rebuilt === null || candidate === undefined
          ? null
          : validateApplicationCandidateStartup(candidate.shared, rebuilt);
      if (sibling?.kind === "failure") return { kind: "failure", failure: sibling.failure };
      if (sibling?.kind === "rejected") recordCandidate(sibling);
      if (sibling?.kind !== "complete" || feasible.has(sibling.value.plan.id)) continue;
      // A rebuild that reused nothing is the seed under a second name. With an
      // unknown path the two could never be ordered, and an exact copy would
      // block a decision the seed alone settles, so it is not an entrant.
      if (candidate !== undefined && sameClosedBuild(sibling.value, candidate)) continue;
      const { plan, pipeline, shared, cost } = sibling.value;
      const proved = proofReference(plan, reference);
      if (proved.kind !== "reference") {
        recordCandidate(retryUnavailable(plan, source.value));
        continue;
      }
      const proof = proved.reference;
      feasible.set(plan.id, {
        pipeline,
        shared,
        diagnostics: pipeline.diagnostics,
        cost,
        candidate: sibling.value,
        ...(proof === reference ? {} : { proof }),
      });
      evidenceCandidates.push({ id: plan.id, feasibility: { kind: "feasible", vector: cost } });
    }
    /** Let the predicate-return image of one entrant take part, when it has one. */
    const offerPredicateReturn = (id: string) => {
      const base = feasible.get(id);
      const entrant = base === undefined ? undefined : predicateReturnEntrant(base);
      if (entrant?.kind === "failure") return entrant;
      if (base === undefined || entrant === undefined) return undefined;
      const entrantId = `${id}:predicate-return`;
      const { candidate: _recipe, ...facts } = base;
      feasible.set(entrantId, { ...facts, shared: entrant.shared, cost: entrant.cost });
      evidenceCandidates.push({
        id: entrantId,
        feasibility: { kind: "feasible", vector: entrant.cost },
      });
      return { kind: "offered" as const, id: entrantId };
    };
    for (const id of seeds) {
      const offered = offerPredicateReturn(id);
      if (offered?.kind === "failure") return offered;
    }
    // The canonical program competes as well when nothing closed at first. It
    // enters only now: the later constructions above start from the best
    // recipe, and would not be tried if the canonical program were ahead.
    if (!directOnly && firstAttempts(feasible, directId).length === 0) {
      const failed = enterCanonicalFallback();
      if (failed !== undefined) return failed;
    }
    /** Give every build that takes part, and its row, the cost the mode chooses by. */
    const useChoiceCosts = () => {
      for (const [id, entry] of feasible)
        feasible.set(id, { ...entry, cost: choiceCost(mode, entry.cost, entry.shared.layout) });
      for (const [index, { id, feasibility }] of evidenceCandidates.entries()) {
        const vector = feasible.get(id)?.cost;
        if (feasibility.kind === "feasible" && vector !== undefined)
          evidenceCandidates[index] = { id, feasibility: { kind: "feasible", vector } };
      }
    };
    // The search is over: from here on the mode's own rule compares what it found.
    useChoiceCosts();
    // Judge retry admission against the original first attempts. A later rewrite
    // must not turn an already eligible retry into an incomparable extra build.
    refuseOpenRetries(mode, directId, feasible, evidenceCandidates);
    // These entrants never decide what the others are measured against. The plain build with
    // prepared loop addresses comes last: it has to improve on the best build without them.
    const optionalEntrants = new Set<string>();
    const lastEntrants = new Set<string>();
    for (const [id, build] of plainBuilds) {
      if (build.kind !== "feasible" || id === directId) continue;
      const entrants = id.endsWith(LOOP_ADDRESSES) ? lastEntrants : optionalEntrants;
      const entry = plainEntry(build);
      feasible.set(id, entry);
      evidenceCandidates.push({ id, feasibility: { kind: "feasible", vector: entry.cost } });
      entrants.add(id);
      const offered = offerPredicateReturn(id);
      if (offered?.kind === "failure") return offered;
      if (offered !== undefined) entrants.add(offered.id);
    }
    // Include the canonical fallback as well as accepted recipes. The image
    // still owes its independent placed-code check against that exact seed.
    for (const id of [...feasible.keys()]) {
      const base = feasible.get(id);
      // Retried references still require their producer-bound source observations.
      // Keep that accepted tuple until the independent rewrite proof composes with them.
      if (base === undefined || base.proof !== undefined) continue;
      const entrant = knownValuesEntrant(base);
      if (entrant === undefined) continue;
      const entrantId = `${id}:known-values${entrant.functionOrder === undefined ? "" : ":function-order"}`;
      provers.set(entrantId, entrant.prove);
      (lastEntrants.has(id) ? lastEntrants : optionalEntrants).add(entrantId);
      feasible.set(entrantId, {
        ...base,
        shared: entrant.shared,
        original: { shared: base.shared, withheld: entrant.withheld },
        cost: entrant.cost,
        ...(entrant.faster && { gain: { original: id, faster: entrant.faster } }),
      });
      evidenceCandidates.push({
        id: entrantId,
        feasibility: { kind: "feasible", vector: entrant.cost },
      });
    }
    useChoiceCosts();
    const own = firstAttempts(feasible, directId)
      .filter(([id]) => !optionalEntrants.has(id) && !lastEntrants.has(id))
      .sort(bySize);
    const baseline = (id: string) => (own.some(([known]) => known === id) ? id : own[0]?.[0]) ?? id;
    const main = source.value.program.semantic.main;
    const startupProfile = source.value.profile;
    const outcome = selectWholeProgram({
      mode,
      feasible,
      optionalEntrants,
      lastEntrants,
      evidence: evidenceCandidates,
      directId,
      directFeasible: directEntry !== undefined,
      referenceRejected: reference.kind === "resource-rejected",
      sizeBaselineId: baseline(sizeBaselineId),
      sizeWinnerId: baseline(sizeWinnerId),
      proveRoutes,
      startupGuard: ({ shared: { layout: before } }) =>
        hasReturningStartupLoops(before, startupProfile)
          ? ({ shared: { layout: after } }) =>
              !sameWrappingClearStartup(before, after, startupProfile)
          : undefined,
      startupRefusal: {
        kind: "semantics",
        detail: "Startup capture and restoration equivalence is unproved",
        sourceSites: costSourceSites(main.span),
      },
      scope: `${main.span.sourceId}::main`,
      sourceSites: costSourceSites(main.span),
    });
    if (outcome.kind === "incomplete")
      return { kind: "failure", failure: incompleteStage("startup selection") };
    if (mode === "balanced" && !outcome.resolved && direct.kind === "resource-rejected") {
      const components = outcome.unresolvedComponents.map(tradeoffComponent).join(", ");
      return {
        kind: "failure",
        failure: failure(direct.failure.category, [
          projectDiagnostic(
            "COMPILER_BALANCED_TRADEOFF",
            `Direct lowering does not fit, and the feasible alternatives trade off ${components}; choose --optimization speed or --optimization size`,
            main.span,
          ),
          ...direct.failure.diagnostics,
        ]),
      };
    }
    sizeDecision = outcome.decision;
    const chosen = feasible.get(outcome.decision.selectedCandidateId)!;
    recipe = chosen.plain ? own[0]?.[0] : outcome.decision.selectedCandidateId;
    selectedReference = chosen.proof ?? reference;
    selectedPipeline = chosen.pipeline;
    selectedShared = chosen.shared;
    selectedOriginal = chosen.original;
    selectedDiagnostics = chosen.diagnostics;
    proveSelected =
      outcome.decision.provedGain && provers.get(outcome.decision.selectedCandidateId);
    // Only the selected tuple is published; release every losing tree before
    // artifact assembly and evidence preparation begin.
    feasible.clear();
  }
  if (selectedPipeline === null || selectedShared === null || selectedDiagnostics === null)
    return { kind: "failure", failure: incompleteStage("size cost selection") };
  return {
    kind: "complete",
    value: {
      source,
      plainBuilds,
      direct,
      recipe,
      selectedReference,
      selectedPipeline,
      selectedShared,
      selectedOriginal: selectedOriginal ?? { shared: selectedShared, withheld: new Set() },
      selectedDiagnostics,
      sizeDecision,
      proveSelected,
    },
  };
}

/**
 * Search the program, and build its best recipe once more without the addresses its loops prepare.
 *
 * Preparing an address costs bytes in front of the loop and saves cycles in it, and a mode may put
 * bytes first. Where the mode's own rule ranks the build without them before the other, that one
 * is published. Plain lowering of both programs is always there, so only a recipe is missing.
 *
 * This is not a guarantee for every program: a recipe that loses with the addresses could be the
 * best one without them, and it is not built. Trying every recipe again would rule that out, but
 * can take as long as the first search. Building only the best one again was enough for every
 * program that was compared with a compiler that prepares no addresses.
 */
function searchWithAndWithoutLoopAddresses(
  source: CompleteSource,
  options: BuildOptions,
): SearchedBuildResult {
  const built = searchBuild(source, options);
  const without = source.value.withoutLoopAddresses;
  if (built.kind === "failure" || without === undefined) return built;
  const { recipe, plainBuilds, selectedShared } = built.value;
  const mode = without.snapshot.manifest.optimization;
  const costOf = ({ layout, certificate }: ClosedSizeCandidate["shared"]) =>
    choiceCost(mode, sizeCostVector(layout, certificate.certificate), layout);
  const cost = costOf(selectedShared);
  const pointers = loopWalks(source.value.program).some(({ base }) => base !== null);
  if (mode === "none" || recipe === undefined || !couldRankBehindUnprepared(mode, pointers, cost))
    return built;
  const other = searchBuild({ kind: "complete", value: without }, options, {
    recipe,
    plainBuilds: plainBuilds.filter(([id]) => !id.endsWith(LOOP_ADDRESSES)),
  });
  // It is an extra: where it finds no build, the first one stays.
  if (other.kind === "failure") return built;
  const otherCost = costOf(other.value.selectedShared);
  const unprepared = compareOptimizationCosts(mode, otherCost, cost).kind === "less";
  const [chosen, lost] = unprepared ? [other, built] : [built, other];
  const decision = chosen.value.sizeDecision;
  if (mode !== "size" || decision === undefined || lost.value.sizeDecision === undefined)
    return chosen;
  const search = unprepared ? "with-loop-addresses" : "without-loop-addresses";
  const sizeDecision = withLostSearch(decision, lost.value.sizeDecision, search);
  return { ...chosen, value: { ...chosen.value, sizeDecision } };
}

/** The proof that chose the build, with the place that is faster in its new layout. */
function provedAgain(
  { provedGain }: SizeEvidenceDecision,
  faster: FasterPlace | undefined,
): Pick<SizeEvidenceDecision, "provedGain"> {
  return provedGain && faster ? { provedGain: Object.freeze({ ...provedGain, faster }) } : {};
}

/** Compile, assemble, reconcile and publish one fresh generation. */
async function buildFresh(options: BuildOptions, pinForRun: boolean): Promise<PreparedBuildResult> {
  const checked = await checkSource(options);
  if (checked.kind === "failure") return checked;
  const { snapshot, profile } = checked.value;
  const mode = snapshot.manifest.optimization;
  const searched = searchWithAndWithoutLoopAddresses(checked, options);
  if (searched.kind === "failure") return searched;
  const { source, direct, selectedReference, selectedOriginal, proveSelected } = searched.value;
  let { sizeDecision, selectedShared, selectedPipeline, selectedDiagnostics } = searched.value;
  if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
  // A choice that rests on compared routes keeps the blocks those routes were compared on.
  const shape =
    sizeDecision === undefined || sizeDecision.routeProof !== undefined
      ? undefined
      : finalShape({ pipeline: selectedPipeline, shared: selectedShared, mode });
  // Nor would a build that a proof chose have been chosen without it. The proof holds for one
  // layout, so it is made again for the new one, and without it the build keeps the layout it has.
  const placedFaster = shape && proveSelected?.(shape.shared.layout.program);
  if (
    shape !== undefined &&
    sizeDecision !== undefined &&
    (proveSelected === undefined || placedFaster !== undefined)
  ) {
    selectedShared = shape.shared;
    const proof = provedAgain(sizeDecision, placedFaster);
    sizeDecision = laterBuildDecision(sizeDecision, shape.suffix, shape.cost, proof);
  }
  let { certificate } = selectedShared;
  const { layout: baselineLayout } = selectedShared;
  // Selection may have chosen a different representation than the one the
  // reference proved, so the exact published pair is checked once more here.
  const publishedProof = validateFinalRepresentation(
    selectedPipeline.program,
    profile,
    baselineLayout,
    certificate,
  );
  if (publishedProof.kind !== "valid") {
    return {
      kind: "failure",
      failure:
        publishedProof.kind === "invariant"
          ? failure("compiler", [serviceDiagnostic("COMPILER_LAYOUT", publishedProof.reason)])
          : failure("source", publishedProof.diagnostics),
    };
  }
  const baselineSerialization = serializeAcme({
    layout: baselineLayout,
    certificate: certificate.certificate,
    profile,
  });
  if (baselineSerialization.kind === "error") {
    return {
      kind: "failure",
      failure: failure("compiler", [
        serviceDiagnostic("COMPILER_SERIALIZATION", baselineSerialization.diagnostic),
      ]),
    };
  }
  let placementPublication = {
    layout: baselineLayout,
    serialization: baselineSerialization,
    shared: selectedShared,
  };
  // This is the last optional placement step, after every size-changing image.
  // The accepted construction stays available if any local or source proof fails.
  // Only a source-associated construction can replay the representation observers.
  // One that changes object storage alone was proved against its own direct
  // reference, so replaying it against the optimized one could fail a valid build.
  const placementFacts = selectedPipeline.lowered.program.storageSelection?.sourceFacts;
  if (
    mode !== "none" &&
    selectedReference !== undefined &&
    placementFacts !== undefined &&
    placementFacts.objectOnly !== true
  ) {
    const placementReference = selectedReference;
    const costOf = (at: typeof baselineLayout) =>
      choiceCost(mode, sizeCostVector(at, certificate.certificate), at);
    const before = costOf(placementPublication.layout);
    let placementFailure: ServiceFailure | undefined;
    const ordered = tryPlacedFunctionOrder(
      placementPublication.shared,
      selectedPipeline.lowered.program,
      selectedPipeline.lowered.binder,
      profile,
      (candidate) => {
        const observer = validateSizeObservers({
          checked: source.value,
          reference: placementReference,
          candidate: { lowered: selectedPipeline.lowered, shared: candidate },
        });
        if (observer.kind === "error") {
          placementFailure = failure("compiler", [
            serviceDiagnostic("COMPILER_LAYOUT", observer.reason),
          ]);
          return false;
        }
        if (observer.kind !== "complete") return false;
        const proof = validateFinalRepresentation(
          selectedPipeline.program,
          profile,
          candidate.layout,
          certificate,
        );
        if (proof.kind === "invariant") {
          placementFailure = failure("compiler", [
            serviceDiagnostic("COMPILER_LAYOUT", proof.reason),
          ]);
          return false;
        }
        return proof.kind === "valid" && startupVisibilityFailure(candidate, profile) === null;
      },
    );
    if (placementFailure !== undefined) return { kind: "failure", failure: placementFailure };
    if (ordered !== undefined && sizeDecision !== undefined) {
      const after = costOf(ordered.shared.layout);
      const sameResources =
        before.programBytes === after.programBytes &&
        before.usedBytes === after.usedBytes &&
        JSON.stringify(before.resources) === JSON.stringify(after.resources);
      const routeProof =
        sizeDecision.routeProof === undefined
          ? undefined
          : direct.kind === "feasible"
            ? proveRouteAdmission(direct.shared.layout.program, ordered.shared.layout.program)
            : undefined;
      // Without the proof the image would not have been chosen. Where it does not hold for this
      // order, the image keeps the order that it was proved in.
      const faster = proveSelected?.(ordered.shared.layout.program);
      const encoded =
        sameResources &&
        (sizeDecision.routeProof === undefined || routeProof !== undefined) &&
        (proveSelected === undefined || faster !== undefined)
          ? serializeAcme({
              layout: ordered.shared.layout,
              certificate: certificate.certificate,
              profile,
            })
          : undefined;
      if (encoded?.kind === "complete") {
        placementPublication = {
          layout: ordered.shared.layout,
          serialization: encoded,
          shared: ordered.shared,
        };
        sizeDecision = laterBuildDecision(sizeDecision, ":function-order", after, {
          functionOrder: ordered.proof,
          ...(routeProof === undefined ? {} : { routeProof }),
          ...provedAgain(sizeDecision, faster),
        });
      }
    }
  }
  // Values in registers come last of all, on the lowered program of the build that would be
  // published now. A choice that rests on compared routes keeps the instructions of those routes.
  const held =
    sizeDecision === undefined || sizeDecision.routeProof !== undefined
      ? undefined
      : registerValuesBuild({
          mode,
          pipeline: selectedPipeline,
          original: selectedOriginal,
          shared: placementPublication.shared,
        });
  if (held !== undefined && sizeDecision !== undefined) {
    selectedPipeline = held.pipeline;
    ({ certificate } = held.shared);
    const { shared, serialization } = held;
    placementPublication = { layout: shared.layout, serialization, shared };
    // The proofs so far are about the build it replaces. It brings its own.
    const { functionOrder: _order, provedGain: _gain, ...search } = sizeDecision;
    const decided = held.steps.reduce<SizeEvidenceDecision>(
      (decision, { suffix, cost, ...proof }) => laterBuildDecision(decision, suffix, cost, proof),
      search,
    );
    const { faster } = held;
    const originalCandidateId = search.selectedCandidateId;
    const imageCandidateId = decided.selectedCandidateId;
    sizeDecision =
      faster === undefined
        ? decided
        : { ...decided, provedGain: { originalCandidateId, imageCandidateId, faster } };
  }
  const { layout, serialization } = placementPublication;
  const diagnostics = Object.freeze([
    ...selectedDiagnostics,
    ...rawWriteOwnershipWarnings(selectedPipeline.program, profile, layout),
  ]);
  const discovered = await discoverAcme({
    ...(options.acmePath === undefined ? {} : { explicitPath: options.acmePath }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (discovered.kind === "error") {
    const category = discovered.reason === "cancelled" ? "cancelled" : "tool-discovery";
    return {
      kind: "failure",
      failure: failure(category, [serviceDiagnostic("ACME_DISCOVERY", discovered.diagnostic)]),
    };
  }
  if (!(await prepareOutputRoot(snapshot))) {
    return {
      kind: "failure",
      failure: failure("packaging", [
        serviceDiagnostic("PUBLICATION_ROOT", "The output directory is not a stable project child"),
      ]),
    };
  }
  const rootIdentity = await identifyPublicationRoot(snapshot);
  if (rootIdentity === null) {
    return { kind: "failure", failure: incompleteStage("publication root") };
  }
  const generationId = randomUUID();
  const stagingDirectory = join(snapshot.outDir, `.staging-${generationId}`);
  const assembled = await runAcme({
    tool: discovered.tool,
    stagingDirectory,
    artifactName: snapshot.manifest.name,
    serialization,
    layout,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (assembled.kind === "error") {
    const category = assembled.reason === "cancelled" ? "cancelled" : "assembler";
    return {
      kind: "failure",
      failure: failure(category, [serviceDiagnostic("ACME_EXECUTION", assembled.diagnostic)]),
    };
  }
  const stagingIdentity = await identifyOwnedDirectory(stagingDirectory);
  if (stagingIdentity === null) {
    return {
      kind: "failure",
      failure: failure("recovery-required", [
        serviceDiagnostic(
          "ARTIFACT_STAGING_OWNERSHIP",
          "The compiler staging directory identity could not be retained",
        ),
      ]),
    };
  }
  if (!(await publicationRootMatches(rootIdentity))) {
    const cleaned = await removeOwnedDirectory(stagingDirectory, stagingIdentity);
    return {
      kind: "failure",
      failure: failure("recovery-required", [
        serviceDiagnostic(
          "PUBLICATION_OWNERSHIP",
          cleaned
            ? "The output directory changed while the generation was prepared"
            : "The output directory changed and staging cleanup requires recovery",
        ),
      ]),
    };
  }
  let d64:
    | {
        readonly path: string;
        readonly bytes: Uint8Array;
        readonly sha256: string;
        readonly image: D64Image;
        readonly bootComponentId: string;
      }
    | undefined;
  if (profile.packager.id === "cbm-d64") {
    const bootFile = await readFile(assembled.artifacts.prg.path);
    const image = buildD64Image({
      projectName: snapshot.manifest.name,
      semanticHash: snapshot.inputSha256,
      boot: Object.freeze({
        id: "boot",
        name: encodeD64Name(snapshot.manifest.name),
        loadAddress: 0x0801,
        body: Object.freeze([...bootFile.subarray(2)]),
        aliases: Object.freeze([]),
        destinationCalls: Object.freeze([]),
      }),
      units: selectedPipeline.program.semantic.loadUnits
        .filter((unit) => selectedPipeline.program.reachableLoadUnits.includes(unit.id))
        .map((unit) =>
          Object.freeze({
            id: unit.id,
            name: Object.freeze([...unit.diskName].map((character) => character.charCodeAt(0))),
            loadAddress: 0,
            body: unit.bytes,
            aliases: unit.aliases,
            destinationCalls: Object.freeze([]),
          }),
        ),
    });
    const d64Path = `${snapshot.manifest.name}.d64`;
    await writeFile(join(stagingDirectory, d64Path), image.bytes, { flag: "wx" });
    await rm(assembled.artifacts.prg.path, { force: true });
    d64 = Object.freeze({
      path: d64Path,
      bytes: image.bytes,
      sha256: createHash("sha256").update(image.bytes).digest("hex"),
      image,
      bootComponentId: "boot",
    });
  }
  let evidence;
  try {
    evidence = await prepareEvidence({
      snapshot,
      program: selectedPipeline.program,
      inventory: certificate.inventory,
      certificate: certificate.certificate,
      layout,
      profile,
      tool: discovered.tool,
      artifacts: assembled.artifacts,
      ...(d64 === undefined ? {} : { d64 }),
      stagingDirectory,
      generationId,
      measurements: Object.freeze({
        durationMilliseconds: "Unknown",
        peakRssBytes: "Unknown",
      }),
      ...(sizeDecision === undefined ? {} : { sizeDecision }),
    });
  } catch (error) {
    // Nothing here knows whether the throw was an ordinary I/O failure or a compiler invariant
    // breaking, and the two need opposite responses from whoever reads the output. The cause is
    // therefore carried through on both exits rather than replaced by a fixed sentence; staging
    // cleanup is attempted first either way, because a retained staging directory is the more
    // urgent fact and owns the message when it happens.
    if (!(await removeOwnedDirectory(stagingDirectory, stagingIdentity))) {
      return {
        kind: "failure",
        failure: failure("recovery-required", [
          artifactEvidenceDiagnostic({ error, stagingRetained: true }),
        ]),
      };
    }
    return {
      kind: "failure",
      failure: failure("packaging", [
        artifactEvidenceDiagnostic({ error, stagingRetained: false }),
      ]),
    };
  }
  if (evidence.kind === "error") {
    if (!(await removeOwnedDirectory(stagingDirectory, stagingIdentity))) {
      return {
        kind: "failure",
        failure: failure("recovery-required", [
          serviceDiagnostic(
            "ARTIFACT_EVIDENCE_CLEANUP",
            "Failed evidence left compiler-owned staging that requires recovery",
          ),
        ]),
      };
    }
    return {
      kind: "failure",
      failure: failure("packaging", [serviceDiagnostic("ARTIFACT_EVIDENCE", evidence.diagnostic)]),
    };
  }
  const published = await publishGeneration({
    snapshot,
    generationId,
    stagingDirectory,
    files: evidence.files,
    primaryArtifact: evidence.primaryArtifact,
    buildJsonSha256: evidence.buildJsonSha256,
    pinForRun,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (published.kind === "error") {
    const category: FailureCategory =
      published.reason === "cancelled"
        ? "cancelled"
        : new Set([
              "committed-recovery",
              "current",
              "pin",
              "cleanup",
              "ownership",
              "lock-timeout",
            ]).has(published.reason)
          ? "recovery-required"
          : "packaging";
    return {
      kind: "failure",
      failure: failure(category, [serviceDiagnostic("PUBLICATION_FAILED", published.diagnostic)]),
    };
  }
  return Object.freeze({
    kind: "complete",
    value: Object.freeze({
      profileId: profile.id,
      generation: published.generation,
      pin: published.pin,
      diagnostics,
    }),
  });
}

/** Check a fresh project through target binding and final static-storage closure. */
export async function checkProject(options: CheckOptions = {}): Promise<CheckResult> {
  const started = performance.now();
  const checked = await checkPipeline(options);
  if (checked.kind === "failure") return checked.failure;
  const { program, profile, lowered, certificate, diagnostics } = checked.value;
  const writes = provedRawWrites(program, profile);
  // The direct check has no publication candidate. Close its physical placement only
  // for an actionable address proof; a layout failure supplies no advisory evidence
  // and does not change the existing pre-layout check result.
  const shared =
    writes.length > 0
      ? closeSharedStorage(
          lowered.program,
          lowered.binder,
          certificate,
          profile,
          (preferred) =>
            validateFinalRepresentation(program, profile, preferred.layout, preferred.certificate)
              .kind === "valid" && startupVisibilityFailure(preferred, profile) === null,
        )
      : undefined;
  const warnings =
    shared?.kind === "complete"
      ? rawWriteOwnershipWarnings(program, profile, shared.layout, writes)
      : [];
  return Object.freeze({
    kind: "success",
    snapshotSha256: checked.value.snapshot.inputSha256,
    profileId: profile.id,
    diagnostics: Object.freeze([...diagnostics, ...warnings]),
    measurements: measurements(started),
  });
}

/** Build and atomically publish one fresh, fully reconciled project generation. */
export async function buildProject(options: BuildOptions = {}): Promise<BuildResult> {
  const started = performance.now();
  const built = await buildFresh(options, false);
  if (built.kind === "failure") return built.failure;
  return Object.freeze({
    kind: "success",
    generation: built.value.generation,
    diagnostics: built.value.diagnostics,
    measurements: measurements(started),
  });
}

/** Build, pin and run this invocation's exact new generation in interactive VICE 3.10. */
export async function runProject(options: RunOptions = {}): Promise<RunResult> {
  const started = performance.now();
  const built = await buildFresh(options, true);
  if (built.kind === "failure") return built.failure;
  const pin = built.value.pin;
  if (pin === null) {
    return failure("recovery-required", [
      serviceDiagnostic("RUN_PIN", "The published run generation was not pinned"),
    ]);
  }
  let result: ServiceFailure | null = null;
  const executable = await findVice({
    ...(options.x64scPath === undefined ? {} : { explicitPath: options.x64scPath }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
  });
  if (executable === null) {
    result = failure("tool-discovery", [
      serviceDiagnostic(
        "VICE_DISCOVERY",
        options.x64scPath === undefined
          ? "VICE x64sc was not found on the ordered PATH"
          : "The configured VICE x64sc path is not a canonical executable",
      ),
    ]);
  } else {
    const probe = await probeVice(executable, options.signal);
    if (probe === "cleanup-uncertain") {
      return failure("recovery-required", [
        serviceDiagnostic(
          "VICE_CLEANUP",
          "The owned VICE process could not be confirmed stopped; the generation pin was retained",
        ),
      ]);
    }
    if (probe !== true) {
      result =
        probe === "cancelled"
          ? cancelled()
          : failure("tool-discovery", [
              serviceDiagnostic("VICE_VERSION", "VICE x64sc 3.10 is required"),
            ]);
    } else {
      const launched = await launchVice(
        executable,
        join(pin.directory, pin.primaryArtifact),
        built.value.profileId,
        options.signal,
      );
      if (launched === "cleanup-uncertain") {
        return failure("recovery-required", [
          serviceDiagnostic(
            "VICE_CLEANUP",
            "The owned VICE process could not be confirmed stopped; the generation pin was retained",
          ),
        ]);
      }
      if (launched !== "complete") {
        result =
          launched === "cancelled"
            ? cancelled()
            : failure(launched === "start" ? "emulator-start" : "emulator-runtime", [
                serviceDiagnostic("VICE_EXECUTION", "The owned VICE process did not exit cleanly"),
              ]);
      }
    }
  }
  const released = await releaseGenerationPin(pin);
  if (released.kind === "error") {
    return failure("recovery-required", [
      serviceDiagnostic("RUN_PIN_RELEASE", released.diagnostic),
    ]);
  }
  if (result !== null) return result;
  return Object.freeze({
    kind: "success",
    generation: built.value.generation,
    status: "exited",
    verification: "interactive-unverified",
    diagnostics: built.value.diagnostics,
    measurements: measurements(started),
  });
}

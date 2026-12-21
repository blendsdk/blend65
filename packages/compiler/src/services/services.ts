import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { serializeAcme } from "../artifacts/acme-serializer.js";
import type { AcmeSerializationResult } from "../artifacts/acme-serializer.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { tryC64PredicateReturn } from "../layout/c64-layout.js";
import { comparisonTailReturnSchedule } from "../machine/comparison-tail-return.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { inputGuardShape } from "../machine/input-guard-shape.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import {
  compareOptimizationCosts,
  selectFeasibleBalancedCandidate,
  selectOptimizationCandidate,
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
import { closeWholeProgram } from "../semantic/whole-program.js";
import { collectSourceLoopNesting, deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { heldRawRows, orderedScreenFills, rawOrdinalRows } from "../semantic/ordered-raw-writes.js";
import { selectTargetProfile } from "../target/profile.js";
import { runAcme } from "../tools/acme.js";
import { discoverAcme } from "../tools/discovery.js";
import { artifactEvidenceDiagnostic } from "./artifact-evidence-diagnostic.js";
import { tryBorrowedFill } from "./borrowed-fill-selection.js";
import { prepareEvidence, sizeCostVector } from "./evidence.js";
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
  tryShorterRasterDispatch,
  trySharedRasterPalette,
} from "./shared-storage.js";
import { tryRetainedAddressFallback } from "./size-fallback-address.js";
import { knownYSelection, tryKnownYCandidate } from "./size-known-y.js";
import { proveRouteAdmission } from "./route-admission.js";
import { tryActorPublicationCandidates } from "./size-actor-publication.js";
import { tryByteUnitUpdateCandidates } from "./size-byte-unit-updates.js";
import { tryFrameDeliveryCandidates } from "./size-frame-delivery.js";
import { collapseInactiveStartups } from "./size-startup-alias.js";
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
import {
  closeCanonicalObjectStorage,
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  hasReturningStartupLoops,
  sameWrappingClearStartup,
  sizeSelectionPlans,
  tryDeadRestoreCandidate,
  tryEarlierSpriteCandidate,
  trySuffixSpriteCandidate,
  tryWrappingResultClearCandidate,
  validateApplicationCandidateStartup,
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

type PreparedBuildResult =
  | { readonly kind: "complete"; readonly value: PreparedBuild }
  | { readonly kind: "failure"; readonly failure: ServiceFailure };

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
  return Object.freeze({
    kind: "complete",
    value: Object.freeze({
      snapshot: Object.freeze({ ...selectedSnapshot, ...analyzed.inputs }),
      resourceSpans: resourceSourceSpans(analyzed.program),
      profile: selected.profile,
      program: closed.program,
      ...(selectedSnapshot.manifest.optimization !== "none"
        ? { loopNesting: collectSourceLoopNesting(closed.program, analyzed.program) }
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
    }),
  });
}

/** Checking keeps the direct pre-layout storage proof regardless of manifest preference. */
async function checkPipeline(options: BuildOptions): Promise<PipelineResult> {
  const source = await checkSource(options);
  if (source.kind === "failure") return source;
  const canonical = closeCanonicalStorage(source.value);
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
function layoutCodeBytes(reference: FeasibleReference): number {
  return reference.shared.layout.intervals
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
 * Validate and serialize the optional layout without replacing the accepted
 * canonical build until every candidate-only check has passed.
 */
function tryRasterDispatchPublication(
  checked: CheckedSourceInput,
  reference: Extract<CanonicalReferenceOutcome, { readonly kind: "feasible" }>,
  serialization: Extract<AcmeSerializationResult, { readonly kind: "complete" }>,
) {
  const { profile, lowered, program } = reference.checked;
  const original = reference.shared;
  const fallback = { layout: original.layout, serialization };
  const alternate = tryShorterRasterDispatch(original, lowered.program, lowered.binder, profile);
  if (alternate === original) return fallback;
  const { layout, certificate } = alternate;
  // The three bytes become padding. The chosen recipe and its cost record
  // are still the same, including any unknown entry-to-return measurement.
  if (
    JSON.stringify(sizeCostVector(layout, certificate.certificate)) !==
      JSON.stringify(sizeCostVector(original.layout, original.certificate.certificate)) ||
    validateSizeObservers({
      checked,
      reference: { ...reference, shared: alternate },
      candidate: { lowered, shared: alternate },
    }).kind !== "complete" ||
    validateFinalRepresentation(program, profile, layout, certificate).kind !== "valid"
  )
    return fallback;
  const encoded = serializeAcme({ layout, certificate: certificate.certificate, profile });
  if (encoded.kind !== "complete") return fallback;

  const accepted = { layout, serialization: encoded };
  // Compare the shared writes with the accepted dispatch image. A comparison
  // between two views of the new layout would never see the removed stores.
  const palette = trySharedRasterPalette(alternate, lowered.program, lowered.binder, profile);
  if (
    palette === alternate ||
    JSON.stringify(sizeCostVector(palette.layout, certificate.certificate)) !==
      JSON.stringify(sizeCostVector(layout, certificate.certificate))
  )
    return accepted;

  const proof = validateFinalRepresentation(program, profile, palette.layout, certificate);
  if (proof.kind === "invariant")
    return {
      kind: "failure" as const,
      failure: failure("compiler", [serviceDiagnostic("COMPILER_LAYOUT", proof.reason)]),
    };
  if (proof.kind !== "valid") return accepted;
  const packed = serializeAcme({
    layout: palette.layout,
    certificate: certificate.certificate,
    profile,
  });
  if (packed.kind !== "complete")
    return {
      kind: "failure" as const,
      failure: failure("compiler", [
        serviceDiagnostic("COMPILER_SERIALIZATION", packed.diagnostic),
      ]),
    };
  return { layout: palette.layout, serialization: packed };
}

/** Price the final predicate-return image as a separate entrant in the existing size decision. */
function tryPredicateReturnPublication(
  pipeline: CanonicalPipeline,
  shared: ClosedSizeCandidate["shared"],
  decision: SizeEvidenceDecision,
) {
  const { program, profile } = pipeline;
  const { layout: incumbent, certificate } = shared;
  if (profile.id !== "c64-pal-prg-kernal-6581") return;
  const layout = tryC64PredicateReturn(incumbent, program);
  if (layout === incumbent) return;
  const before = sizeCostVector(incumbent, certificate.certificate);
  const after = sizeCostVector(layout, certificate.certificate);
  if (
    after.programBytes !== before.programBytes ||
    compareOptimizationCosts("size", before, after).kind !== "greater"
  )
    return;

  const id = `${decision.selectedCandidateId}:predicate-return`;
  const prior = decision.candidates.flatMap(({ id, feasibility }) =>
    feasibility.kind === "feasible" && id !== decision.selectedCandidateId
      ? [{ id, cost: feasibility.vector }]
      : [],
  );
  const selected = selectOptimizationCandidate(
    "size",
    { id: decision.selectedCandidateId, cost: before },
    [...prior, { id, cost: after }],
  );
  if (selected.kind !== "selected" || selected.candidateId !== id || selected.tieBreak !== "none")
    return;
  const proof = validateFinalRepresentation(program, profile, layout, certificate);
  if (proof.kind === "invariant")
    return {
      kind: "failure" as const,
      failure: failure("compiler", [serviceDiagnostic("COMPILER_LAYOUT", proof.reason)]),
    };
  if (proof.kind !== "valid") return;
  const serialization = serializeAcme({ layout, certificate: certificate.certificate, profile });
  if (serialization.kind !== "complete")
    return {
      kind: "failure" as const,
      failure: failure("compiler", [
        serviceDiagnostic("COMPILER_SERIALIZATION", serialization.diagnostic),
      ]),
    };

  const entrant: SizeEvidenceCandidate = {
    id,
    feasibility: { kind: "feasible", vector: after },
  };
  return {
    kind: "complete" as const,
    layout,
    serialization,
    decision: Object.freeze({
      ...decision,
      selectedCandidateId: id,
      candidates: Object.freeze(
        [...decision.candidates, entrant].sort((a, b) =>
          Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)),
        ),
      ),
      incomparableComponents: Object.freeze([]),
      tieBreak: Object.freeze({ kind: "none" as const }),
    }),
  };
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
  const { loopNesting: _loopNesting, ...directSource } = source;
  const checked: CheckedSourceInput =
    source.snapshot.manifest.optimization === "none"
      ? source
      : Object.freeze({
          ...directSource,
          snapshot: Object.freeze({
            ...source.snapshot,
            manifest: Object.freeze({ ...source.snapshot.manifest, optimization: "none" }),
          }),
        });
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

/** Compile, assemble, reconcile and publish one fresh generation. */
async function buildFresh(options: BuildOptions, pinForRun: boolean): Promise<PreparedBuildResult> {
  const source = await checkSource(options);
  if (source.kind === "failure") return source;
  const { snapshot, profile } = source.value;
  const mode = snapshot.manifest.optimization;
  let direct =
    mode === "none" || mode === "balanced" || mode === "speed"
      ? closeDirectBuild(source.value, options.signal)
      : undefined;
  if (direct?.kind === "failure") return direct;
  if (mode === "none" && direct?.kind === "resource-rejected")
    return { kind: "failure", failure: direct.failure };
  // Compare against the complete program a none build publishes,
  // including optional direct-build fills, rather than its earlier construction.
  if (direct?.kind === "feasible") {
    const selected = tryBorrowedFill(direct);
    if (selected.kind === "failure") return selected;
    direct = selected;
  }
  // Speed must be able to keep a priced direct build that beats the optimized
  // frontier. An unpriced or infeasible direct build does not replace the
  // existing size-quality fallback for genuinely unknown timing.
  if (
    mode === "speed" &&
    (direct?.kind === "resource-rejected" ||
      (direct?.kind === "feasible" &&
        sizeCostVector(direct.shared.layout, direct.shared.certificate.certificate).pathCycles.some(
          ({ cycles }) => cycles.kind === "unknown",
        )))
  )
    direct = undefined;
  // The cleaned reference proves changes in optimized constructions. It does
  // not decide which complete representation is the balanced fallback.
  const optimizationFacts =
    mode === "none" ? undefined : deriveOptimizationFacts({ checked: source.value, mode });
  const reference =
    optimizationFacts === undefined
      ? undefined
      : closeBuildReference(source.value, options.signal, optimizationFacts);
  if (reference?.kind === "failure") return reference;
  let selectedPipeline = direct?.kind === "feasible" ? direct.checked : null;
  let selectedShared = direct?.kind === "feasible" ? direct.shared : null;
  let selectedDiagnostics = direct?.kind === "feasible" ? direct.diagnostics : null;
  let sizeDecision: SizeEvidenceDecision | undefined;
  // The canonical form published by the empty-frontier fallback, when it ran.
  let publishedCanonical: FeasibleReference | undefined;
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
    let restoreTrial: { input: SizeCandidateInput; incumbent: ClosedSizeCandidate } | undefined;
    const spriteBlocks =
      source.value.profile.id === "c64-pal-prg-kernal-6581" && reference.kind === "feasible"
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
      if (result.kind === "complete") closedInputs.set(result.value, input);
      return result;
    };
    /** Retain one closed cost or refusal under the exact recipe reported by its owner. */
    const recordCandidate = (candidate: Exclude<SizeCandidateResult, { kind: "failure" }>) => {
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
        feasible.set(plan.id, {
          pipeline: candidate.value.pipeline,
          shared: candidate.value.shared,
          diagnostics: candidate.value.pipeline.diagnostics,
          cost: candidate.value.cost,
          candidate: candidate.value,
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
      const wrappingClear = tryWrappingResultClearCandidate(input, candidate.value);
      if (wrappingClear?.kind === "failure")
        return { kind: "failure", failure: wrappingClear.failure };
      if (wrappingClear !== null) recordCandidate(wrappingClear);
      const earlier = tryEarlierSpriteCandidate(input, candidate.value);
      if (earlier?.kind === "failure") return { kind: "failure", failure: earlier.failure };
      if (earlier !== null) recordCandidate(earlier);
      if (
        source.value.profile.id === "c64-pal-prg-kernal-6581" &&
        reference.kind === "feasible" &&
        plan.loopPolicy === "original" &&
        plan.startupPolicy === "full" &&
        candidate.value.shared.layout.program.functions.length > 1 &&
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
          restoreTrial = { input, incumbent };
      }
    }
    if (restoreTrial !== undefined) {
      if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
      const alternate = tryDeadRestoreCandidate(restoreTrial.input, restoreTrial.incumbent);
      if (alternate.kind === "failure") return { kind: "failure", failure: alternate.failure };
      recordCandidate(alternate);
    }
    // Close the coordinate-only comparison before testing pointer delivery
    // against the best available sprite construction.
    for (const [eligible, kind, suffix] of [
      [considerSpriteCoordinates, "spriteCoordinates", "sprite-coordinates"],
      [considerSpritePointers, "spritePointers", "sprite-pointers"],
    ] as const) {
      const base = fullTrial?.plan ?? fullFallback;
      if (!eligible || base === undefined || reference.kind !== "feasible") continue;
      if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
      const projected = closeRebuildable({
        checked: source.value,
        reference,
        optimizationFacts: sizeFacts,
        plan: Object.freeze({
          ...base,
          id: `${base.id}:${suffix}`,
          sourceFacts: Object.freeze({ ...base.sourceFacts, [kind]: true }),
        }),
      });
      if (projected.kind === "failure") return { kind: "failure", failure: projected.failure };
      recordCandidate(projected);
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
    // An unsupported transformation must not reject otherwise legal source.
    // Reuse the exact canonical objects only after their final observer checks;
    // reconstructed recipes cannot claim this identity proof. This fallback is
    // deliberately absent whenever a transformed recipe is already feasible.
    if (feasible.size === 0 && reference.kind === "feasible") {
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
      publishedCanonical = canonical;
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
    }
    const directId = `${snapshot.inputSha256}:${profile.id}:none`;
    const directEntry =
      direct?.kind === "feasible"
        ? {
            pipeline: direct.checked,
            shared: direct.shared,
            diagnostics: direct.diagnostics,
            cost: sizeCostVector(direct.shared.layout, direct.shared.certificate.certificate),
          }
        : undefined;
    if (feasible.size === 0 && directEntry === undefined) {
      if (direct?.kind === "resource-rejected") return { kind: "failure", failure: direct.failure };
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
    let sizeWinnerId = [...feasible.entries()].sort(([leftId, left], [rightId, right]) => {
      const bytes = left.cost.programBytes - right.cost.programBytes;
      if (bytes !== 0) return bytes;
      for (let index = 0; index < left.cost.resources.length; index += 1) {
        const difference = left.cost.resources[index]!.value - right.cost.resources[index]!.value;
        if (difference !== 0) return difference;
      }
      return Buffer.compare(Buffer.from(leftId), Buffer.from(rightId));
    })[0]![0];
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
    if (mode === "size") {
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
    } else if (direct?.kind === "resource-rejected") {
      evidenceCandidates.push(referenceRejection(direct, directId));
    }
    const selectionBaselineId =
      mode === "balanced" && directEntry
        ? directId
        : mode === "size"
          ? collapseInactiveStartups(feasible, evidenceCandidates, baselineId)
          : sizeWinnerId;
    const baselineEntry = feasible.get(selectionBaselineId)!;
    // A faster startup can sample a different byte across a returning NMI.
    // Check the actual size-quality incumbent before comparing cycle costs,
    // and remove refused recipes from both ranking and tie participation.
    const startupBaseline = baselineEntry.shared.layout;
    if (mode === "speed" && hasReturningStartupLoops(startupBaseline, source.value.profile)) {
      for (const [index, row] of evidenceCandidates.entries()) {
        if (row.id === selectionBaselineId || row.feasibility.kind !== "feasible") continue;
        const challenger = feasible.get(row.id);
        if (!challenger) return { kind: "failure", failure: incompleteStage("startup selection") };
        if (
          sameWrappingClearStartup(startupBaseline, challenger.shared.layout, source.value.profile)
        )
          continue;
        feasible.delete(row.id);
        evidenceCandidates[index] = {
          id: row.id,
          feasibility: {
            kind: "rejected",
            reasons: [
              {
                kind: "semantics",
                detail: "Startup capture and restoration equivalence is unproved",
                sourceSites: costSourceSites(source.value.program.semantic.main.span),
              },
            ],
          },
        };
      }
    }
    // Evidence names the direct baseline even when that build cannot fit and
    // only the remaining feasible competitors participate in selection.
    const recordedBaselineId =
      mode === "balanced"
        ? directId
        : mode === "size" && reference.kind === "resource-rejected"
          ? "reference"
          : selectionBaselineId;
    const selectionBaseline = { id: selectionBaselineId, cost: baselineEntry.cost };
    const competitors = [...feasible.entries()]
      .filter(([id]) => id !== selectionBaselineId)
      .map(([id, value]) => ({ id, cost: value.cost }));
    // The sibling is not in the published inventory until its complete rerun
    // wins. The same relation still needs its actual final layout during that
    // rerun, rather than borrowing the original winner's proof.
    let routeSibling: ClosedSizeCandidate | null = null;
    const proveRoutes: RouteAdmissionProver = (candidate, baseline) => {
      if (mode !== "balanced" || directEntry === undefined || baseline.id !== directId)
        return undefined;
      const challenger =
        feasible.get(candidate.id) ??
        (routeSibling?.plan.id === candidate.id ? routeSibling : undefined);
      if (challenger === undefined) return undefined;
      const record = proveRouteAdmission(
        directEntry.shared.layout.program,
        challenger.shared.layout.program,
      );
      return record === undefined
        ? undefined
        : {
            baselineCandidateId: directId,
            candidateId: candidate.id,
            record,
          };
    };
    // A rejected direct build supplies no comparison vector. Its feasible
    // surrogate is an ordinary entrant, not a new admission threshold.
    const selection =
      mode === "balanced" && directEntry === undefined
        ? selectFeasibleBalancedCandidate([selectionBaseline, ...competitors])
        : selectOptimizationCandidate(mode, selectionBaseline, competitors, proveRoutes);
    if (selection.kind === "none" && direct?.kind === "resource-rejected") {
      const components = selection.incomparableComponents.map(tradeoffComponent).join(", ");
      return {
        kind: "failure",
        failure: failure(direct.failure.category, [
          projectDiagnostic(
            "COMPILER_BALANCED_TRADEOFF",
            `Direct lowering does not fit, and the feasible alternatives trade off ${components}; choose --optimization speed or --optimization size`,
            source.value.program.semantic.main.span,
          ),
          ...direct.failure.diagnostics,
        ]),
      };
    }
    const selectedEntry =
      selection.kind === "selected" ? feasible.get(selection.candidateId) : undefined;
    const selectedOrBaseline =
      selection.kind === "selected" && selectedEntry !== undefined
        ? ([selection.candidateId, selectedEntry] as const)
        : ([selectionBaselineId, baselineEntry] as const);
    // One rebuild of a selected winner may reuse known Y indexes. It is
    // published only when it is strictly cheaper and the mode's own selection
    // over every competitor picks it; an unresolved choice is never decided here.
    let chosen: readonly [string, (typeof selectedOrBaseline)[1]] = selectedOrBaseline;
    const winnerInput =
      selection.kind !== "selected" || selectedOrBaseline[1].candidate === undefined
        ? undefined
        : closedInputs.get(selectedOrBaseline[1].candidate);
    const sibling = winnerInput === undefined ? null : tryKnownYCandidate(winnerInput);
    if (sibling?.kind === "failure") return { kind: "failure", failure: sibling.failure };
    if (sibling?.kind === "rejected") recordCandidate(sibling);
    const admissible =
      sibling?.kind === "complete" &&
      !(
        mode === "speed" &&
        hasReturningStartupLoops(startupBaseline, source.value.profile) &&
        !sameWrappingClearStartup(
          startupBaseline,
          sibling.value.shared.layout,
          source.value.profile,
        )
      )
        ? sibling.value
        : null;
    routeSibling = admissible;
    const published = knownYSelection(
      mode,
      { id: selectionBaselineId, cost: baselineEntry.cost },
      [...feasible.entries()]
        .filter(([id]) => id !== selectionBaselineId)
        .map(([id, value]) => ({ id, cost: value.cost })),
      selection,
      admissible === null ? null : { id: admissible.plan.id, cost: admissible.cost },
      directEntry !== undefined,
      proveRoutes,
    );
    if (published !== selection && sibling?.kind === "complete") {
      recordCandidate(sibling);
      const entry = feasible.get(sibling.value.plan.id);
      if (entry === undefined)
        return { kind: "failure", failure: incompleteStage("known-Y selection") };
      chosen = [sibling.value.plan.id, entry];
    }
    const incomparableComponents =
      published.kind === "selected" ? [] : published.incomparableComponents;
    /** Equal aggregate vectors do not admit an unsafe route into the recorded tie. */
    const admittedTie = (id: string, cost: SizeCostVector): boolean => {
      if (
        mode !== "balanced" ||
        published.kind !== "selected" ||
        published.routeProof === undefined
      )
        return true;
      if (id === selectionBaselineId) return false;
      const admitted = selectOptimizationCandidate(
        "balanced",
        selectionBaseline,
        [{ id, cost }],
        proveRoutes,
      );
      return admitted.kind === "selected" && admitted.candidateId === id;
    };
    const tiedIds =
      published.kind === "selected" && published.tieBreak === "stableId"
        ? [...feasible.entries()]
            .filter(
              ([id, value]) =>
                compareOptimizationCosts(mode, chosen[1].cost, value.cost).kind === "equal" &&
                admittedTie(id, value.cost),
            )
            .map(([id]) => id)
            .sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
        : [];
    const main = source.value.program.semantic.main;
    sizeDecision = Object.freeze({
      id: `${mode}.whole-program`,
      scope: `${main.span.sourceId}::main`,
      mode,
      sourceSites: costSourceSites(main.span),
      closurePoint: "postLayout",
      baselineCandidateId: recordedBaselineId,
      selectedCandidateId: chosen[0],
      candidates: Object.freeze(
        evidenceCandidates.sort((left, right) =>
          Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)),
        ),
      ),
      incomparableComponents: Object.freeze(
        [...incomparableComponents].sort((left, right) => left.localeCompare(right)),
      ),
      tieBreak:
        tiedIds.length > 1
          ? Object.freeze({ kind: "stableId" as const, candidateIds: Object.freeze([...tiedIds]) })
          : Object.freeze({ kind: "none" as const }),
      ...(published.kind !== "selected" || published.routeProof === undefined
        ? {}
        : { routeProof: published.routeProof }),
    });
    selectedPipeline = chosen[1].pipeline;
    selectedShared = chosen[1].shared;
    selectedDiagnostics = chosen[1].diagnostics;
    // Only the selected tuple is published; release every losing tree before
    // artifact assembly and evidence preparation begin.
    feasible.clear();
  }
  if (selectedPipeline === null || selectedShared === null || selectedDiagnostics === null)
    return { kind: "failure", failure: incompleteStage("size cost selection") };
  if (isCancelled(options.signal)) return { kind: "failure", failure: cancelled() };
  const { layout: baselineLayout, certificate } = selectedShared;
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
  const predicate =
    mode === "size" && sizeDecision !== undefined
      ? tryPredicateReturnPublication(selectedPipeline, selectedShared, sizeDecision)
      : undefined;
  if (predicate?.kind === "failure") return predicate;
  if (predicate !== undefined) sizeDecision = predicate.decision;
  const raster =
    predicate === undefined &&
    mode === "size" &&
    !snapshot.manifest.boundsCheck &&
    publishedCanonical !== undefined &&
    selectedPipeline === publishedCanonical.checked &&
    selectedShared === publishedCanonical.shared
      ? tryRasterDispatchPublication(source.value, publishedCanonical, baselineSerialization)
      : undefined;
  if (raster !== undefined && "kind" in raster) return raster;
  const { layout, serialization } = predicate ??
    raster ?? { layout: baselineLayout, serialization: baselineSerialization };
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

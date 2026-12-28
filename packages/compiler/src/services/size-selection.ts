import { isDeepStrictEqual } from "node:util";
import { deriveBooleanExitFacts } from "../machine/boolean-exit-facts.js";
import { comparisonTailEdgesMatch } from "./size-observer-comparison-return.js";
import { privateFrameContinuationProgram } from "./size-private-frame-win.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { C64_STARTUP_STATE_ID, type C64StartupPolicy } from "../layout/startup.js";
import {
  C64_STARTUP_BPL_MAX_BYTES,
  C64_STARTUP_MAX_BORROWED_BYTES,
} from "../layout/startup-borrow-window.js";
import { deriveC64ActiveScreen } from "../machine/active-screen.js";
import { bindMachineProgram } from "../machine/bind.js";
import type { BorrowedFillOrder } from "../machine/borrowed-fill-loop.js";
import { deriveByteComplementFacts } from "../machine/byte-value-availability.js";
import {
  matchesWrappingResultClearPrefix,
  WRAPPING_RESULT_PREFIX_INSTRUCTIONS,
} from "../machine/lower-aggregate-members.js";
import { bindingLabel, machineSuccessors } from "../machine/lower-control.js";
import { lowerMachineProgram } from "../machine/lower.js";
import { unreadTemporaryBytes } from "../machine/dead-byte-store.js";
import { deadTemporaryHomes } from "../machine/optimization-cleanup.js";
import type { DestinationMoves } from "../machine/copy-forward-destinations.js";
import { PROTECTED_ORDER_REFUSAL } from "./size-observer-protected-writes.js";
import type {
  FixedLoopPolicy,
  MachineInstruction,
  MachineProgram,
  MachineSourceFacts,
} from "../machine/machine-types.js";
import { deriveOptimizationFacts, type OptimizationFacts } from "../machine/optimization-facts.js";
import { hasDisplayIndependentStartup } from "../machine/lower-startup.js";
import { helpWithContributors, projectDiagnostic } from "../project/diagnostics.js";
import type { ProjectDiagnostic, ProjectSnapshot, SourceSpan } from "../project/types.js";
import { deriveClosedObjectFacts } from "../semantic/closed-object-facts.js";
import { deriveLocalStorageLifetimes } from "../semantic/local-storage-lifetimes.js";
import { overlappingIrqRootWarnings } from "../semantic/interrupt-domains.js";
import {
  deriveFixedLoopFacts,
  fixedLoopValueBounds,
  type SourceLoopNesting,
} from "../semantic/fixed-loop-facts.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { allocateStorage } from "../storage/allocate.js";
import { closeStorage } from "../storage/closure.js";
import { buildInterference } from "../storage/interference.js";
import { inventoryStorage } from "../storage/inventory.js";
import { sharesExposedByte } from "../storage/run-time-read-protection.js";
import { nmiPrivateStorageRoute } from "../storage/nmi-private-storage.js";
import { selectClosedObjectStorage } from "../storage/selection.js";
import type {
  StorageInventory,
  StoragePlacement,
  StorageRequest,
} from "../storage/storage-types.js";
import { isPalKernalPrg } from "../target/profile.js";
import type { TargetProfile } from "../target/profile.js";
import { C64_RESOURCE_BUDGETS } from "../target/c64-kernal.js";
import {
  embeddedPayloadOverflow,
  layoutResourceWarnings,
  residentDataOverflow,
  sharedRamAllocationFailure,
  sourcePlacementFailure,
  sourceZeroPageOverflow,
  storageResourceWarnings,
} from "./resource-diagnostics.js";
import { sizeCostVector, type SizeCostVector } from "./evidence.js";
import { machineBindingDiagnostic, projectInputSpan } from "./machine-binding-diagnostic.js";
import { validateFinalRepresentation } from "./final-representation-proof.js";
import { validateActorPublication } from "./size-observer-actor-publication.js";
import { expectedStartupEntry, sameFullEntry } from "./size-observer-c64-effects.js";
import { validateInputGuardDelivery } from "./size-observer-input-guards.js";
import { validateZeroPageResidents } from "./size-observer-zero-page-residents.js";
import { startupVisibilityFailure, validateSizeObservers } from "./size-observers.js";
import type { ObserverValidation } from "./size-observers.js";
import { bodiesKeepShape, closeSharedStorage, earlierSpriteReservation } from "./shared-storage.js";
import type {
  PackedLayoutVerdict,
  SharedStorageResult,
  SpriteReservation,
} from "./shared-storage.js";
import type { FailureCategory, ServiceFailure } from "./types.js";
import { reserveZeroPageGlobals } from "./zero-page-globals.js";

/** Checked source retained independently of any successful machine allocation. */
export interface CheckedSourceInput {
  /** Complete immutable source identity, including the selected invocation options. */
  readonly snapshot: ProjectSnapshot;
  /** Exact target facts used by every representation of this source. */
  readonly profile: TargetProfile;
  /** Reachable typed program before canonical function-storage placement. */
  readonly program: WholeProgram;
  /** The whole program as written, only when `program` is a simpler one that does the same. */
  readonly written?: WholeProgram;
  /** The same source without addresses prepared for loops, only when `program` has some. */
  readonly withoutLoopAddresses?: CheckedSourceInput;
  /** Source-only lexical context stamped with this original checked program. */
  readonly loopNesting?: SourceLoopNesting;
  /** Display names carried to lowering without changing semantic identity. */
  readonly bindingNames: ReadonlyMap<string, string>;
  /** Source-associated names and placement locations for resource diagnostics. */
  readonly resourceSpans: ReadonlyMap<string, SourceSpan>;
  /** Read already loaded source bytes without another filesystem observation. */
  readonly sourceText: (span: SourceSpan) => string;
  /** Loading and semantic observations, before machine-specific warnings. */
  readonly diagnostics: readonly ProjectDiagnostic[];
}

/** Successful direct lowering and storage binding, before platform layout. */
export interface CanonicalPipeline extends Omit<CheckedSourceInput, "loopNesting"> {
  /** Exact checked input before this construction added machine/resource observations. */
  readonly checkedSource: CheckedSourceInput;
  /** Explicit retry constructor, whose return visibility must pass before it replaces the default. */
  readonly requestedStartupPolicy?: C64StartupPolicy;
  /** Source and selected-machine observations in their established service order. */
  readonly diagnostics: readonly ProjectDiagnostic[];
  /** Original symbolic machine operations and their finite storage discovery owner. */
  readonly lowered: Extract<ReturnType<typeof lowerMachineProgram>, { readonly kind: "complete" }>;
  /** Closed provisional function storage; final shared layout may rebind its homes. */
  readonly certificate: Extract<ReturnType<typeof closeStorage>, { readonly kind: "complete" }>;
  /** Machine operations bound against that provisional certificate. */
  readonly machine: Extract<ReturnType<typeof bindMachineProgram>, { readonly kind: "complete" }>;
  /** Reference-proved private temporary homes whose stores every layout omits. */
  readonly deadHomes?: ReadonlySet<string>;
  /** Temporary bytes the reference's final lowering never reads; other layouts stay inside it. */
  readonly unreadBytes?: ReadonlySet<string>;
}

/** Only the facts actually produced before a resource rejection; absence means unknown. */
export interface CanonicalPartialFacts {
  /** Source-derived requests, when inventory completed. */
  readonly inventory?: StorageInventory;
  /** Provisional homes, never a substitute for unavailable final intervals. */
  readonly placement?: StoragePlacement;
  /** Complete lowering, when every required operation could be selected. */
  readonly lowered?: CanonicalPipeline["lowered"];
  /** Complete provisional closure, when it was reached. */
  readonly certificate?: CanonicalPipeline["certificate"];
  /** Exact failing request or platform object, when the producer identifies it. */
  readonly objectId?: string | null;
  /** Measured finite demand, only when the rejecting producer reports it. */
  readonly measured?: number;
  /** Available capacity on that same measurement basis. */
  readonly available?: number;
}

/** A specifically identified resource failure, not an unsupported operation or invariant error. */
export interface CanonicalResourceRejection {
  /** The reference is unavailable; another proved representation may still fit. */
  readonly kind: "resource-rejected";
  /** Existing producer which established the resource constraint. */
  readonly stage:
    | "zero-page"
    | "allocation"
    | "storage"
    | "stack"
    | "payload"
    | "layout"
    | "semantics";
  /** Exact existing service result to preserve for direct compilation. */
  readonly failure: ServiceFailure;
  /** Available observations; no invented vector, empty layout or missing-home assumption. */
  readonly facts: CanonicalPartialFacts;
}

/** Direct storage binding or an explicitly classified failure. */
export type CanonicalStorageOutcome =
  | { readonly kind: "complete"; readonly value: CanonicalPipeline }
  | CanonicalResourceRejection
  | { readonly kind: "failure"; readonly failure: ServiceFailure };

/** Canonical layout reference, retained before any optional representation is constructed. */
export type CanonicalReferenceOutcome =
  | {
      /** A complete physical reference is available for later cost and observer comparison. */
      readonly kind: "feasible";
      /** Direct machine and source facts which produced this layout. */
      readonly checked: CanonicalPipeline;
      /** Actual final layout, bound machine and regenerated storage certificate. */
      readonly shared: Extract<SharedStorageResult, { readonly kind: "complete" }>;
      /** Original diagnostic order, including final resource advisories. */
      readonly diagnostics: readonly ProjectDiagnostic[];
      /**
       * The same reference built the way a retried recipe is, closed on first
       * use and then reused; absent on such a reference itself.
       */
      readonly retryReference?: (retry: RetryKind) => CanonicalReferenceOutcome;
      /** Set on a reference that was built for retried recipes. */
      readonly retry?: RetryKind;
    }
  | CanonicalResourceRejection
  | { readonly kind: "failure"; readonly failure: ServiceFailure };

/**
 * How a refused recipe is built once more, with the facts that differ. The name is also the
 * mark in its plan identity.
 *
 * - `separate-reference` keeps private values off every byte a read of a run-time address may
 *   find.
 * - `ordered-reference` does that too, and keeps the order of the stores such a read is compared
 *   against. Keeping the order costs moves the cleanup would like to make, so only a refusal
 *   about the order asks for it.
 */
export const RETRY_FACTS = {
  "ordered-reference": { separateExposed: true, keepDestinationOrder: true },
  "separate-reference": { separateExposed: true },
} as const;

/** One way to build a refused recipe once more. */
export type RetryKind = keyof typeof RETRY_FACTS;

/** Input for the finite whole-program construction frontier. */
export interface SizeSelectionInput {
  /** Checked source and its source-only loop context, independent of allocation. */
  readonly checked: CheckedSourceInput;
}

/** One admitted whole-program construction recipe before any cost decision. */
export interface SizeSelectionPlan {
  /** Stable source and recipe identity derived without executed cost guesses. */
  readonly id: string;
  /** Direct canonical bundle or the complete proved Closed bundle. */
  readonly nonLoopBundle: "direct" | "closed";
  /** One admitted finite loop policy; Original is the only inactive-axis choice. */
  readonly loopPolicy: FixedLoopPolicy;
  /** Full, compact unrolled or compact looped cooperative startup. */
  readonly startupPolicy: C64StartupPolicy;
  /** Complete immutable facts and axis choices consumed by the existing lowerer. */
  readonly sourceFacts: MachineSourceFacts;
  /** Physical, raw, alias and asynchronous obligations remain for final validation. */
  readonly pendingObservers: true;
}

/** One fully closed selected representation, before closed-cost comparison. */
export interface ClosedSizeCandidate {
  /** Exact admitted recipe which produced this representation. */
  readonly plan: SizeSelectionPlan;
  /** Real selected lowering and provisional storage closure. */
  readonly pipeline: CanonicalPipeline;
  /** Final shared layout, re-closed storage and bound machine operations. */
  readonly shared: Extract<SharedStorageResult, { readonly kind: "complete" }>;
  /** Exact final observer acceptance, not an inferred exemption. */
  readonly observers: Extract<ObserverValidation, { readonly kind: "complete" }>;
  /** Continuation-only graph with the proved enemy reversal's impossible edge excluded. */
  readonly frameContinuations?: MachineProgram;
  /** Closed B/R/T vector from that final layout and certificate. */
  readonly cost: SizeCostVector;
}

/** Complete candidate, a whole-tuple rejection, or a terminal internal failure. */
export type SizeCandidateResult =
  | { readonly kind: "complete"; readonly value: ClosedSizeCandidate }
  | {
      /** This recipe cannot be selected; the reference or another tuple may still be. */
      readonly kind: "rejected";
      readonly plan: SizeSelectionPlan;
      /** Validator-compatible hard rejection family. */
      readonly rejectionKind: string;
      readonly reason: string;
      readonly source: SourceSpan | null;
      readonly objectId: string | null;
      /** A private value on the byte of an object a run-time address can reach caused it. */
      readonly sharedByte?: boolean | undefined;
    }
  | {
      /** Invalid producer state or an incomplete mandatory stage is terminal. */
      readonly kind: "failure";
      readonly plan: SizeSelectionPlan;
      readonly failure: ServiceFailure;
    };

/** Construct the unchanged public failure without exposing a partial internal result. */
/** Preserve a proved lowering code, source span and named contributors. */
function loweringDiagnostic(failure: {
  readonly reason: string;
  readonly source: SourceSpan | null;
  readonly code?: "E10143" | "E10273";
  readonly contributors?: readonly string[];
  readonly help?: string;
}): ProjectDiagnostic {
  const message =
    failure.code === "E10273" && !failure.reason.startsWith("Cannot place")
      ? `Cannot place 'VIC field' — ${failure.reason}; change the field address or placement constraint`
      : failure.reason;
  return projectDiagnostic(
    failure.code ?? "COMPILER_LOWERING",
    message,
    failure.source,
    null,
    [],
    helpWithContributors(failure.help, failure.contributors),
  );
}

function terminal(category: FailureCategory, diagnostics: readonly ProjectDiagnostic[]) {
  return Object.freeze({
    kind: "failure" as const,
    failure: Object.freeze({
      kind: "failure" as const,
      category,
      diagnostics: Object.freeze([...diagnostics]),
    }),
  });
}

/** Preserve the established compiler-stage diagnostic for an incomplete mandatory operation. */
function incomplete(stage: string) {
  return terminal("compiler", [
    projectDiagnostic(
      "COMPILER_INCOMPLETE",
      `The ${stage} stage is not complete for this program`,
      null,
    ),
  ]);
}

/** Retain real partial observations without manufacturing a successful reference. */
function rejected(
  stage: CanonicalResourceRejection["stage"],
  failure: ServiceFailure,
  facts: CanonicalPartialFacts = {},
): CanonicalResourceRejection {
  return Object.freeze({ kind: "resource-rejected", stage, failure, facts: Object.freeze(facts) });
}

/**
 * Check the allocator's structural demand contract before interpreting its resource tag.
 * Both source inventory and the complete finite lowering demand must pass: a malformed
 * request is an internal failure, never evidence that another representation might fit.
 * @param requests Complete request array at one producer boundary.
 * @returns Whether every byte count and power-of-two alignment is well formed.
 */
export function validStorageDemands(requests: readonly StorageRequest[]): boolean {
  return requests.every(
    (request) =>
      Number.isInteger(request.bytes) &&
      request.bytes >= 0 &&
      Number.isInteger(request.alignment) &&
      request.alignment > 0 &&
      (request.alignment & (request.alignment - 1)) === 0,
  );
}

/**
 * Assemble one complete selected pipeline with the established diagnostic order.
 * This helper performs no allocation or selection; it only packages already bound owners.
 */
function completedPipeline(
  input: CheckedSourceInput,
  program: WholeProgram,
  profile: TargetProfile,
  lowered: CanonicalPipeline["lowered"],
  certificate: CanonicalPipeline["certificate"],
  machine: CanonicalPipeline["machine"],
  deadHomes?: ReadonlySet<string>,
  startupPolicy?: C64StartupPolicy,
  unreadBytes?: ReadonlySet<string>,
): CanonicalPipeline {
  const irqWarnings = overlappingIrqRootWarnings(program, certificate.irqOverlap);
  const previousWarnings = program.diagnostics ?? [];
  return Object.freeze({
    checkedSource: input,
    ...(startupPolicy === undefined ? {} : { requestedStartupPolicy: startupPolicy }),
    snapshot: input.snapshot,
    profile,
    resourceSpans: input.resourceSpans,
    bindingNames: input.bindingNames,
    sourceText: input.sourceText,
    program,
    lowered,
    certificate,
    machine,
    ...(deadHomes === undefined ? {} : { deadHomes }),
    ...(unreadBytes === undefined ? {} : { unreadBytes }),
    diagnostics: Object.freeze([
      ...input.diagnostics,
      ...previousWarnings,
      ...irqWarnings.filter(
        (warning) =>
          !previousWarnings.some(
            (previous) =>
              previous.code === warning.code &&
              previous.message.split(" has ")[0]?.split(" can ")[0] ===
                warning.message.split(" has ")[0]?.split(" can ")[0],
          ),
      ),
      ...lowered.diagnostics,
      ...storageResourceWarnings(program, profile, certificate.certificate, input.resourceSpans),
    ]),
  });
}

/**
 * Run the existing direct lowering and storage proof from an already checked program.
 * Resource failures remain distinguishable from incomplete lowering, unsafe routes and
 * invalid certificates. Direct callers return the retained failure unchanged.
 * @param input Immutable checked source, independent of canonical allocation success.
 * @param optimizationFacts Optional rules shared by the optimized reference and its candidates.
 * @param startupPolicy Explicit existing constructor for a resource-driven retry.
 * @param metadataOnly Collect authentic observer metadata without changing operation selection.
 * @param borrowedFill Select the alternate direct fill, subject to later physical observer proof.
 * @param narrowLifetimes Give values only the occupancy they need; for builds published as they
 * stand, never for an optimized proof reference.
 * @returns Bound direct machine operations, a resource rejection, or a terminal failure.
 */
export function closeCanonicalStorage(
  input: CheckedSourceInput,
  optimizationFacts?: OptimizationFacts,
  startupPolicy?: C64StartupPolicy,
  metadataOnly = false,
  borrowedFill?: BorrowedFillOrder,
  narrowLifetimes = input.snapshot.manifest.optimization === "none",
): CanonicalStorageOutcome {
  const { program, profile, resourceSpans, snapshot } = input;
  const zeroPageOverflow = sourceZeroPageOverflow(program, profile, resourceSpans);
  if (zeroPageOverflow !== null)
    return rejected("zero-page", terminal("source", [zeroPageOverflow]).failure);
  const reserved = reserveZeroPageGlobals(program, profile.storage);
  if (reserved.kind === "error") {
    const owner = reserved.conflict;
    return terminal("source", [
      projectDiagnostic(
        "E10273",
        `Cannot place '${owner.name?.split(".").at(-1) ?? "zero-page object"}' — explicit placement constraints conflict with occupied storage or the selected zero-page window; change or remove the explicit constraint`,
        resourceSpans.get(`placement:${bindingIdentityKey(owner.id)}`) ??
          resourceSpans.get(bindingIdentityKey(owner.id)) ??
          owner.source,
      ),
    ]);
  }
  const allocationProfile = Object.freeze({
    ...profile,
    storage: Object.freeze({ ...reserved.storage, profileId: profile.id }),
  });
  const preferZeroPage = input.snapshot.manifest.optimization !== "none";
  const inventory = inventoryStorage(reserved.program, { preferZeroPage, optimizationFacts });
  if (!validStorageDemands(inventory.requests)) return incomplete("static storage allocation");
  const interference = buildInterference(inventory);
  const provisional = allocateStorage(inventory, interference, reserved.storage);
  if (provisional.kind === "error")
    return rejected("allocation", incomplete("static storage allocation").failure, {
      inventory,
      objectId: provisional.requestId,
    });
  const placement = provisional.placement;
  const activeScreen = deriveC64ActiveScreen(reserved.program);
  const lower = (facts: OptimizationFacts | undefined) =>
    lowerMachineProgram({
      ...(borrowedFill === undefined ? {} : { borrowedFill }),
      ...(startupPolicy === undefined ? {} : { startupPolicy }),
      ...(snapshot.manifest.optimization !== "none" || metadataOnly
        ? { observerEvidence: true }
        : {}),
      ...(metadataOnly ? { metadataOnly: true as const } : {}),
      ...(narrowLifetimes ? { narrowLifetimes: true as const } : {}),
      ...(facts === undefined ? {} : { optimizationFacts: facts }),
      preferZeroPage: input.snapshot.manifest.optimization !== "none",
      bindingNames: input.bindingNames,
      program: reserved.program,
      c64ActiveScreen: activeScreen,
      placement,
      storageInterference: interference,
      profile: allocationProfile,
      boundsCheck: snapshot.manifest.boundsCheck,
      divisionZeroCheck: snapshot.manifest.divisionZeroCheck,
      sourceText: input.sourceText,
    });
  let lowered = lower(optimizationFacts);
  if (lowered.kind === "error")
    return terminal(lowered.code === undefined ? "compiler" : "source", [
      loweringDiagnostic(lowered),
    ]);
  // The canonical reference decides which private temporary homes no rule keeps
  // readable. Every admitted representation receives that same set, so removing a
  // dead store can never make two layouts structurally disagree.
  let deadHomes: ReadonlySet<string> | undefined;
  if (optimizationFacts !== undefined) {
    const dead = deadTemporaryHomes(lowered.program);
    if (dead.size > 0) {
      const cleaned = lower(Object.freeze({ ...optimizationFacts, deadHomes: dead }));
      if (cleaned.kind === "error")
        return terminal(cleaned.code === undefined ? "compiler" : "source", [
          loweringDiagnostic(cleaned),
        ]);
      lowered = cleaned;
      deadHomes = dead;
    }
  }
  // The lowering binder returns this exact predeclared array on every discovery
  // round. Validate it before closure can interpret an allocation rejection.
  if (!validStorageDemands(lowered.program.requiredStorage))
    return incomplete("static storage closure");
  // Lowering may narrow a declaration's lifetime once its actual accesses are
  // known; closure must certify that lifetime. Every other property, such as a
  // zero-page preference, stays as this build declared it.
  const narrowed = new Map(
    lowered.inventory.requests.map((request) => [request.id, request.lifetime]),
  );
  const certificate = closeStorage(
    Object.freeze({
      ...inventory,
      requests: Object.freeze(
        inventory.requests.map((request) => {
          const lifetime = narrowed.get(request.id);
          return lifetime === undefined || lifetime === request.lifetime
            ? request
            : Object.freeze({ ...request, lifetime });
        }),
      ),
    }),
    reserved.storage,
    lowered.binder,
  );
  if (
    startupPolicy === undefined &&
    snapshot.manifest.optimization === "none" &&
    (lowered.binder.startupStack?.heldBytes ?? 0) > 0 &&
    certificate.kind === "error" &&
    certificate.reason === "stack" &&
    certificate.measured !== undefined &&
    Number.isFinite(certificate.measured)
  ) {
    // A compiler-held status byte must not reject source that fits the existing
    // stored-status constructor. Re-lower the whole tuple, including initializers,
    // rather than removing that byte from an otherwise unchanged certificate.
    // The retry keeps every closure, visibility and resource category exact.
    const stored = closeCanonicalStorage(
      input,
      optimizationFacts,
      "compact-stored",
      metadataOnly,
      borrowedFill,
      narrowLifetimes,
    );
    if (stored.kind === "failure") return stored;
    if (
      (stored.kind === "complete" &&
        stored.value.certificate.certificate.hardwareStackPeak < certificate.measured) ||
      (stored.kind === "resource-rejected" &&
        stored.stage === "stack" &&
        stored.facts.measured !== undefined &&
        stored.facts.measured < certificate.measured)
    )
      return stored;
  }
  if (certificate.kind === "error") {
    if (certificate.reason === "stack" && certificate.measured !== undefined) {
      if (!Number.isFinite(certificate.measured)) {
        const witness = certificate.route ?? [];
        const reentered = witness.findLast((part) => part.startsWith("reentered:"))?.slice(10);
        const handler = program.semantic.functions.find(
          (fn) => bindingIdentityKey(fn.id) === reentered,
        );
        const routeFunctions = new Set(witness);
        const related = (program.interruptRoutes ?? [])
          .filter(
            (route) =>
              routeFunctions.has(bindingIdentityKey(route.handler)) ||
              (handler !== undefined &&
                route.installation.span.sourceId === handler.source.sourceId &&
                route.installation.span.start >= handler.source.start &&
                route.installation.span.end <= handler.source.end),
          )
          .map((route) => ({
            span: route.installation.span,
            message: "Handler selected on this unbounded IRQ route",
          }));
        return terminal("source", [
          projectDiagnostic(
            "E10245",
            "Execution path 'IRQ re-entry' can overlap or consume hardware stack without a static bound — use a bounded interrupt/callback design",
            handler?.source ??
              resourceSpans.get(bindingIdentityKey(program.semantic.main)) ??
              program.semantic.main.span,
            null,
            related,
          ),
        ]);
      }
      const failure = terminal("source", [
        projectDiagnostic(
          "E10238",
          `Target resource budget exceeded for 'hardware stack' — used ${certificate.measured}, available ${certificate.available} on '${profile.id}'`,
          resourceSpans.get(bindingIdentityKey(program.semantic.main)) ??
            program.semantic.main.span,
        ),
      ]).failure;
      return rejected("stack", failure, {
        inventory,
        placement,
        lowered,
        measured: certificate.measured,
        ...(certificate.available === undefined ? {} : { available: certificate.available }),
      });
    }
    const failure = incomplete("static storage closure");
    return certificate.reason === "resource"
      ? rejected("storage", failure.failure, {
          inventory,
          placement,
          lowered,
          objectId: certificate.requestId ?? null,
        })
      : failure;
  }
  const privateNmi = nmiPrivateStorageRoute(certificate.inventory);
  if (privateNmi !== null)
    return terminal("source", [
      projectDiagnostic(
        "E10245",
        `Execution path '${privateNmi.sink.source}' has unbounded private-storage overlap, disallowed unbounded stack use, or unproved generated reentrancy`,
        privateNmi.installation.span,
      ),
    ]);
  const machine = bindMachineProgram(lowered.program, certificate.certificate);
  if (machine.kind === "error")
    return terminal("compiler", [
      machineBindingDiagnostic({
        program: lowered.program,
        defect: machine.defect,
        fallbackSpan:
          resourceSpans.get(bindingIdentityKey(program.semantic.main)) ??
          program.semantic.main.span,
        inputSpan: projectInputSpan(snapshot),
      }),
    ]);
  return Object.freeze({
    kind: "complete",
    value: completedPipeline(
      input,
      reserved.program,
      profile,
      lowered,
      certificate,
      machine,
      deadHomes,
      startupPolicy,
      optimizationFacts === undefined ? undefined : unreadTemporaryBytes(lowered.program),
    ),
  });
}

/**
 * Close the direct platform layout without invoking ACME or publishing artifacts.
 * Only named capacity/placement failures are nonterminal reference rejections;
 * malformed machine state, certificate failures and nonconvergence remain terminal.
 * @param checked Direct storage closure, completed before the driver's cancellation checkpoint.
 * @param candidate A replacement tuple may lose placement proof; only an
 *   optimization candidate may also discard a malformed startup recipe.
 * @param acceptPackedSprite Verify candidate-specific observers before accepting the packed result.
 * @param earlierSprite Optional independently priced reservation of the same lowered sheet.
 * @returns A real physical reference or its exact failure and available partial facts.
 */
export function closeCanonicalReference(
  checked: CanonicalPipeline,
  candidate: boolean | "startup-preference" = false,
  acceptPackedSprite?: (shared: ClosedSizeCandidate["shared"]) => boolean | PackedLayoutVerdict,
  earlierSprite?: SpriteReservation,
): CanonicalReferenceOutcome {
  const { profile, resourceSpans, lowered } = checked;
  const stackCapacity =
    (profile.storage.hardwareStackCapacity ?? 0x100) - (profile.storage.hardwareStackReserve ?? 0);
  if (
    !candidate &&
    checked.snapshot.manifest.optimization === "none" &&
    (lowered.binder.startupStack?.heldBytes ?? 0) > 0 &&
    checked.certificate.certificate.hardwareStackPeak >= C64_RESOURCE_BUDGETS.stackWarning &&
    checked.certificate.certificate.hardwareStackPeak < stackCapacity
  ) {
    // Prefer a lower stack peak near the advisory boundary, but only if the
    // larger constructor also fits the real resident layout. A RAM-tight program
    // keeps its feasible compact tuple and its truthful held-byte warning. At
    // the exact capacity boundary the compact tuple stays selected; only actual
    // overflow below may force the stored construction.
    const stored = closeCanonicalStorage(checked.checkedSource, undefined, "compact-stored");
    if (stored.kind === "failure") return stored;
    if (
      stored.kind === "complete" &&
      stored.value.certificate.certificate.hardwareStackPeak <
        checked.certificate.certificate.hardwareStackPeak
    ) {
      // This is a preference, so a placement-dependent source refusal drops
      // the alternate construction and the original is assessed on its own.
      const reference = closeCanonicalReference(stored.value, "startup-preference");
      if (reference.kind !== "resource-rejected") return reference;
    }
  }
  const facts = {
    inventory: checked.certificate.inventory,
    placement: checked.certificate.placement,
    lowered,
    certificate: checked.certificate,
  };
  const payloadOverflow =
    embeddedPayloadOverflow(lowered.program, profile, resourceSpans) ??
    residentDataOverflow(lowered.program, profile, resourceSpans);
  if (payloadOverflow !== null)
    return rejected("payload", terminal("source", [payloadOverflow]).failure, facts);
  const shared = closeSharedStorage(
    lowered.program,
    lowered.binder,
    checked.certificate,
    profile,
    (preferred) =>
      validateFinalRepresentation(checked.program, profile, preferred.layout, preferred.certificate)
        .kind === "valid" && startupVisibilityFailure(preferred, profile) === null,
    (preferred) => {
      const proof = validateFinalRepresentation(
        checked.program,
        profile,
        preferred.layout,
        preferred.certificate,
      );
      if (proof.kind === "invariant")
        return {
          kind: "terminal",
          failure: terminal("compiler", [projectDiagnostic("COMPILER_LAYOUT", proof.reason, null)])
            .failure,
        };
      if (proof.kind !== "valid") return { kind: "reject" };
      const visibility = startupVisibilityFailure(preferred, profile);
      if (visibility?.kind === "error")
        return {
          kind: "terminal",
          failure: terminal("compiler", [
            projectDiagnostic("COMPILER_LAYOUT", visibility.reason, visibility.source),
          ]).failure,
        };
      if (visibility !== null) return { kind: "reject" };
      const observed = acceptPackedSprite?.(preferred) ?? true;
      return typeof observed === "boolean" ? { kind: observed ? "accept" : "reject" } : observed;
    },
    earlierSprite,
  );
  if (shared.kind === "terminal")
    return Object.freeze({ kind: "failure", failure: shared.failure });
  if (shared.kind === "resource-error")
    return rejected(
      "layout",
      terminal("source", [sharedRamAllocationFailure(shared.used, profile, shared.source)]).failure,
      { ...facts, measured: shared.used },
    );
  if (shared.kind === "error") {
    const failed =
      shared.diagnostic !== undefined
        ? terminal("source", [shared.diagnostic])
        : terminal("compiler", [
            shared.reason === "source-placement" ||
            shared.reason === "vic-visibility" ||
            shared.reason === "character-rom"
              ? sourcePlacementFailure(
                  lowered.program,
                  resourceSpans,
                  shared.objectId,
                  shared.reason,
                  profile,
                )
              : projectDiagnostic(
                  "COMPILER_LAYOUT",
                  `Platform layout failed: ${shared.reason}${shared.objectId === null ? "" : ` (${shared.objectId})`}`,
                  null,
                ),
          ]);
    // These are actual placement/capacity outcomes. Unknown reason strings cannot
    // turn an internal error into an optimization opportunity.
    return shared.reason === "resident-range" ||
      shared.reason === "source-placement" ||
      shared.reason === "vic-visibility" ||
      shared.reason === "character-rom" ||
      (shared.reason === "code-conflict" && shared.objectId === "startup.restore") ||
      // These successors reuse a complete startup construction. Invalid
      // startup data here is an invariant failure, not another recipe to skip.
      (candidate === true &&
        earlierSprite === undefined &&
        checked.lowered.program.storageSelection?.sourceFacts.omitDeadRestore !== true &&
        checked.lowered.program.storageSelection?.sourceFacts.wrappingResultClear === undefined &&
        shared.reason === "invalid-data" &&
        shared.objectId === C64_STARTUP_STATE_ID)
      ? rejected("layout", failed.failure, { ...facts, objectId: shared.objectId })
      : failed;
  }
  // Addresses exist only now, so this is the first point where a constant write
  // can be compared with the actual storage it may cover. An optional
  // representation that fails here is withdrawn and the canonical one still
  // decides the build; the canonical representation itself cannot publish.
  const proof = validateFinalRepresentation(
    checked.program,
    profile,
    shared.layout,
    shared.certificate,
  );
  if (proof.kind === "invariant")
    return terminal("compiler", [projectDiagnostic("COMPILER_LAYOUT", proof.reason, null)]);
  if (proof.kind === "terminal-ram-overlap") {
    const failed = terminal("source", proof.diagnostics);
    return candidate
      ? rejected("layout", failed.failure, { ...facts, objectId: proof.objectId })
      : failed;
  }
  if (proof.kind === "invalid") {
    const failed = terminal("source", proof.diagnostics);
    return candidate ? rejected("semantics", failed.failure, facts) : failed;
  }
  if (checked.requestedStartupPolicy !== undefined) {
    const visibility = startupVisibilityFailure(shared, checked.profile);
    if (visibility !== null) {
      const failed = terminal("compiler", [
        projectDiagnostic("COMPILER_LAYOUT", visibility.reason, visibility.source),
      ]);
      return visibility.kind === "error"
        ? failed
        : rejected("layout", failed.failure, { ...facts, objectId: visibility.objectId });
    }
  }
  return Object.freeze({
    kind: "feasible",
    checked,
    shared,
    diagnostics: Object.freeze([
      ...checked.diagnostics,
      ...layoutResourceWarnings(shared.layout, checked.program, profile, resourceSpans),
    ]),
  });
}

/**
 * Build the restricted canonical object representation for already-proved returned locals.
 * This is an optional construction: no eligible group returns null and keeps the generic
 * reference. The whole tuple is closed and bound, but final observer comparison is the
 * service's responsibility before it may replace the canonical output.
 * @param input Exact checked source shared with the feasible generic reference.
 * @returns Complete object-only pipeline, a resource rejection, a terminal failure or null.
 */
export function closeCanonicalObjectStorage(
  input: CheckedSourceInput,
): CanonicalStorageOutcome | null {
  const prepared = deriveSizeSourceFacts(input);
  const selections = selectClosedObjectStorage(prepared.objects, true);
  if (selections.size === 0) return null;
  const reserved = reserveZeroPageGlobals(input.program, input.profile.storage);
  // The generic reference already proved placement; an impossible object-only
  // reservation is not a second source diagnostic.
  if (reserved.kind === "error") return null;
  const allocationProfile = Object.freeze({
    ...input.profile,
    storage: Object.freeze({ ...reserved.storage, profileId: input.profile.id }),
  });
  const inventory = inventoryStorage(reserved.program, { preferZeroPage: false });
  if (!validStorageDemands(inventory.requests)) return null;
  const functions = new Map(
    [...prepared.functions].map(([fn, facts]) => {
      const storage = selections.get(fn);
      return [fn, storage === undefined ? facts : Object.freeze({ ...facts, storage })] as const;
    }),
  );
  const sourceFacts: MachineSourceFacts = Object.freeze({
    program: input.program,
    functions,
    objectOnly: true,
  });
  const lowered = lowerMachineProgram({
    observerEvidence: true,
    metadataOnly: true,
    bindingNames: input.bindingNames,
    program: reserved.program,
    c64ActiveScreen: deriveC64ActiveScreen(reserved.program),
    profile: allocationProfile,
    logicalStorage: inventory,
    sourceFacts,
    preferZeroPage: false,
    boundsCheck: input.snapshot.manifest.boundsCheck,
    divisionZeroCheck: input.snapshot.manifest.divisionZeroCheck,
    sourceText: input.sourceText,
  });
  if (lowered.kind === "error")
    return Object.freeze({
      kind: "failure",
      failure: terminal(lowered.code === undefined ? "compiler" : "source", [
        loweringDiagnostic(lowered),
      ]).failure,
    });
  if (!validStorageDemands(lowered.program.requiredStorage))
    return Object.freeze({
      kind: "failure",
      failure: incomplete("static storage closure").failure,
    });
  const certificate = closeStorage(lowered.inventory, reserved.storage, lowered.binder);
  if (certificate.kind === "error") {
    if (certificate.reason === "stack" || certificate.reason === "resource")
      return rejected(
        certificate.reason === "stack" ? "stack" : "storage",
        incomplete("static storage closure").failure,
        { inventory: lowered.inventory, lowered },
      );
    return Object.freeze({
      kind: "failure",
      failure: incomplete("static storage closure").failure,
    });
  }
  const machine = bindMachineProgram(lowered.program, certificate.certificate);
  if (machine.kind === "error")
    return Object.freeze({
      kind: "failure",
      failure: terminal("compiler", [
        machineBindingDiagnostic({
          program: lowered.program,
          defect: machine.defect,
          fallbackSpan:
            input.resourceSpans.get(bindingIdentityKey(input.program.semantic.main)) ??
            input.program.semantic.main.span,
          inputSpan: projectInputSpan(input.snapshot),
        }),
      ]).failure,
    });
  return Object.freeze({
    kind: "complete",
    value: completedPipeline(input, reserved.program, input.profile, lowered, certificate, machine),
  });
}

/** Source facts derived once for every admitted bundle and loop policy. */
function deriveSizeSourceFacts(input: CheckedSourceInput) {
  const loops = deriveFixedLoopFacts(input.program, input.loopNesting);
  const objects = deriveClosedObjectFacts(
    input.program,
    input.profile.storage,
    fixedLoopValueBounds(input.program, loops),
  );
  const lifetimes = deriveLocalStorageLifetimes(input.program);
  const functions = new Map(
    input.program.semantic.functions.map((fn) => [
      fn,
      Object.freeze({
        function: fn,
        objects,
        loops: loops.filter((loop) => loop.function === fn),
        lifetimes: new Map([...lifetimes].filter(([, life]) => life.function === fn.id)),
      }),
    ]),
  );
  return {
    loops,
    objects,
    functions,
    displayIndependent: hasDisplayIndependentStartup(input.program, true),
  };
}

/**
 * Enumerate only the fixed whole-program recipe frontier. Missing source patterns keep
 * their ordinary axis choice; no per-site Cartesian product or recursive search is formed.
 * @param input Checked source with its source-only loop context.
 * @returns Deterministic Direct/Closed, loop and startup tuples, at most 42 plans.
 */
export function sizeSelectionPlans(input: SizeSelectionInput): Iterable<SizeSelectionPlan> {
  const checked = input.checked;
  const prepared = deriveSizeSourceFacts(checked);
  const loopPolicies: readonly FixedLoopPolicy[] =
    prepared.loops.length === 0
      ? ["original"]
      : [
          "original",
          "low-byte",
          "x-first",
          "y-first",
          "flat-eight-x-first",
          "flat-eight-y-first",
          "mixed",
        ];
  const startupPolicies: readonly C64StartupPolicy[] = prepared.displayIndependent
    ? ["full", "compact-unrolled", "compact-looped"]
    : ["full"];
  const closedStorage = selectClosedObjectStorage(prepared.objects);
  const functionsFor = (bundle: "direct" | "closed") =>
    new Map(
      [...prepared.functions].map(([fn, facts]) => {
        const storage = bundle === "closed" ? closedStorage.get(fn) : undefined;
        const packet = storage === undefined ? facts : Object.freeze({ ...facts, storage });
        return [
          fn,
          Object.freeze({
            ...packet,
            complements: deriveByteComplementFacts(packet, checked.profile),
          }),
        ] as const;
      }),
    );
  function* plans(): Generator<SizeSelectionPlan> {
    for (const nonLoopBundle of ["direct", "closed"] as const) {
      const functions = functionsFor(nonLoopBundle);
      for (const loopPolicy of loopPolicies) {
        for (const startupPolicy of startupPolicies) {
          yield Object.freeze({
            id: `${checked.snapshot.inputSha256}:${checked.profile.id}:${nonLoopBundle}:${loopPolicy}:${startupPolicy}`,
            nonLoopBundle,
            loopPolicy,
            startupPolicy,
            sourceFacts: Object.freeze({
              program: checked.program,
              functions,
              nonLoopBundle,
              loopPolicy,
              startupPolicy,
            }),
            pendingObservers: true as const,
          });
        }
      }
    }
  }
  return plans();
}

/** Inputs for closing one admitted construction recipe without selecting it. */
export interface SizeCandidateInput {
  /** Checked source shared by the reference and every tuple. */
  readonly checked: CheckedSourceInput;
  /** Canonical feasible or resource-rejected reference retained for final observers. */
  readonly reference: Exclude<CanonicalReferenceOutcome, { readonly kind: "failure" }>;
  /** Exact admitted recipe to build once. */
  readonly plan: SizeSelectionPlan;
  /** Immutable facts shared by every admitted recipe for this source. */
  readonly optimizationFacts?: OptimizationFacts;
}

/** Retain the exact source owner for a selected-tuple resource rejection. */
/** Map an existing resource stage to the costs validator's hard-reason family. */
function rejectionKindForStage(stage: CanonicalResourceRejection["stage"]): string {
  if (stage === "zero-page") return "zeroPage";
  if (stage === "storage") return "sfa";
  if (stage === "stack") return "stack";
  if (stage === "payload") return "memory";
  if (stage === "layout") return "layout";
  // A lost source proof is not a capacity result and must not be read as one.
  if (stage === "semantics") return "semantics";
  return "memory";
}

function candidateRejected(
  plan: SizeSelectionPlan,
  rejectionKind: string,
  reason: string,
  source: SourceSpan | null,
  objectId: string | null = null,
  sharedByte?: boolean,
): SizeCandidateResult {
  const refusal = { kind: "rejected", plan, rejectionKind, reason, source, objectId } as const;
  return Object.freeze({ ...refusal, sharedByte });
}

/**
 * Give a feasible reference its twins for retried recipes, each closed on first use and then
 * reused for every recipe of the program. A twin is a complete reference of its own: the same
 * storage closure, layout and checks, with nothing taken over. Only a resource refusal means
 * there is no such twin; an internal failure stops the build, as it does for the first.
 * @param reference The program's reference.
 * @param close Closes the same reference with the facts of one kind of retry.
 * @returns The reference, with the twins attached when the reference is feasible.
 * @example const reference = withRetryReferences(closeReference(facts), (retry) =>
 *   closeReference(Object.freeze({ ...facts, ...RETRY_FACTS[retry] })));
 */
export function withRetryReferences(
  reference: CanonicalReferenceOutcome,
  close: (retry: RetryKind) => CanonicalReferenceOutcome,
): CanonicalReferenceOutcome {
  if (reference.kind !== "feasible") return reference;
  const closed = new Map<RetryKind, CanonicalReferenceOutcome>();
  const retryReference = (retry: RetryKind): CanonicalReferenceOutcome => {
    const known = closed.get(retry);
    if (known !== undefined) return known;
    const twin = close(retry);
    const own = twin.kind === "feasible" ? Object.freeze({ ...twin, retry }) : twin;
    closed.set(retry, own);
    return own;
  };
  return Object.freeze({ ...reference, retryReference });
}

/** Segments of a plan identity before any construction suffix: source, profile and three axes. */
const PLAN_AXIS_SEGMENTS = 5;

/**
 * How a recipe was built once more, if it was. Its identity carries the mark
 * right after the base recipe, so every construction derived from it carries
 * the mark too.
 * @param plan Admitted recipe, or any build under its identity.
 * @returns The kind of retry, or undefined for a recipe built as first planned.
 * @example const separate = retryOf(candidate.plan) === "separate-reference";
 */
export function retryOf({ id }: Pick<SizeSelectionPlan, "id">): RetryKind | undefined {
  const mark = id.split(":")[PLAN_AXIS_SEGMENTS];
  return mark === "ordered-reference" || mark === "separate-reference" ? mark : undefined;
}

/** The same recipe, marked as proved against the reference of that kind. */
function markRetry(plan: SizeSelectionPlan, retry: RetryKind): SizeSelectionPlan {
  const segments = plan.id.split(":");
  segments.splice(PLAN_AXIS_SEGMENTS, 0, retry);
  return Object.freeze({ ...plan, id: segments.join(":") });
}

/** Refusal of a marked recipe when the reference it belongs with is not there. */
export const RETRY_UNAVAILABLE = "retry reference unavailable";

/** The reference a recipe is proved against, or why it has none. */
export type ProofReference =
  | { readonly kind: "reference"; readonly reference: SizeCandidateInput["reference"] }
  | { readonly kind: "unavailable" }
  | { readonly kind: "failure"; readonly failure: ServiceFailure };

/**
 * The reference a recipe is proved against: the one of its own kind for a
 * marked recipe, the given one otherwise. A marked recipe is never proved
 * against the first reference instead: without the one of its kind it has no
 * reference, and an internal failure while closing that one is passed on.
 * @param plan Admitted recipe, possibly marked.
 * @param reference The program's reference, or already the one of that kind.
 * @returns The reference that belongs with the recipe, or why there is none.
 * @example const proof = proofReference(chosen.plan, reference);
 */
export function proofReference(
  plan: SizeSelectionPlan,
  reference: SizeCandidateInput["reference"],
): ProofReference {
  const retry = retryOf(plan);
  if (retry === undefined || (reference.kind === "feasible" && reference.retry === retry))
    return Object.freeze({ kind: "reference", reference });
  if (reference.kind !== "feasible" || reference.retryReference === undefined)
    return Object.freeze({ kind: "unavailable" });
  const kept = reference.retryReference(retry);
  if (kept.kind === "failure") return Object.freeze({ kind: "failure", failure: kept.failure });
  if (kept.kind !== "feasible") return Object.freeze({ kind: "unavailable" });
  return Object.freeze({ kind: "reference", reference: kept });
}

/**
 * The refusal of a marked recipe that has no reference of its kind.
 * @param plan The marked recipe.
 * @param checked Its checked source.
 * @returns The recipe's rejection.
 * @example recordCandidate(retryUnavailable(plan, checked));
 */
export function retryUnavailable(
  plan: SizeSelectionPlan,
  checked: CheckedSourceInput,
): Extract<SizeCandidateResult, { readonly kind: "rejected" }> {
  return Object.freeze({
    kind: "rejected",
    plan,
    rejectionKind: "layout",
    reason: RETRY_UNAVAILABLE,
    source: checked.program.semantic.main.span,
    objectId: null,
  });
}

/** A recipe paired with its own reference, or why it cannot be. */
type PairedInput =
  | { readonly kind: "paired"; readonly input: SizeCandidateInput }
  | Exclude<SizeCandidateResult, { readonly kind: "complete" }>;

/**
 * Give a recipe the reference it is proved against, with the facts every
 * recipe takes from that reference: its dead homes, its unread bytes and the
 * way it was built. A recipe that is not marked, or whose reference already is
 * the one of its kind, is returned unchanged. A marked recipe without that
 * reference, or without facts to extend, is refused.
 * @param input One recipe with the program's reference.
 * @returns The same recipe paired with its own reference, its refusal, or an internal failure.
 * @example const paired = pairedInput({ ...input, plan: derived });
 */
function pairedInput(input: SizeCandidateInput): PairedInput {
  const proof = proofReference(input.plan, input.reference);
  if (proof.kind === "failure")
    return Object.freeze({ kind: "failure", plan: input.plan, failure: proof.failure });
  if (proof.kind === "reference" && proof.reference === input.reference)
    return Object.freeze({ kind: "paired", input });
  const facts = input.optimizationFacts;
  if (proof.kind === "unavailable" || proof.reference.kind !== "feasible" || facts === undefined)
    return retryUnavailable(input.plan, input.checked);
  const kept = proof.reference;
  // Nothing the first reference decided carries over: its dead homes and
  // unread bytes are replaced by the retry reference's own.
  const { deadHomes: _deadHomes, unreadBytes: _unreadBytes, ...own } = facts;
  return Object.freeze({
    kind: "paired",
    input: Object.freeze({
      ...input,
      reference: kept,
      optimizationFacts: Object.freeze({
        ...own,
        ...(kept.retry && RETRY_FACTS[kept.retry]),
        ...(kept.checked.deadHomes === undefined ? {} : { deadHomes: kept.checked.deadHomes }),
        unreadBytes: kept.checked.unreadBytes ?? new Set<string>(),
      }),
    }),
  });
}

/**
 * A construction that builds on an incumbent is proved against the
 * incumbent's reference: a retried incumbent passes its mark to the recipe.
 */
function followIncumbent(
  input: SizeCandidateInput,
  incumbent: ClosedSizeCandidate,
): SizeCandidateInput {
  const retry = retryOf(incumbent.plan);
  return retry !== undefined && retryOf(input.plan) === undefined
    ? Object.freeze({ ...input, plan: markRetry(input.plan, retry) })
    : input;
}

/** Values a build computed straight into protected variables ahead of compared accesses. */
function crossingsOf(lowered: { readonly destinationMoves?: DestinationMoves }): number {
  return lowered.destinationMoves?.crossings ?? 0;
}

/**
 * Build and close one admitted recipe through the existing storage, layout and observer
 * owners. No cost is guessed and no rejected tuple is repaired into another representation.
 *
 * The cleanup computes a parked value straight into the variable that receives
 * it wherever that is proved, even when this moves a store to protected memory
 * ahead of an access that a read of a run-time address is compared against.
 * The reference does the same, so such a move is harmless when both sides make
 * it. When the order check refuses the pair and either side made such a move,
 * the recipe is built once more, keeping the order.
 *
 * Values that are never in use together may share a byte. When one of them is
 * private and the other can be found by a read of a run-time address, a store to
 * the private one looks like an unexplained change of the other. So does a fill
 * that sets up its own pointer on such a byte. The check then refuses the pair
 * and says why, and the recipe is built once more with the two kept apart.
 *
 * Either way the recipe is marked and compared with a reference built the same
 * way, which is closed once per program. A marked recipe is always built against
 * that reference, never retried, and refused for good if that fails as well. When
 * that reference is refused for resources the first refusal stands; an internal
 * failure while closing it stops the build.
 * @param input Checked source, canonical reference and one admitted plan.
 * @returns The complete closed candidate, one whole-tuple rejection, or a terminal failure.
 * @example const candidate = closeSizeCandidate({ checked, reference, plan });
 */
export function closeSizeCandidate(input: SizeCandidateInput): SizeCandidateResult {
  if (retryOf(input.plan) !== undefined) {
    const paired = pairedInput(input);
    return paired.kind === "paired" ? closeSizeCandidateOnce(paired.input).result : paired;
  }
  const first = closeSizeCandidateOnce(input);
  const kind = retryFor(first, input);
  if (kind === undefined) return first.result;
  const retry = pairedInput({ ...input, plan: markRetry(input.plan, kind) });
  if (retry.kind === "failure") return retry;
  return retry.kind === "paired" ? closeSizeCandidateOnce(retry.input).result : first.result;
}

/** How to build a refused recipe once more, when that can change the answer. */
function retryFor(
  { result, crossings, storage }: ReturnType<typeof closeSizeCandidateOnce>,
  { reference, optimizationFacts }: SizeCandidateInput,
): RetryKind | undefined {
  if (result.kind !== "rejected" || reference.kind !== "feasible") return undefined;
  if (result.reason === PROTECTED_ORDER_REFUSAL)
    return crossings + crossingsOf(reference.checked.lowered) > 0 ? "ordered-reference" : undefined;
  // With the wider lives a recipe stands in for one that needed no second attempt.
  return result.sharedByte === true &&
    optimizationFacts?.widerLives !== true &&
    [storage, reference.shared.certificate].some((layout) => layout && sharesExposedByte(layout))
    ? "separate-reference"
    : undefined;
}

/** What one attempt found out on the way, whether it closed or was refused. */
interface AttemptFacts {
  /** Values the lowering computed straight into a protected variable ahead of a compared access. */
  crossings: number;
  /** Requests and homes of the final layout, once there is one. */
  storage?: Parameters<typeof sharesExposedByte>[0];
}

/**
 * Build and close one recipe exactly as given.
 * @param input Checked source, canonical reference and one admitted plan.
 * @returns The result, with the facts that decide whether to build the recipe once more.
 */
function closeSizeCandidateOnce(input: SizeCandidateInput) {
  const facts: AttemptFacts = { crossings: 0 };
  return { result: closeLoweredCandidate(input, facts), ...facts };
}

/** Build and close one recipe, noting its facts as soon as they are known. */
function closeLoweredCandidate(
  input: SizeCandidateInput,
  facts: AttemptFacts,
): SizeCandidateResult {
  const { checked, plan, optimizationFacts } = input;
  const zeroPageOverflow = sourceZeroPageOverflow(
    checked.program,
    checked.profile,
    checked.resourceSpans,
  );
  if (zeroPageOverflow !== null)
    return Object.freeze({
      kind: "failure",
      plan,
      failure: terminal("source", [zeroPageOverflow]).failure,
    });
  const reserved = reserveZeroPageGlobals(
    checked.program,
    checked.profile.storage,
    plan.sourceFacts.zeroPageResidents?.map(({ address }) => address),
  );
  if (reserved.kind === "error") {
    const owner = reserved.conflict;
    return Object.freeze({
      kind: "failure",
      plan,
      failure: terminal("source", [
        projectDiagnostic(
          "E10273",
          `Cannot place '${owner.name?.split(".").at(-1) ?? "zero-page object"}' — explicit placement constraints conflict with occupied storage or the selected zero-page window; change or remove the explicit constraint`,
          checked.resourceSpans.get(`placement:${bindingIdentityKey(owner.id)}`) ??
            checked.resourceSpans.get(bindingIdentityKey(owner.id)) ??
            owner.source,
        ),
      ]).failure,
    });
  }
  const allocationProfile = Object.freeze({
    ...checked.profile,
    storage: Object.freeze({ ...reserved.storage, profileId: checked.profile.id }),
  });
  const preferZeroPage = checked.snapshot.manifest.optimization !== "none";
  const inventory = inventoryStorage(reserved.program, { preferZeroPage, optimizationFacts });
  if (!validStorageDemands(inventory.requests))
    return Object.freeze({
      kind: "failure",
      plan,
      failure: incomplete("static storage allocation").failure,
    });
  const lowered = lowerMachineProgram({
    observerEvidence: true,
    bindingNames: checked.bindingNames,
    program: reserved.program,
    c64ActiveScreen: deriveC64ActiveScreen(reserved.program),
    profile: allocationProfile,
    logicalStorage: inventory,
    storageInterference: buildInterference(inventory),
    sourceFacts: plan.sourceFacts,
    optimizationFacts:
      input.optimizationFacts ??
      deriveOptimizationFacts({
        checked,
        mode:
          checked.snapshot.manifest.optimization === "none"
            ? "size"
            : checked.snapshot.manifest.optimization,
      }),
    preferZeroPage: checked.snapshot.manifest.optimization !== "none",
    boundsCheck: checked.snapshot.manifest.boundsCheck,
    divisionZeroCheck: checked.snapshot.manifest.divisionZeroCheck,
    sourceText: checked.sourceText,
  });
  if (lowered.kind === "error") {
    // The branch recipe uses ordinary lowering. An unsupported final proof
    // can decline later, but malformed lowering cannot publish an incumbent.
    if (
      plan.sourceFacts.comparisonTailReturns !== undefined ||
      plan.sourceFacts.heldRawRows !== undefined ||
      plan.sourceFacts.inputGuardFunctions !== undefined ||
      plan.sourceFacts.actorPublication !== undefined ||
      plan.sourceFacts.wrappingResultClear !== undefined
    )
      return Object.freeze({
        kind: "failure",
        plan,
        failure: terminal("compiler", [
          projectDiagnostic("COMPILER_INCOMPLETE", lowered.reason, lowered.source),
        ]).failure,
      });
    return candidateRejected(plan, "semantics", lowered.reason, lowered.source);
  }
  facts.crossings = crossingsOf(lowered);
  if (
    plan.sourceFacts.omitDeadRestore === true &&
    lowered.program.c64Startup?.restoreRequired !== false
  )
    return candidateRejected(
      plan,
      "semantics",
      "The selected program does not prove normal restoration unreachable",
      checked.program.semantic.main.span,
    );
  if (!validStorageDemands(lowered.program.requiredStorage))
    return Object.freeze({
      kind: "failure",
      plan,
      failure: incomplete("static storage closure").failure,
    });
  const certificate = closeStorage(lowered.inventory, reserved.storage, lowered.binder);
  if (certificate.kind === "error") {
    if (certificate.reason === "stack" || certificate.reason === "resource")
      return candidateRejected(
        plan,
        certificate.reason === "stack" ? "stack" : "memory",
        certificate.reason === "stack"
          ? `hardware stack demand ${certificate.measured ?? "Unknown"} is unavailable`
          : "selected storage demand does not fit",
        checked.resourceSpans.get(bindingIdentityKey(checked.program.semantic.main)) ?? null,
        certificate.requestId ?? null,
      );
    return Object.freeze({
      kind: "failure",
      plan,
      failure: incomplete("static storage closure").failure,
    });
  }
  const privateNmi = nmiPrivateStorageRoute(certificate.inventory);
  if (privateNmi !== null)
    return candidateRejected(
      plan,
      "sfa",
      "selected private-storage route has unbounded overlap",
      privateNmi.installation.span,
    );
  const machine = bindMachineProgram(lowered.program, certificate.certificate);
  if (machine.kind === "error")
    return Object.freeze({
      kind: "failure",
      plan,
      failure: terminal("compiler", [
        machineBindingDiagnostic({
          program: lowered.program,
          defect: machine.defect,
          fallbackSpan:
            checked.resourceSpans.get(bindingIdentityKey(checked.program.semantic.main)) ??
            checked.program.semantic.main.span,
          inputSpan: projectInputSpan(checked.snapshot),
        }),
      ]).failure,
    });
  const pipeline = completedPipeline(
    checked,
    reserved.program,
    checked.profile,
    lowered,
    certificate,
    machine,
    input.optimizationFacts?.deadHomes,
  );
  let packedObservers: ClosedSizeCandidate["observers"] | undefined;
  const reference = closeCanonicalReference(pipeline, true, (packed) => {
    const result = validateSizeObservers({
      checked,
      reference: input.reference,
      candidate: { lowered: pipeline.lowered, shared: packed },
    });
    if (result.kind === "error")
      return {
        kind: "terminal",
        failure: terminal("compiler", [
          projectDiagnostic("COMPILER_INCOMPLETE", result.reason, result.source),
        ]).failure,
      };
    if (result.kind !== "complete") return { kind: "reject" };
    packedObservers = result;
    return { kind: "accept" };
  });
  if (reference.kind === "feasible") facts.storage = reference.shared.certificate;
  return finishSizeCandidate(input, pipeline, reference, packedObservers);
}

/**
 * Close one earlier placement of the already proved Direct/full sprite image.
 * The incumbent remains a cost entrant. This reuses its lowering and exact
 * source reference; only the layout and dependent storage evidence are rebuilt.
 * @param given Exact checked source and canonical comparison for the incumbent.
 * @param incumbent Completed placement from the original recipe.
 * @returns One separately identified trial, or null when no earlier placement is proposed.
 */
export function tryEarlierSpriteCandidate(
  given: SizeCandidateInput,
  incumbent: ClosedSizeCandidate,
): SizeCandidateResult | null {
  const input = followIncumbent(given, incumbent);
  const { plan, checked } = input;
  if (
    plan.nonLoopBundle !== "direct" ||
    plan.loopPolicy !== "original" ||
    plan.startupPolicy !== "full" ||
    !incumbent.observers.originalSpriteLayout
  )
    return null;
  const reservation = earlierSpriteReservation(incumbent.shared.layout, checked.profile);
  if (reservation === undefined) return null;
  const alternate = Object.freeze({ ...plan, id: `${plan.id}:earlier-sprite` });
  const pipeline = incumbent.pipeline;
  const placed = closeCanonicalReference(pipeline, true, undefined, reservation);
  if (placed.kind === "feasible" && !sameApplicationOrigins(incumbent.shared, placed.shared))
    return candidateRejected(
      alternate,
      "layout",
      "Earlier sprite placement moves application instructions",
      checked.program.semantic.main.span,
      reservation.id,
    );
  return finishSizeCandidate({ ...input, plan: alternate }, pipeline, placed);
}

/** Retain the selected application and initializer entry PCs through an optional layout change. */
function sameApplicationOrigins(
  before: ClosedSizeCandidate["shared"],
  after: ClosedSizeCandidate["shared"],
): boolean {
  const original = before.layout.program.functions;
  const selected = after.layout.program.functions;
  return (
    original.length === selected.length &&
    original.every((fn, index) => {
      const next = selected[index]!;
      return (
        fn.id === next.id &&
        fn.blocks.length === next.blocks.length &&
        fn.blocks.every(
          (block, i) =>
            block.label === next.blocks[i]!.label && block.origin === next.blocks[i]!.origin,
        )
      );
    })
  );
}

/**
 * Close one separate art reservation before an unpinned helper. The exact
 * prefix and every pinned body retain their origins; only the movable suffix
 * can be placed around the sheet by the existing layout transaction.
 * @param given Exact source and canonical comparison for this recipe.
 * @param incumbent Completed unshifted version of the same lowering.
 * @param reservation Earlier art origin derived from the absolute-indexed layout.
 * @param suffixId First function whose origin may change.
 * @returns Final cost entrant, classified refusal, or terminal compiler failure.
 */
export function trySuffixSpriteCandidate(
  given: SizeCandidateInput,
  incumbent: ClosedSizeCandidate,
  reservation: SpriteReservation,
  suffixId: string,
): SizeCandidateResult {
  const input = followIncumbent(given, incumbent);
  const plan = Object.freeze({ ...input.plan, id: `${input.plan.id}:sprite-before-suffix` });
  const pipeline = incumbent.pipeline;
  const placed = closeCanonicalReference(pipeline, true, undefined, reservation);
  // Run final visibility, storage and source observers before any optional
  // placement guard can classify the trial as a refusal.
  const result = finishSizeCandidate({ ...input, plan }, pipeline, placed);
  if (result.kind !== "complete") return result;
  const span = input.checked.program.semantic.main.span;
  if (!result.value.observers.originalSpriteLayout)
    return candidateRejected(
      plan,
      "layout",
      "Sprite suffix proof is unavailable",
      span,
      reservation.id,
    );

  const before = incumbent.shared.layout.program.functions;
  const after = new Map(result.value.shared.layout.program.functions.map((fn) => [fn.id, fn]));
  const suffixOrigin = before.find((fn) => fn.id === suffixId)?.origin;
  if (
    suffixOrigin === undefined ||
    before.some((fn) => {
      if (fn.origin !== undefined && fn.origin >= suffixOrigin && fn.placement?.at == null)
        return false;
      const next = after.get(fn.id);
      return (
        next?.origin !== fn.origin ||
        !isDeepStrictEqual(
          fn.blocks.map(({ label, origin }) => [label, origin]),
          next?.blocks.map(({ label, origin }) => [label, origin]),
        )
      );
    })
  )
    return candidateRejected(
      plan,
      "layout",
      "Sprite suffix placement moves a protected function",
      span,
      reservation.id,
    );
  return result;
}

/**
 * Close one placement in which chosen bodies precede the sprite sheet at its
 * new aligned address and the rest follow it. Lowering is reused unchanged.
 * Every body keeps its own size and internal block offsets, and `main` and
 * every fixed body keep their origins; only whole bodies move.
 * @param given Exact source and canonical comparison for this recipe.
 * @param incumbent Completed placement of the same lowering.
 * @param reservation Sheet origin and the bodies offered the space before it.
 * @returns Final cost entrant, classified refusal, or terminal compiler failure.
 */
export function tryBodySpriteCandidate(
  given: SizeCandidateInput,
  incumbent: ClosedSizeCandidate,
  reservation: SpriteReservation,
): SizeCandidateResult {
  const input = followIncumbent(given, incumbent);
  const plan = Object.freeze({ ...input.plan, id: `${input.plan.id}:sprite-between-bodies` });
  const pipeline = incumbent.pipeline;
  const placed = closeCanonicalReference(pipeline, true, undefined, reservation);
  const result = finishSizeCandidate({ ...input, plan }, pipeline, placed);
  if (result.kind !== "complete") return result;
  const span = input.checked.program.semantic.main.span;
  if (!result.value.observers.originalSpriteLayout)
    return candidateRejected(
      plan,
      "layout",
      "Sprite body placement proof is unavailable",
      span,
      reservation.id,
    );
  if (
    !bodiesKeepShape(
      incumbent.shared.layout.program.functions,
      result.value.shared.layout.program.functions,
      incumbent.shared.layout.program.c64Startup?.mainLabel,
    )
  )
    return candidateRejected(
      plan,
      "layout",
      "Sprite body placement changes a body or a fixed origin",
      span,
      reservation.id,
    );
  return result;
}

/**
 * Rerun one admitted full-entry recipe with its independently proved dead
 * restore edge removed. The full incumbent remains feasible and selectable.
 * @param given Exact source and canonical reference already used for the incumbent.
 * @param incumbent Final optimized tuple with its normal restore intact.
 * @returns The distinct closed trial or its proof or resource refusal.
 */
export function tryDeadRestoreCandidate(
  given: SizeCandidateInput,
  incumbent: ClosedSizeCandidate,
): SizeCandidateResult {
  const input = followIncumbent(given, incumbent);
  const plan = Object.freeze({
    ...input.plan,
    id: `${input.plan.id}:dead-restore`,
    sourceFacts: Object.freeze({ ...input.plan.sourceFacts, omitDeadRestore: true as const }),
  });
  const result = closeSizeCandidate({ ...input, plan });
  if (result.kind !== "complete") return result;
  const before = incumbent.shared.layout.program;
  const after = result.value.shared.layout.program;
  const sameEntry = isDeepStrictEqual(
    expectedStartupEntry(before.startup.blocks[0], before, after),
    after.startup.blocks[0],
  );
  const sameStorage =
    sameBorrowedBytes(before.c64Startup?.borrowedZeroPage, after.c64Startup?.borrowedZeroPage) &&
    isDeepStrictEqual(
      incumbent.pipeline.lowered.program.requiredStorage,
      result.value.pipeline.lowered.program.requiredStorage,
    );
  // The initializer call runs inside startup. Its executed code placement must
  // survive as well. After startup, ordinary branch repair may move the retained
  // application and its helpers as long as their final observers close.
  const callsInitializer = before.c64Startup?.initializers?.some(({ kind }) => kind === "call");
  if (
    !sameEntry ||
    !sameStorage ||
    (callsInitializer && !sameApplicationOrigins(incumbent.shared, result.value.shared))
  )
    return candidateRejected(
      plan,
      "layout",
      "Removing restoration changes executed startup or its storage",
      input.checked.program.semantic.main.span,
    );
  return result;
}

/**
 * Offer one wraparound clear only after the original mixed recipe has closed.
 * The normal selector keeps both costs; an unavailable trial cannot replace
 * the incumbent. Its canonical reference still owns the composed-counter proof.
 */
export function tryWrappingResultClearCandidate(
  given: SizeCandidateInput,
  incumbent: ClosedSizeCandidate,
): SizeCandidateResult | null {
  const input = followIncumbent(given, incumbent);
  const { checked, plan } = input;
  const { boundsCheck } = checked.snapshot.manifest;
  const [route] = checked.program.interruptRoutes ?? [];
  if (
    boundsCheck ||
    !isPalKernalPrg(checked.profile) ||
    plan.nonLoopBundle !== "closed" ||
    plan.loopPolicy !== "mixed" ||
    plan.startupPolicy !== "compact-looped" ||
    checked.program.interruptRoutes?.length !== 1 ||
    route?.variant.id !== "c64_kernal_nminv_chain"
  )
    return null;

  const owner = checked.program.semantic.functions.find((fn) =>
    fn.blocks.some(({ operations }) => operations.includes(route.installation)),
  );
  const destination =
    owner === undefined ? undefined : plan.sourceFacts.functions.get(owner)?.storage?.result;
  const before = incumbent.pipeline.lowered.program;
  const original = before.functions.find(({ sourceFunction }) => sourceFunction === owner?.id);
  const [entry, ...rest] = original?.blocks ?? [];
  if (owner === undefined || !destination || !entry) return null;
  const prefix = entry.instructions.slice(0, WRAPPING_RESULT_PREFIX_INSTRUCTIONS);
  const remaining = entry.instructions.slice(WRAPPING_RESULT_PREFIX_INSTRUCTIONS);
  if (
    remaining[0]?.opcode !== "php" ||
    remaining[1]?.opcode !== "sei" ||
    !matchesWrappingResultClearPrefix(prefix, bindingLabel("global", destination.origin.place.root))
  )
    return null;

  const pointer = prefix[1]?.operand;
  if (pointer?.kind !== "storage") return null;
  const pointerDemand = before.requiredStorage.find(({ id }) => id === pointer.requestId);
  const refersToPointer = ({ operand }: MachineInstruction) =>
    (operand?.kind === "storage" || operand?.kind === "indirect-y") &&
    operand.requestId === pointer.requestId;
  if (
    pointerDemand?.storageClass !== "pointer" ||
    pointerDemand.owner !== owner.id ||
    pointerDemand.bytes !== 2 ||
    pointerDemand.region !== "zero-page-required" ||
    pointerDemand.binding !== null ||
    remaining.some(refersToPointer) ||
    rest.some(({ instructions }) => instructions.some(refersToPointer)) ||
    // The selected pair is a private address temporary. Reject any other
    // symbolic user, including a caller or an interrupt variant.
    [before.startup, ...before.functions].some(
      (fn) =>
        fn !== original && fn.blocks.some(({ instructions }) => instructions.some(refersToPointer)),
    )
  )
    return null;
  const alternate = Object.freeze({
    ...plan,
    id: `${plan.id}:wrapping-result-clear`,
    sourceFacts: Object.freeze({ ...plan.sourceFacts, wrappingResultClear: owner }),
  });
  const result = closeSizeCandidate({ ...input, plan: alternate });
  if (result.kind !== "complete") return result;

  const after = result.value.pipeline.lowered.program;
  const trial = after.functions.find(({ sourceFunction }) => sourceFunction === owner.id);
  const [trialEntry, loop, tail, ...trialRest] = trial?.blocks ?? [];
  if (
    trialEntry?.label !== entry.label ||
    loop?.label !== `${entry.label}.fill.result-clear` ||
    tail === undefined ||
    !isDeepStrictEqual(tail.instructions.slice(3), remaining) ||
    !isDeepStrictEqual(tail.terminator, entry.terminator) ||
    !isDeepStrictEqual(trialRest, rest) ||
    !isDeepStrictEqual(
      before.functions.filter((fn) => fn !== original),
      after.functions.filter((fn) => fn !== trial),
    ) ||
    !isDeepStrictEqual(before.requiredStorage, after.requiredStorage) ||
    !isDeepStrictEqual(before.startup, after.startup) ||
    !sameWrappingClearStartup(
      incumbent.shared.layout,
      result.value.shared.layout,
      checked.profile,
    ) ||
    result.value.cost.programBytes >= incumbent.cost.programBytes
  )
    return candidateRejected(
      alternate,
      "layout",
      "Wrapping result clear changes work outside the admitted construction",
      owner.source,
    );
  return result;
}

/**
 * A requested looped policy emits straight-line code when no BASIC bytes
 * are borrowed. A gap prevents that loop from closing. Compare replacements
 * against a real returning capture/restore pair without initializer calls.
 * @param layout Validated size-quality incumbent in this speed build.
 * @param profile Selected machine and firmware ownership.
 * @returns Whether this startup is in the placed loop comparison's domain.
 */
export function hasReturningStartupLoops(
  layout: ClosedSizeCandidate["shared"]["layout"],
  profile: TargetProfile,
): boolean {
  const { c64Startup, startup } = layout.program;
  if (
    profile.machine.ownership !== "cooperative" ||
    c64Startup?.startupPolicy !== "compact-looped" ||
    c64Startup.restoreRequired === false ||
    c64Startup.initializers?.length
  )
    return false;
  const edge = (label: string) => startup.blocks.find((block) => block.label === label)?.terminator;
  const capture = edge("startup.capture");
  const restore = edge("startup.restore.borrow");
  return (
    capture?.kind === "branch" &&
    (capture.opcode === "bpl" || capture.opcode === "bne") &&
    capture.target === "startup.capture" &&
    capture.fallthrough === "startup.entry.main" &&
    restore?.kind === "branch" &&
    restore.opcode === capture.opcode &&
    restore.target === "startup.restore.borrow" &&
    restore.fallthrough === "startup.restore.tail" &&
    edge("startup.restore.tail")?.kind === "return"
  );
}

/**
 * Keep the placed startup and handback paths, allowing only relocation of their
 * own private saved-state object. Check the indexed reload for every X used by
 * the restore loop so a rebase cannot introduce a page penalty.
 * @param before Validated incumbent with a returning looped startup.
 * @param after Challenger after final placement.
 * @param profile Selected machine's resident address window.
 * @returns Whether both paths and their capture timing are proved equivalent.
 */
export function sameWrappingClearStartup(
  before: ClosedSizeCandidate["shared"]["layout"],
  after: ClosedSizeCandidate["shared"]["layout"],
  profile: TargetProfile,
): boolean {
  const left = before.program;
  const right = after.program;
  const borrowed = left.c64Startup?.borrowedZeroPage;
  const leftState = before.intervals.find(({ id }) => id === C64_STARTUP_STATE_ID);
  const rightState = after.intervals.find(({ id }) => id === C64_STARTUP_STATE_ID);
  if (
    borrowed === undefined ||
    borrowed.length === 0 ||
    !sameBorrowedBytes(borrowed, right.c64Startup?.borrowedZeroPage) ||
    left.c64Startup?.restoreRequired === false ||
    right.c64Startup?.restoreRequired === false ||
    left.c64Startup?.initializers?.length ||
    right.c64Startup?.initializers?.length ||
    !leftState ||
    !rightState ||
    leftState.kind !== "bss" ||
    rightState.kind !== "bss" ||
    leftState.end - leftState.start !== rightState.end - rightState.start ||
    [leftState, rightState].some(
      ({ start, end }) =>
        start < profile.packager.residentStart || end > profile.packager.residentEnd,
    )
  )
    return false;
  const instructionsAndEdges = (program: MachineProgram) =>
    program.startup.blocks.map(({ label, instructions, terminator }) => ({
      label,
      instructions,
      terminator,
    }));
  if (!isDeepStrictEqual(instructionsAndEdges(left), instructionsAndEdges(right))) return false;

  const restoreEdges = (program: MachineProgram) =>
    program.functions.flatMap((fn) =>
      fn.blocks
        .filter((block) => machineSuccessors(block).includes("startup.restore"))
        .map(({ label, terminator }) => ({ label, terminator })),
    );
  const leftEdges = restoreEdges(left);
  if (leftEdges.length !== 1 || !isDeepStrictEqual(leftEdges, restoreEdges(right))) return false;
  const startingX = (label: string) => {
    const load = left.startup.blocks
      .find((block) => block.label === label)
      ?.instructions.findLast(({ opcode }) => opcode === "ldx");
    return load?.mode === "immediate" && load.operand?.kind === "immediate"
      ? load.operand.value
      : undefined;
  };
  // The actual loop count excludes duplicate homes and the free $02 byte.
  const captureX = startingX("startup.entry");
  const captureBranch = left.startup.blocks.find(
    (block) => block.label === "startup.capture",
  )?.terminator;
  const minimumX = captureBranch?.kind === "branch" && captureBranch.opcode === "bne" ? 1 : 0;
  if (
    captureX === undefined ||
    captureX < minimumX ||
    captureX > (minimumX === 0 ? C64_STARTUP_BPL_MAX_BYTES - 1 : C64_STARTUP_MAX_BORROWED_BYTES) ||
    startingX("startup.restore") !== captureX
  )
    return false;

  for (const [index, block] of left.startup.blocks.entries()) {
    const next = right.startup.blocks[index]!;
    if (block.origin === undefined || next.origin === undefined) return false;
    if (!block.label.startsWith("startup.restore") && block.origin !== next.origin) return false;
    if (block.terminator.kind === "branch") {
      const target = block.terminator.target;
      const leftOrigin = left.startup.blocks.find(({ label }) => label === target)?.origin;
      const rightOrigin = right.startup.blocks.find(({ label }) => label === target)?.origin;
      const offset = block.instructions.reduce(
        (length, instruction) => length + instruction.cost.bytes,
        2,
      );
      if (
        leftOrigin === undefined ||
        rightOrigin === undefined ||
        ((block.origin + offset) >> 8 === leftOrigin >> 8) !==
          ((next.origin + offset) >> 8 === rightOrigin >> 8)
      )
        return false;
    }

    for (const { opcode, mode, operand } of block.instructions) {
      if (operand?.kind !== "label") continue;
      // With no initializers, startup may relocate only its own state.
      if (operand.label !== C64_STARTUP_STATE_ID || (mode !== "absolute" && mode !== "absolute-x"))
        return false;
      const offset = operand.offset ?? 0;
      const max = mode === "absolute-x" ? captureX : 0;
      if (offset < 0 || leftState.start + offset + max > leftState.end) return false;
      if (mode === "absolute-x" && opcode === "lda") {
        const leftLow = (leftState.start + offset) & 0xff;
        const rightLow = (rightState.start + offset) & 0xff;
        for (let x = minimumX; x <= max; x += 1)
          if (leftLow + x > 0xff !== rightLow + x > 0xff) return false;
      }
    }
  }
  return true;
}

/**
 * Whether two startups borrow the same zero-page bytes. Startup lists function
 * homes before zero-page data, so a byte that changes owner can change its
 * place in the list without changing what startup captures; captures always
 * run in address order. Duplicates still count.
 */
function sameBorrowedBytes(
  left: readonly number[] | undefined,
  right: readonly number[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  const ordered = (bytes: readonly number[]) => [...bytes].sort((a, b) => a - b);
  return isDeepStrictEqual(ordered(left), ordered(right));
}

/**
 * An incumbent can carry an already proved dead restore. Reuse it only when
 * the replacement leaves the entry and its storage contract intact. Decline
 * called initializers: the new application body may run during entry and
 * would need a separate execution and placement proof.
 * @param incumbent Original closed placement, including the proved startup.
 * @param result Closed application placement or its original failure.
 * @param profile Only supplied for the checked initializer-width recipe.
 * @returns The original result unless the replacement changes startup.
 */
export function validateApplicationCandidateStartup(
  incumbent: ClosedSizeCandidate["shared"],
  result: SizeCandidateResult,
  profile?: TargetProfile,
): SizeCandidateResult {
  if (result.kind !== "complete" || result.value.plan.sourceFacts.omitDeadRestore !== true)
    return result;
  const before = incumbent.layout.program;
  const after = result.value.shared.layout.program;
  const startup = before.c64Startup;
  const narrowed = result.value.plan.sourceFacts.narrowResidentInitializers === true;
  if (
    startup?.restoreRequired === false &&
    after.c64Startup?.restoreRequired === false &&
    !startup.initializers?.some(({ kind }) => kind === "call") &&
    sameBorrowedBytes(startup.borrowedZeroPage, after.c64Startup.borrowedZeroPage) &&
    (narrowed
      ? profile !== undefined &&
        after.storageSelection?.sourceFacts.narrowResidentInitializers === true &&
        sameFullEntry(incumbent.layout, result.value.shared.layout, profile)
      : isDeepStrictEqual(startup.initializers, after.c64Startup.initializers) &&
        isDeepStrictEqual(before.startup.blocks[0], after.startup.blocks[0]))
  )
    return result;
  return candidateRejected(
    result.value.plan,
    "layout",
    "Application selection cannot reuse the proved startup entry",
    result.value.plan.sourceFacts.program.semantic.main.span,
  );
}

/** Apply the same diagnostics, final observers and cost closure to either placement. */
function finishSizeCandidate(
  given: SizeCandidateInput,
  pipeline: CanonicalPipeline,
  reference: CanonicalReferenceOutcome,
  packedObservers?: ClosedSizeCandidate["observers"],
): SizeCandidateResult {
  // A marked recipe reused with a new placement keeps the reference it was proved against.
  const paired = pairedInput(given);
  if (paired.kind !== "paired") return paired;
  const input = paired.input;
  const { checked, plan } = input;
  if (reference.kind === "failure")
    return Object.freeze({ kind: "failure", plan, failure: reference.failure });
  if (reference.kind === "resource-rejected") {
    const objectId = reference.facts.objectId ?? null;
    return candidateRejected(
      plan,
      rejectionKindForStage(reference.stage),
      // A lost call proof is not a capacity outcome and must not read as one.
      reference.stage === "semantics"
        ? "this construction places callable storage under a raw write"
        : `${reference.stage} resource rejection`,
      objectId === null ? null : (checked.resourceSpans.get(objectId) ?? null),
      objectId,
    );
  }
  const settledPipeline = Object.freeze({ ...pipeline, diagnostics: reference.diagnostics });
  const observers =
    packedObservers ??
    validateSizeObservers({
      checked,
      reference: input.reference,
      candidate: { lowered: pipeline.lowered, shared: reference.shared },
    });
  if (observers.kind !== "complete") {
    if (observers.kind === "error")
      return Object.freeze({
        kind: "failure",
        plan,
        failure: terminal("compiler", [
          projectDiagnostic("COMPILER_INCOMPLETE", observers.reason, observers.source),
        ]).failure,
      });
    return candidateRejected(
      plan,
      "layout",
      observers.reason,
      observers.source,
      observers.objectId,
      observers.sharedByte,
    );
  }
  let frameContinuations: MachineProgram | undefined;
  for (const source of plan.sourceFacts.comparisonTailReturns ?? []) {
    const functions = reference.shared.layout.program.functions.filter(
      (fn) => fn.sourceFunction === source.id,
    );
    const [fn] = functions;
    const frameWin = pipeline.lowered.privateFrameWin;
    const privateFrame = source === plan.sourceFacts.privateFrameWinCarry;
    const { layout, certificate } = reference.shared;
    if (
      privateFrame &&
      frameWin?.result.function === source.id &&
      frameWin.frame === fn?.id &&
      observers.originalSpriteLayout &&
      certificate.inventory.results.some(
        (row) =>
          row.function === source.id && isDeepStrictEqual(row.location, frameWin.result.location),
      ) &&
      [frameWin.columnHome, frameWin.feetHome, frameWin.tokenHome].every((label) =>
        layout.intervals.some(({ id, start, end }) => id === label && start === end),
      )
    )
      frameContinuations = privateFrameContinuationProgram(
        layout.program,
        frameWin,
        checked.profile.packager.residentEnd,
      );
    const resultCloses = privateFrame
      ? frameContinuations !== undefined
      : fn !== undefined &&
        comparisonTailEdgesMatch(source, fn, layout.intervals) &&
        deriveBooleanExitFacts(fn) !== null;
    if (fn === undefined || functions.length !== 1 || !resultCloses)
      return candidateRejected(
        plan,
        "semantics",
        privateFrame
          ? "The private frame has no proved placed carry routing"
          : "The comparison-tail construction has no proved Boolean return routing",
        source.source,
      );
  }
  if (plan.sourceFacts.inputGuardFunctions !== undefined) {
    const issue = validateInputGuardDelivery(
      {
        checked,
        reference: input.reference,
        candidate: { lowered: pipeline.lowered, shared: reference.shared },
      },
      frameContinuations,
    );
    if (issue?.kind === "error")
      return Object.freeze({
        kind: "failure",
        plan,
        failure: terminal("compiler", [
          projectDiagnostic("COMPILER_INCOMPLETE", issue.reason, issue.source),
        ]).failure,
      });
    if (issue !== null || observers.originalSpriteLayout !== true)
      return candidateRejected(
        plan,
        "layout",
        issue?.reason ?? "Saved-input guards lack a closed original effect comparison",
        issue?.source ?? checked.program.semantic.main.span,
        issue?.objectId ?? null,
      );
  }
  if (plan.sourceFacts.actorPublication !== undefined) {
    const issue = validateActorPublication(
      {
        checked,
        reference: input.reference,
        candidate: { lowered: pipeline.lowered, shared: reference.shared },
      },
      frameContinuations,
    );
    if (issue?.kind === "error")
      return Object.freeze({
        kind: "failure",
        plan,
        failure: terminal("compiler", [
          projectDiagnostic("COMPILER_INCOMPLETE", issue.reason, issue.source),
        ]).failure,
      });
    if (issue !== null || observers.originalSpriteLayout !== true)
      return candidateRejected(
        plan,
        "layout",
        issue?.reason ?? "Direct sprite publication lacks a closed original effect comparison",
        issue?.source ?? checked.program.semantic.main.span,
        issue?.objectId ?? null,
      );
  }
  if (plan.sourceFacts.zeroPageResidents !== undefined) {
    const issue = validateZeroPageResidents({
      checked,
      reference: input.reference,
      candidate: { lowered: pipeline.lowered, shared: reference.shared },
    });
    if (issue?.kind === "error")
      return Object.freeze({
        kind: "failure",
        plan,
        failure: terminal("compiler", [
          projectDiagnostic("COMPILER_INCOMPLETE", issue.reason, issue.source),
        ]).failure,
      });
    if (issue !== null)
      return candidateRejected(plan, "layout", issue.reason, issue.source, issue.objectId);
  }
  return Object.freeze({
    kind: "complete",
    value: Object.freeze({
      plan,
      pipeline: settledPipeline,
      shared: reference.shared,
      observers,
      ...(frameContinuations === undefined ? {} : { frameContinuations }),
      cost: sizeCostVector(reference.shared.layout, reference.shared.certificate.certificate),
    }),
  });
}

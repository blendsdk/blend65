import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId, SemanticType } from "../frontend/semantic-types.js";
import type { ProjectDiagnostic, SourceSpan } from "../project/types.js";
import {
  literalResolver,
  ordinalBoundResolver,
  placeMayEscapeRoot,
  placeUses,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import type { ByteComplementRuntime } from "./byte-value-availability.js";
import type { FixedLoopRuntime } from "./fixed-loop-selection.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type {
  MemoryWriteOperation,
  SemanticBlock,
  SemanticOperation,
  SemanticPlace,
} from "../semantic/operations.js";
import type { InterruptExecutionContext } from "../semantic/interrupt-contexts.js";
import { validLocalStorageLifetime } from "../semantic/local-storage-lifetimes.js";
import type { ValueLifetime } from "../semantic/whole-program.js";
import type { StorageRequest } from "../storage/storage-types.js";
import type { ForwardedWordAssignment } from "./word-assignment-forwarding.js";
import {
  selectedStoragePlace,
  validObjectStorageSelection,
  validObjectStorageBundle,
  validNonLoopBundleTag,
  declaredStorage,
} from "../storage/selection.js";
import { isKernalPrg } from "../target/profile.js";
import {
  machineInstruction,
  type LoweredValue,
  modeForValue,
  operandForValue,
  typeBytes,
  bindingLabel,
} from "./lower-control.js";
import { type AggregateInductionRuntime } from "./lower-induction.js";
import type { MultiplyHelper } from "./lower-multiply.js";
import type { VicFieldAddressRefusal } from "./vic-fields.js";
import type { DivideHelper } from "./lower-division.js";
import type { BooleanMaskTest } from "./machine-types.js";
import type {
  MachineBlock,
  MachineDataObject,
  MachineInstruction,
  MachineLoweringInput,
  MachineStoreLabel,
  MachineFunctionSourceFacts,
  MachineFunction,
  AggregateAddressCache,
} from "./machine-types.js";

export type { AggregateAddressCache } from "./machine-types.js";

/** Internal proving failure converted to the direct lowering error union. */
export interface LoweringFailure extends Error {
  /** Source which selected the unsupported or inconsistent operation. */
  readonly source: SourceSpan | null;
  /** Exact user-facing code when the failure is a proved source/layout constraint. */
  readonly code?: "E10143" | "E10273";
  /** Named objects, addresses or intervals which contributed to the failure. */
  readonly contributors?: readonly string[];
  /**
   * One concrete action the author can take. It is kept out of the message so
   * the message stays an instantiation of its registry template, and so a
   * remedy never has to argue with the template's own closing clause.
   */
  readonly help?: string;
}

/** Construct one proving failure without adding an exception-class hierarchy. */
export function loweringFailure(
  message: string,
  source: SourceSpan | null,
  details?: {
    readonly code?: "E10143" | "E10273";
    readonly contributors?: readonly string[];
    readonly help?: string;
  },
): LoweringFailure {
  return Object.assign(new Error(message), {
    name: "LoweringFailure",
    source,
    ...(details?.code === undefined ? {} : { code: details.code }),
    ...(details?.contributors === undefined ? {} : { contributors: details.contributors }),
    ...(details?.help === undefined ? {} : { help: details.help }),
  });
}

/** Recognize a proving failure at the public lowering boundary. */
export function isLoweringFailure(error: unknown): error is LoweringFailure {
  return error instanceof Error && error.name === "LoweringFailure" && "source" in error;
}

/** Keep existing scalar-width and label entries with their common value/control owner. */
export { typeBytes, bindingLabel, isSignedType } from "./lower-control.js";

/**
 * Build one canonical aggregate-address fact shared by local and loop-carried reuse.
 * `page` is a whole-page displacement already added into the pointer; two facts
 * for the same root and indices but different pages name different pointers.
 */
export function createAggregateAddressCache(
  rootBindingKey: string,
  indices: readonly {
    readonly requestId: string;
    readonly bytes: number;
    readonly signed: boolean;
    readonly stride: number;
  }[],
  page = 0,
): AggregateAddressCache {
  return Object.freeze({
    key: JSON.stringify({ root: rootBindingKey, indices, page }),
    rootBindingKey,
    indexRequestIds: Object.freeze(indices.map(({ requestId }) => requestId)),
  });
}

/** State used only while one semantic execution context is lowered. */
export interface FunctionLoweringState {
  /** Current selected body identity for source-associated result call occurrences. */
  readonly machineBodyId?: string;
  /** Distinct expansions of an original direct or finite indirect aggregate call. */
  resultCallOrdinal?: number;
  /** Metadata-only per-use index proof; never consumed by instruction selection. */
  storeRangeBounds?: ReadonlyMap<string, bigint>;
  /** Source guard premises retained with metadata-only typed-store ranges. */
  storeRangePremises?: readonly FixedLoopFacts[];
  /** Source function whose execution storage is being selected. */
  readonly owner: BindingId;
  /** Exact per-source function facts; every machine context keeps its own mutable state. */
  readonly sourceFacts?: MachineFunctionSourceFacts;
  /** Context-local complement values and already declared cache setup. */
  byteComplements?: ByteComplementRuntime;
  /** Explicit occurrence schedule; original source positions remain the storage authority. */
  readonly fixedLoops?: FixedLoopRuntime;
  /** Memoized certified source root; null records the ordinary separate-home path. */
  returnedLocalRoot?: BindingId | null;
  /** Proven vector nesting at this machine variant's entry. */
  readonly interruptDepth: InterruptExecutionContext;
  /** Machine location of each already selected semantic value. */
  readonly values: Map<string, LoweredValue>;
  /** Opt-in actual capture demands retained until the symbolic function is frozen. */
  readonly aggregateCaptures?: NonNullable<MachineFunction["observerCaptures"]>[number][];
  /** Source places whose aggregate values are represented by addresses, not packed bytes. */
  readonly aggregatePlaces: Map<string, SemanticPlace>;
  /** Results already constructed in the current function's caller-owned object. */
  readonly directCallerResults: Set<string>;
  /** Newly discovered execution storage returned to the closure owner. */
  readonly requests: StorageRequest[];
  /** Whole-program facts, provisional homes and selected CPU/platform. */
  readonly input: MachineLoweringInput;
  /** Conservative function-local positions for machine-discovered lifetimes. */
  readonly allPositions: readonly { readonly block: string; readonly operation: number }[];
  /** Values consumed directly by a control-flow terminator. */
  readonly branchConditions: ReadonlySet<string>;
  /** Values that must survive beyond their immediate production. */
  readonly materializedValues: ReadonlySet<string>;
  /** Values defined by the last operation before a return of that exact value. */
  readonly returnAdjacentValues?: ReadonlySet<string>;
  /** Leading classifier loads served from A because the incoming edge still holds the byte. */
  readonly heldByteValues?: ReadonlySet<string>;
  /** Binary block-index results whose only consumer is a folding `lo`. */
  readonly blockIndexFolds?: ReadonlyMap<
    string,
    { readonly label: string; readonly offset: number }
  >;
  /** Symbolic address results folded into a link-time label for a block index. */
  readonly blockIndexAddresses?: ReadonlyMap<
    string,
    { readonly label: string; readonly offset: number }
  >;
  /** Why one VIC field's address stayed a run-time value, keyed by the argument. */
  readonly vicFieldRefusals?: ReadonlyMap<string, VicFieldAddressRefusal>;
  /** Blocks one run-time-selected element spans, keyed by the same argument. */
  readonly vicFieldElementBlocks?: ReadonlyMap<string, number>;
  /** One-use A/AX results consumed by the next instruction-producing operation. */
  readonly forwardedRegisterValues: Set<string>;
  /** Ordinary loads whose byte is already in A from an adjacent raw read of the same home. */
  readonly forwardedPlaceLoads: ReadonlyMap<string, string>;
  /** Aggregate element loads whose byte is already in A from an adjacent store. */
  readonly forwardedStoreLoads: ReadonlyMap<string, string>;
  /** Element loads whose byte is the last constant left in A by an aggregate. */
  readonly forwardedAggregateLoads: ReadonlyMap<string, string>;
  /**
   * A fixed element load repeating the one before it, mapped to that earlier read.
   *
   * Empty unless this body is an optimized candidate in which nothing
   * asynchronous can run between the two reads, so consuming it needs no further
   * admission test of its own.
   */
  readonly repeatedFixedPlaceLoads: ReadonlyMap<string, string>;
  /** Values whose fresh Z may be consumed by an adjacent closed zero test. */
  readonly zeroFlagValues: Set<string>;
  /** Values proved to hold exactly `0` or `1` from a `mask == 1` bit test. */
  readonly booleanValues: Set<string>;
  /** Values proved Boolean from a single-bit mask, with their normalization shift count. */
  readonly booleanShiftValues: ReadonlyMap<string, number>;
  /** Masked values materialized as a Boolean through an inline expert branch. */
  readonly booleanBranchValues: ReadonlySet<string>;
  /** Masked values whose `==`/`!=` comparison materializes through the general mask branch. */
  readonly booleanMaskTests: ReadonlyMap<string, BooleanMaskTest>;
  /** NMI local bindings whose request was omitted before SFA allocation. */
  readonly elidedLocalBindings: ReadonlySet<string>;
  /** Zero-extending conversion results whose low byte stays in A. */
  readonly zeroExtensionValues: ReadonlySet<string>;
  /** NMI local bindings retained on the hardware stack for this handler. */
  readonly stackRetainedBindings: ReadonlySet<string>;
  /** Retained load results which consume their top slot with PLA. */
  readonly stackConsumedValues: ReadonlySet<string>;
  /** Current number of bytes pushed by the handler body. */
  stackDepth: number;
  /** Assigned push order for each stack-retained binding. */
  readonly stackSlots: Map<string, number>;
  /** Whether X still holds SP for a subsequent stack-relative load. */
  stackXValid: boolean;
  /** Stack depth at the TSX which established the current X value. */
  stackXDepth: number;
  /** Bulk-pop adjustment when the final consume left X as a valid stack base. */
  stackXBulkDepth: number | null;
  /** Whole-word assignments whose arithmetic may compute straight into its destination. */
  readonly forwardedWordAssignments: ReadonlyMap<string, ForwardedWordAssignment>;
  /**
   * Results that actually reached their destination home.
   *
   * The selection above admits a source shape, but resolution against the real homes can still
   * decline it. Only the emitter knows which way that went, so it records the outcome here and
   * the store reads it back: the store drops its move exactly when the arithmetic performed it.
   */
  readonly forwardedWordResults: Set<string>;
  /**
   * Single-use volatile byte reads loaded straight into X as the count of the
   * next variable shift, each with the value that shift moves.
   */
  readonly shiftCountsInX: ReadonlyMap<string, string>;
  /** Exact sole adjacent indexed additions selected from that access's unsigned proof. */
  readonly byteOrdinalAdditions?: ReadonlySet<string>;
  /** Proved `constant + byte index` raw-read addresses; absent without size observers. */
  readonly ordinalRawReads?: ReadonlyMap<string, { readonly base: number; readonly index: string }>;
  /** Proved `constant + byte index` raw-write addresses in every non-metadata mode. */
  readonly ordinalRawWrites?: ReadonlyMap<
    string,
    { readonly base: number; readonly index: string }
  >;
  /** One adjacent fixed byte read delivered by its proved store or bitwise consumer. */
  adjacentByteRead?: {
    /** Sole consuming operation's semantic value identity. */
    readonly value: string;
    /** Original instruction, including its source and ordered volatile effect. */
    readonly instruction: MachineInstruction;
  };
  /** Word BCD results written directly to one fixed volatile destination. */
  readonly directBcdWrites: ReadonlyMap<string, MemoryWriteOperation>;
  /** Static place addresses consumed directly by one raw read or write. */
  readonly staticRawAddresses?: ReadonlyMap<string, 1 | 2>;
  /** Later fixed-address volatile byte of a subtraction, staged from X. */
  readonly subtractRightInX: ReadonlySet<string>;
  /** First addend has its low byte staged and high byte in Y. */
  readonly wordAddLeftHighInY: ReadonlySet<string>;
  /** First minuend remains in A/Y while the later word is read. */
  readonly wordSubtractLeftHighInY: ReadonlySet<string>;
  /** Later word's low byte is staged while its high byte stays in X. */
  readonly wordSubtractRightLowStaged: ReadonlySet<string>;
  /** Values consumed once may donate their address pair to a terminal aggregate copy. */
  readonly singleUseValues: ReadonlySet<string>;
  /** Aggregate results whose pointer is consumed beyond a redundant same-place store. */
  readonly retainedAggregateResults: ReadonlySet<string>;
  /** Values used as addresses rather than loaded scalar contents. */
  readonly addressValues: ReadonlySet<string>;
  /** Existing inclusive unsigned maxima valid at this exact indexed access or shift. */
  ordinalBounds?: ReadonlyMap<string, bigint>;
  /** The same maxima without what narrowed counters add, for a split index beside such a counter. */
  wordBounds?: ReadonlyMap<string, bigint> | undefined;
  /** Any existing guard/recurrence bound prevents an unchecked-index assumption, without proving separation. */
  storeIndexBounds?: ReadonlyMap<string, bigint>;
  /** Call sites conservatively crossed by discovered storage. */
  readonly callSpans: readonly SourceSpan[];
  /** Edge-local copies needed to materialize control-flow merge values. */
  readonly mergeCopies: {
    /** Semantic predecessor which owns the copy. */
    readonly predecessor: string;
    /** Value entering through that predecessor. */
    readonly incoming: string;
    /** Common machine destination after the join. */
    readonly destination: LoweredValue;
    /** Exact copied width. */
    readonly bytes: number;
    /** Source origin for every selected copy instruction. */
    readonly source: SourceSpan;
  }[];
  /** Link-on-use immutable objects selected by profile operations. */
  readonly generatedData: Map<string, MachineDataObject>;
  /** Reachable helper bodies emitted with this function. */
  readonly helperBlocks: MachineBlock[];
  /** Multiply helpers shared within one execution context by width. */
  readonly multiplyHelpers: Map<number, MultiplyHelper>;
  /** Divide helpers shared within one execution context by typed form. */
  readonly divideHelpers: Map<string, DivideHelper>;
  /** Direct source-place origins of values eligible for same-input divide reuse. */
  readonly loadOrigins: Map<string, string>;
  /** Divider outputs still valid after the last same-input call in this block. */
  divisionReuse: { readonly left: string; readonly right: string; readonly helper: string } | null;
  /** Selected helper scratch identities used by final storage closure. */
  readonly helperUses: {
    readonly id: string;
    readonly requestIds: readonly string[];
    readonly source: SourceSpan;
  }[];
  /** Source-facing cost warnings attributable to direct selection. */
  readonly warnings: ProjectDiagnostic[];
  /** Current source block, retained while lowering inserts machine blocks. */
  currentSemanticBlockId: string;
  /**
   * Identity of the indexed aggregate base currently held in the shared address pair.
   * This is compile-time knowledge only. Index writes and calls clear it. Forward control-flow
   * edges retain it only when every incoming path proves the same identity.
   */
  aggregateAddressCache: AggregateAddressCache | null;
  /** One proved canonical loop recurrence, or null for ordinary lowering. */
  aggregateInduction: AggregateInductionRuntime | null;
}

/** Compare unchanged immutable source fields, ignoring only an explicitly owned representation field. */
function sameSourceFields(left: object, right: object, ignored: string): boolean {
  const keys = Reflect.ownKeys(left).filter((key) => key !== ignored);
  return (
    keys.length === Reflect.ownKeys(right).filter((key) => key !== ignored).length &&
    keys.every(
      (key) => Reflect.has(right, key) && Reflect.get(left, key) === Reflect.get(right, key),
    )
  );
}

/**
 * Reject stale facts before any selected machine operation can consume them.
 * The only allowed source representation change is zero-page global placement;
 * source functions, domains, effects, routes and initializer operations stay exact.
 * @param input Lowering source, its optional precomputed facts and current placement.
 * @throws {LoweringFailure} If any source, function, loop or lifetime belongs to another input.
 */
export function validateMachineSourceFacts(input: MachineLoweringInput): void {
  const facts = input.sourceFacts;
  if (facts === undefined) return;
  if (!validNonLoopBundleTag(facts.nonLoopBundle))
    throw loweringFailure("Unknown machine non-loop construction bundle", null);
  if (
    facts.objectOnly === true &&
    (facts.nonLoopBundle !== undefined ||
      facts.loopPolicy !== undefined ||
      facts.startupPolicy !== undefined ||
      facts.omitDeadRestore !== undefined ||
      facts.spriteCoordinates !== undefined ||
      facts.spritePointers !== undefined ||
      facts.actorPublication !== undefined ||
      facts.byteUnitUpdates !== undefined ||
      facts.frameDelivery !== undefined ||
      ![...facts.functions.values()].some((entry) => entry.storage !== undefined) ||
      [...facts.functions.values()].some((entry) => entry.complements !== undefined))
  )
    throw loweringFailure("Canonical object facts cannot activate a construction bundle", null);
  const source = facts.program;
  const current = input.program;
  const globals = current.semantic.globals;
  const validGlobals =
    source.semantic.globals.length === globals.length &&
    source.semantic.globals.every((global, index) => {
      const placed = globals[index]!;
      if (global === placed) return true;
      return (
        global.zeropage === true &&
        sameSourceFields(global, placed, "placement") &&
        placed.placement?.at != null &&
        (global.placement?.at == null || global.placement.at === placed.placement.at) &&
        (global.placement?.align ?? 1) === placed.placement.align &&
        (global.placement?.noCross ?? null) === placed.placement.noCross &&
        placed.placement.region === null
      );
    });
  if (
    !sameSourceFields(source, current, "semantic") ||
    !sameSourceFields(source.semantic, current.semantic, "globals") ||
    !validGlobals
  )
    throw loweringFailure("Machine source facts do not match the checked source program", null);
  if (
    !validObjectStorageBundle(
      facts.functions,
      facts.nonLoopBundle !== "direct",
      facts.objectOnly === true
        ? "canonical-object"
        : facts.nonLoopBundle === "closed"
          ? "closed"
          : undefined,
    )
  )
    throw loweringFailure(
      "Machine object recipes do not match the complete selected source bundle",
      null,
    );
  for (const [fn, selected] of facts.functions) {
    if (
      !source.semantic.functions.includes(fn) ||
      selected.function !== fn ||
      selected.objects.program !== source ||
      selected.loops.some((loop) => loop.program !== source || loop.function !== fn) ||
      selected.objects.rangeObservers.some(
        (loop) => loop.program !== source || !source.semantic.functions.includes(loop.function),
      ) ||
      [...selected.lifetimes].some(
        ([key, lifetime]) =>
          lifetime.function !== fn.id || !validLocalStorageLifetime(source, key, lifetime),
      ) ||
      (selected.storage !== undefined &&
        !validObjectStorageSelection(selected.storage, selected.objects, fn))
    )
      throw loweringFailure(
        "Machine function facts do not match the checked source function",
        fn.source,
      );
  }
}

/**
 * Inventory the existing value-use obligations once before constructing function state.
 * Same-place aggregate stores do not count as a later retained aggregate use;
 * this query deliberately preserves the established direct lowering decisions.
 * @param blocks Actual selected source blocks for one execution context.
 * @returns Existing materialization, address and single-use facts without any rewrite.
 */
export function functionValueUses(
  blocks: readonly SemanticBlock[],
): Pick<
  FunctionLoweringState,
  "materializedValues" | "singleUseValues" | "retainedAggregateResults" | "addressValues"
> {
  const materializedValues = new Set<string>();
  const valueUseCounts = new Map<string, number>();
  const aggregateDestinations = new Map(
    blocks.flatMap((block) =>
      block.operations.flatMap((operation) =>
        operation.kind === "aggregate"
          ? [
              [
                operation.result,
                operation.destination?.kind === "place" ? operation.destination.place : null,
              ] as const,
            ]
          : [],
      ),
    ),
  );
  const retainedAggregateResults = new Set<string>();
  const recordUse = (value: string, consumer: SemanticOperation | null): void => {
    materializedValues.add(value);
    valueUseCounts.set(value, (valueUseCounts.get(value) ?? 0) + 1);
    if (!aggregateDestinations.has(value)) return;
    const destination = aggregateDestinations.get(value);
    if (
      consumer?.kind === "store" &&
      destination !== null &&
      destination !== undefined &&
      (consumer.place === destination ||
        (consumer.place.path.length === 0 &&
          destination.path.length === 0 &&
          bindingIdentityKey(consumer.place.root) === bindingIdentityKey(destination.root)))
    )
      return;
    retainedAggregateResults.add(value);
  };
  const addressValues = new Set<string>();
  for (const block of blocks) {
    for (const operation of block.operations) {
      const indexedPlace =
        operation.kind === "load" ||
        operation.kind === "store" ||
        operation.kind === "place-address"
          ? operation.place
          : operation.kind === "aggregate" && operation.destination?.kind === "place"
            ? operation.destination.place
            : null;
      if (indexedPlace !== null)
        for (const component of indexedPlace.path) {
          if (component.kind === "index") {
            addressValues.add(component.value);
            recordUse(component.value, operation);
            if (component.walk !== undefined) {
              if (component.walk.base !== null) recordUse(component.walk.base, operation);
              recordUse(component.walk.byte, operation);
            } else if (component.split !== undefined)
              recordUse(component.split.variable, operation);
          }
        }
      if (operation.kind === "store") recordUse(operation.value, operation);
      else if (operation.kind === "convert" || operation.kind === "unary")
        recordUse(operation.operand, operation);
      else if (operation.kind === "binary" || operation.kind === "bcd") {
        recordUse(operation.left, operation);
        recordUse(operation.right, operation);
      } else if (operation.kind === "call" || operation.kind === "platform") {
        for (const argument of operation.arguments) recordUse(argument, operation);
      } else if (operation.kind === "indirect-call") {
        recordUse(operation.target, operation);
        for (const argument of operation.arguments) recordUse(argument, operation);
      } else if (operation.kind === "memory-read") recordUse(operation.address, operation);
      else if (operation.kind === "memory-write") {
        recordUse(operation.address, operation);
        recordUse(operation.value, operation);
      } else if (operation.kind === "aggregate") {
        for (const element of operation.elements) recordUse(element.value, operation);
        if (operation.fill !== null) recordUse(operation.fill, operation);
      } else if (operation.kind === "merge") {
        for (const incoming of operation.incoming) recordUse(incoming.value, operation);
      }
    }
    if (block.terminator.kind === "return" && block.terminator.value !== null)
      recordUse(block.terminator.value, null);
  }
  const singleUseValues = new Set(
    [...valueUseCounts].filter(([, uses]) => uses === 1).map(([value]) => value),
  );
  return { materializedValues, singleUseValues, retainedAggregateResults, addressValues };
}

/** Use the existing source lifetime for functions and executable initializers alike. */
function selectedValueLifetime(state: FunctionLoweringState, value: string) {
  const owner = bindingIdentityKey(state.owner);
  const lifetimes =
    state.input.program.initializers?.find(
      (initializer) => bindingIdentityKey(initializer.binding) === owner,
    )?.lifetimes ?? state.input.program.lifetimes;
  return lifetimes.find(
    (lifetime) => bindingIdentityKey(lifetime.function) === owner && lifetime.value === value,
  );
}

/** Build a conservative finite lifetime for machine-discovered function storage. */
function machineLifetime(state: FunctionLoweringState, value: string, precise = true) {
  const semantic = selectedValueLifetime(state, value);
  if (precise && semantic !== undefined) return semantic;
  return Object.freeze({
    function: state.owner,
    value,
    definition:
      semantic?.definition ??
      state.allPositions[0] ??
      Object.freeze({ block: "entry", operation: 0 }),
    liveAt: state.allPositions,
    callsCrossed: state.callSpans,
  });
}

/**
 * Add or return one stable machine request. An explicit source value preserves
 * its original lifetime independently of the request's representation-specific ID.
 * Function-wide retention is explicit when unproved views may keep the backing alive.
 */
export function requestStorage(
  state: FunctionLoweringState,
  idSuffix: string,
  storageClass: "temporary" | "pointer" | "spill",
  bytes: number,
  region: StorageRequest["region"],
  source: SourceSpan,
  reason: string,
  type: SemanticType | null = null,
  value: string = idSuffix,
  lifetime: "source" | "function" | Pick<ValueLifetime, "liveAt" | "callsCrossed"> = "source",
): StorageRequest {
  const id = `machine:${bindingIdentityKey(state.owner)}:${idSuffix}`;
  const existing = state.requests.find((request) => request.id === id);
  if (existing !== undefined) return existing;
  const request: StorageRequest = Object.freeze({
    id,
    storageClass,
    owner: state.owner,
    binding: null,
    value,
    type,
    bytes,
    alignment: 1,
    region,
    lifetime:
      typeof lifetime === "string"
        ? machineLifetime(state, value, lifetime === "source")
        : Object.freeze({ ...machineLifetime(state, value, false), ...lifetime }),
    source,
    reason,
  });
  state.requests.push(request);
  return request;
}

/** Match a certified root once per execution context, before any direct-home fallback. */
export function isReturnedLocalPlace(place: SemanticPlace, state: FunctionLoweringState): boolean {
  const selected = state.sourceFacts?.storage?.resultLocal;
  if (selected != null && bindingIdentityKey(selected) === bindingIdentityKey(place.root))
    return true;
  if (state.input.program.returnedLocalDestinations === undefined) return false;
  if (state.returnedLocalRoot === undefined) {
    const owner = bindingIdentityKey(state.owner);
    state.returnedLocalRoot =
      state.input.program.returnedLocalDestinations?.find(
        (binding) => bindingIdentityKey(binding.function) === owner,
      )?.local ?? null;
  }
  return (
    state.returnedLocalRoot !== null &&
    bindingIdentityKey(state.returnedLocalRoot) === bindingIdentityKey(place.root)
  );
}

/** Resolve the existing fixed-result ABI's closed pointer, never an object's data bytes. */
export function aggregateResultPointer(
  owner: BindingId,
  state: FunctionLoweringState,
  source: SourceSpan,
): Extract<LoweredValue, { readonly kind: "storage" }> {
  const requestId = `${bindingIdentityKey(owner)}:pointer:aggregate-return-destination`;
  if (declaredStorage(state.input, (id) => id === requestId) === undefined)
    throw loweringFailure("Aggregate return destination has no certified pointer home", source);
  return Object.freeze({ kind: "storage", requestId, bytes: 2, signed: false });
}

/** Find a source object's direct home, or its certified caller-result base pointer. */
export function loweredPlace(
  place: SemanticPlace,
  bytes: number,
  signed: boolean,
  state: FunctionLoweringState,
): LoweredValue {
  place = selectedStoragePlace(place, state.sourceFacts?.storage);
  if (isReturnedLocalPlace(place, state)) {
    return aggregateResultPointer(state.owner, state, place.root.span);
  }
  if (place.asset !== undefined) {
    return Object.freeze({ kind: "label", label: `asset.${place.asset}`, bytes, signed });
  }
  const bindingKey = bindingIdentityKey(place.root);
  const home = declaredStorage(
    state.input,
    (id) => id.endsWith(`:parameter:${bindingKey}`) || id.endsWith(`:local:${bindingKey}`),
  );
  if (home !== undefined) {
    return Object.freeze({
      kind: "storage",
      requestId: home.id,
      bytes,
      signed,
    });
  }
  return Object.freeze({
    kind: "label",
    label: bindingLabel("global", place.root),
    bytes,
    signed,
    ...(state.input.program.semantic.globals.some(
      (global) => bindingIdentityKey(global.id) === bindingKey && global.zeropage === true,
    )
      ? { zeroPage: true }
      : {}),
  });
}

/** Preserve a register result whose semantic identity survives this operation. */
export function retainMachineValue(
  resultId: string,
  value: LoweredValue,
  instructionsInput: readonly MachineInstruction[],
  type: SemanticType,
  source: SourceSpan,
  state: FunctionLoweringState,
  options: { readonly zeroPagePreferred?: boolean } = {},
): { readonly instructions: readonly MachineInstruction[]; readonly value: LoweredValue } {
  const hasSemanticLifetime = selectedValueLifetime(state, resultId) !== undefined;
  const register = value.kind === "zero-extended" ? value.low : value;
  // Bounds guards insert instruction-producing blocks before the indexed
  // consumer. Its ordinal must be stable even when ordinary adjacency holds.
  const checkedOrdinal = state.input.boundsCheck && state.addressValues.has(resultId);
  let checkedRead = false;
  const instruction = instructionsInput.length === 1 ? instructionsInput[0]! : null;
  if (
    state.forwardedRegisterValues.has(resultId) &&
    value.kind === "register" &&
    value.registers === "a" &&
    value.bytes === 1 &&
    instruction?.opcode === "lda" &&
    instruction.operand?.kind === "absolute" &&
    instruction.memory.length === 1 &&
    instruction.memory[0]!.volatile &&
    instruction.memory[0]!.kind === "read"
  ) {
    const owner = bindingIdentityKey(state.owner);
    const blocks =
      state.input.program.semantic.functions.find((fn) => bindingIdentityKey(fn.id) === owner)
        ?.blocks ??
      state.input.program.semantic.globals.find((global) => bindingIdentityKey(global.id) === owner)
        ?.blocks;
    const operations =
      blocks?.find((block) => block.id === state.currentSemanticBlockId)?.operations ?? [];
    const producerIndex = operations.findIndex(
      (operation) => "result" in operation && operation.result === resultId,
    );
    let next = producerIndex < 0 ? operations.length : producerIndex + 1;
    while (next < operations.length) {
      const operation = operations[next]!;
      if (
        operation.kind !== "constant" &&
        (operation.kind !== "convert" || state.values.get(operation.operand)?.kind !== "constant")
      )
        break;
      next += 1;
    }
    const store = operations[next];
    if (
      store?.kind === "binary" &&
      ["&", "|", "^"].includes(store.operator) &&
      typeBytes(store.type) === 1 &&
      store.right === resultId &&
      state.forwardedRegisterValues.has(store.left) &&
      state.values.get(store.left)?.kind === "register" &&
      state.adjacentByteRead === undefined
    ) {
      // The ALU instruction performs this exact read after the first sample.
      // No intervening instruction or effect is removed or reordered.
      state.adjacentByteRead = Object.freeze({ value: resultId, instruction });
      return Object.freeze({ instructions: Object.freeze([]), value });
    }
    const component = store?.kind === "store" ? store.place.path[0] : undefined;
    const ordinal = component?.kind === "index" ? state.values.get(component.value) : undefined;
    const ordinalByte = ordinal?.kind === "zero-extended" ? ordinal.low : ordinal;
    checkedRead =
      state.input.boundsCheck === true &&
      component?.kind === "index" &&
      !state.fixedLoops?.indexViews.has(component.value);
    if (
      !state.input.boundsCheck &&
      store?.kind === "store" &&
      store.value === resultId &&
      typeBytes(store.type) === 1 &&
      store.place.path.length === 1 &&
      ordinalByte?.kind === "register" &&
      ordinalByte.registers === "a" &&
      ordinalByte.bytes === 1 &&
      state.adjacentByteRead === undefined &&
      state.input.profile.storage.zeroPage.every(
        ({ start, end }) =>
          instruction.operand!.kind === "absolute" &&
          (instruction.operand!.value < start || instruction.operand!.value > end),
      )
    ) {
      // Only the existing ZP pair is written before this read. Its fixed address
      // is outside every permitted pair window; no read, call or bounds guard moves.
      state.adjacentByteRead = Object.freeze({ value: resultId, instruction });
      return Object.freeze({ instructions: Object.freeze([]), value });
    }
  }
  if (
    !state.materializedValues.has(resultId) ||
    state.returnAdjacentValues?.has(resultId) === true ||
    (state.forwardedRegisterValues.has(resultId) && !checkedOrdinal && !checkedRead) ||
    register.kind !== "register" ||
    !hasSemanticLifetime
  ) {
    return Object.freeze({ instructions: instructionsInput, value });
  }
  const loopValue =
    register.bytes === 1 &&
    (state.fixedLoops?.counterFacts.some((loop) =>
      loop.body.operations.some(
        (operation) => operation.span.start <= source.start && operation.span.end >= source.end,
      ),
    ) ??
      false);
  // Reuse the SFA staging home the inventory already planned for this exact
  // value. The alternative machine home would leave the planned home
  // unaccessed, consuming RAM and publishing a debug location nothing writes.
  const planned =
    state.interruptDepth.domain === "main"
      ? state.input.logicalStorage?.requests.find(
          (request) =>
            bindingIdentityKey(request.owner) === bindingIdentityKey(state.owner) &&
            request.value === resultId &&
            (request.storageClass === "return-stage" ||
              request.storageClass === "argument-stage") &&
            (request.domain === undefined || request.domain === "main") &&
            request.activationRoot === undefined &&
            request.bytes === register.bytes,
        )
      : undefined;
  const request =
    planned ??
    requestStorage(
      state,
      `retained-value:${resultId}`,
      "temporary",
      register.bytes,
      (loopValue &&
        state.input.preferZeroPage === true &&
        state.input.sourceFacts?.loopPolicy === "mixed") ||
        (options.zeroPagePreferred === true &&
          state.input.preferZeroPage === true &&
          register.bytes === 1)
        ? "zero-page-preferred"
        : "ram",
      source,
      "Semantic value retained across later machine clobbers",
      value.kind === "zero-extended" ? null : type,
    );
  const retained: LoweredValue = Object.freeze({
    kind: "storage",
    requestId: request.id,
    bytes: register.bytes,
    signed: register.signed ?? false,
  });
  const instructions = [...instructionsInput, storeA(retained, 0, state, source)];
  if (register.registers === "ax") {
    instructions.push(
      machineInstruction(
        state.input.profile.cpu,
        "stx",
        "storage",
        Object.freeze({ kind: "storage", requestId: request.id, offset: 1 }),
        [],
        source,
      ),
    );
  }
  return Object.freeze({
    instructions: Object.freeze(instructions),
    value: value.kind === "zero-extended" ? Object.freeze({ ...value, low: retained }) : retained,
  });
}

/** Load one byte of a retained value into A. */
export function loadA(
  value: LoweredValue,
  offset: number,
  state: FunctionLoweringState,
  source: SourceSpan,
): MachineInstruction {
  try {
    return machineInstruction(
      state.input.profile.cpu,
      "lda",
      modeForValue(value, offset),
      operandForValue(value, offset),
      [],
      source,
    );
  } catch (error) {
    throw loweringFailure(error instanceof Error ? error.message : "Cannot load value", source);
  }
}

/**
 * Make X hold the current stack pointer, reusing an earlier `TSX` only while
 * the retained slice proves that nothing changed X or the stack pointer. The
 * retention proof admits only A-only consumers between a push and its load; a
 * push, a call or a block boundary clears the fact before the next load.
 * @param instructions Current block's emitted instructions.
 * @param state Exact lowering state carrying the stack-pointer validity fact.
 * @param source Source span attributed to a fresh stack-pointer read.
 */
export function ensureStackX(
  instructions: MachineInstruction[],
  state: FunctionLoweringState,
  source: SourceSpan,
): void {
  if (state.stackXValid) return;
  state.stackXDepth = state.stackDepth;
  state.stackXBulkDepth = null;
  const instruction = machineInstruction(
    state.input.profile.cpu,
    "tsx",
    "implied",
    null,
    [],
    source,
  );
  instructions.push(instruction);
  state.stackXValid = true;
}

/**
 * Keep the earlier pop and the shorter placed body invisible to source raw
 * accesses. The fixed screen RAM window lies below the resident code and
 * outside the stack page. Ordinary layout keeps typed homes disjoint, but
 * unchecked indexing can leave those homes, so prove place containment too.
 */
function nmiJoinHasUnprovedObservers(input: MachineLoweringInput): boolean {
  const { program, profile } = input;
  const { screenAddress, screenEnd } = profile.machine;
  if (
    screenEnd >= profile.packager.residentStart ||
    program.roots.some(({ kind }) => kind === "callable")
  )
    return true;

  const reachable = new Set(program.reachableFunctions.map(bindingIdentityKey));
  const bodies = [
    ...program.semantic.globals,
    ...program.semantic.functions.filter(({ id }) => reachable.has(bindingIdentityKey(id))),
  ];
  return bodies.some(({ blocks }) => {
    const definitions = valueDefinitions(blocks);
    const literal = literalResolver(definitions);
    const ordinalBound = ordinalBoundResolver(definitions, literal);
    return blocks.some(({ operations }) =>
      operations.some((operation) => {
        if (placeUses(operation).some((use) => placeMayEscapeRoot(use, ordinalBound))) return true;
        switch (operation.kind) {
          case "memory-read":
          case "memory-write": {
            const start = literal(operation.address);
            return (
              start === undefined ||
              start < BigInt(screenAddress) ||
              start + BigInt(operation.width - 1) > BigInt(screenEnd)
            );
          }
          case "platform":
            return (
              operation.capability !== "c64.cia2.readAndClearPendingSources" &&
              operation.capability !== "c64.system.setNMIExclusive" &&
              operation.capability !== "c64.system.restoreNMI"
            );
          case "cpu-control":
            return operation.control === "asm_php" || operation.control === "asm_plp";
          case "load-unit":
            return true;
          default:
            return false;
        }
      }),
    );
  });
}

/**
 * Consume the proved single NMI sample slot once on each arm of a closed diamond.
 * The true arm stores the sample already popped into A; the false arm stores
 * the branch's zero before popping. Both enter the join with the sample in A
 * and no live local stack slot, so the join's original pop must disappear.
 *
 * @param blocks Handler body after ordinary lowering, before firmware wrapping.
 * @param state Exact lowering context and source-selected stack homes.
 * @returns The matched diamond, or the original body if any edge cannot carry A and SP.
 */
export function consumeNmiJoinSlot(
  blocks: readonly MachineBlock[],
  state: FunctionLoweringState,
): readonly MachineBlock[] {
  const { input, interruptDepth, owner } = state;
  if (
    input.optimizationFacts === undefined ||
    interruptDepth.domain !== "nmi" ||
    interruptDepth.activationRoot === undefined ||
    state.stackSlots.size !== 1 ||
    blocks.length !== 4 ||
    !isKernalPrg(input.profile)
  )
    return blocks;
  const routes = input.program.interruptRoutes;
  const ownerKey = bindingIdentityKey(owner);
  if (
    !routes?.length ||
    routes.some(
      ({ handler, variant }) =>
        bindingIdentityKey(handler) !== ownerKey || variant.id !== "c64_kernal_nminv_exclusive",
    )
  )
    return blocks;

  const [entry, thenArm, elseArm, join] = blocks;
  if (!entry || !thenArm || !elseArm || !join) return blocks;
  const branch = entry.terminator;
  const [read, push, flag] = entry.instructions;
  const [stackPointer, sample, thenStore] = thenArm.instructions;
  const [zero, elseStore] = elseArm.instructions;
  const [pop, output] = join.instructions;
  const { machine } = input.profile;
  const cia2InterruptControl = machine.cia2Base + 0x0d;
  // X is the hardware SP after PHA, so the top live slot is one byte above it.
  const stackTop = 0x0101;
  // These are all the blocks in the body. There is no alternate push, slot
  // consumer, call, entry into the join or operation between its pop and store.
  if (
    branch.kind !== "branch" ||
    branch.opcode !== "bne" ||
    branch.target !== thenArm.label ||
    branch.fallthrough !== elseArm.label ||
    thenArm.terminator.kind !== "jump" ||
    thenArm.terminator.target !== join.label ||
    elseArm.terminator.kind !== "jump" ||
    elseArm.terminator.target !== join.label ||
    join.terminator.kind !== "return" ||
    entry.instructions.length !== 3 ||
    read?.opcode !== "lda" ||
    read.mode !== "absolute" ||
    read.operand?.kind !== "absolute" ||
    read.operand.value !== cia2InterruptControl ||
    read.memory.length !== 1 ||
    !read.memory.some(
      ({ kind, address, width, volatile }) =>
        kind === "read" &&
        address.kind === "absolute" &&
        address.value === cia2InterruptControl &&
        width === 1 &&
        volatile,
    ) ||
    push?.opcode !== "pha" ||
    flag?.opcode !== "lda" ||
    flag.operand?.kind !== "label" ||
    (flag.mode !== "absolute" && flag.mode !== "zero-page") ||
    thenArm.instructions.length !== 3 ||
    stackPointer?.opcode !== "tsx" ||
    sample?.opcode !== "lda" ||
    sample.mode !== "absolute-x" ||
    sample.operand?.kind !== "absolute" ||
    sample.operand.value !== stackTop ||
    thenStore?.opcode !== "sta" ||
    thenStore.operand?.kind !== "label" ||
    (thenStore.mode !== "absolute" && thenStore.mode !== "zero-page") ||
    elseArm.instructions.length !== 2 ||
    zero?.opcode !== "lda" ||
    zero.mode !== "immediate" ||
    zero.operand?.kind !== "immediate" ||
    zero.operand.value !== 0 ||
    elseStore?.opcode !== "sta" ||
    elseStore.mode !== thenStore.mode ||
    elseStore.operand?.kind !== "label" ||
    elseStore.operand.label !== thenStore.operand.label ||
    (thenStore.operand.offset ?? 0) !== 0 ||
    (elseStore.operand.offset ?? 0) !== 0 ||
    thenStore.operand.addressByte !== undefined ||
    elseStore.operand.addressByte !== undefined ||
    thenStore.operand.transform !== undefined ||
    elseStore.operand.transform !== undefined ||
    thenStore.operand.addressTransform !== undefined ||
    elseStore.operand.addressTransform !== undefined ||
    join.instructions.length !== 2 ||
    pop?.opcode !== "pla" ||
    output?.opcode !== "sta" ||
    output.mode !== "absolute" ||
    output.operand?.kind !== "absolute" ||
    output.operand.value < machine.screenAddress ||
    output.operand.value > machine.screenEnd ||
    nmiJoinHasUnprovedObservers(input)
  )
    return blocks;

  return Object.freeze([
    Object.freeze({
      ...entry,
      terminator: Object.freeze({
        ...branch,
        opcode: "beq",
        target: elseArm.label,
        fallthrough: thenArm.label,
      }),
    }),
    Object.freeze({
      ...thenArm,
      instructions: Object.freeze([Object.freeze({ ...pop, source: sample.source }), thenStore]),
    }),
    Object.freeze({
      ...elseArm,
      instructions: Object.freeze([elseStore, pop]),
      terminator: Object.freeze({ kind: "fallthrough" as const, target: join.label }),
    }),
    Object.freeze({ ...join, instructions: Object.freeze([output]) }),
  ]);
}

/** Append the load needed to make one byte current in A; a register value is already current. */
export function appendLoadA(
  instructions: MachineInstruction[],
  value: LoweredValue,
  offset: number,
  state: FunctionLoweringState,
  source: SourceSpan,
): void {
  if (value.kind === "zero-extended" && offset === 0) {
    appendLoadA(instructions, value.low, 0, state, source);
    return;
  }
  if (value.kind === "stack") {
    if (offset !== 0) throw loweringFailure("Stack-retained value has only one byte", source);
    if (value.consume === true) {
      // The proof proved this is the last top-slot use. PLA leaves the byte in A
      // and raises SP, so the return emits one fewer pop. X still holds the SP
      // from the last TSX; keep it as the base for a bulk cleanup.
      if (state.stackDepth !== value.slot)
        throw loweringFailure("Consumed stack slot is not the live top", source);
      if (state.stackXValid) state.stackXBulkDepth = state.stackXDepth;
      instructions.push(
        machineInstruction(state.input.profile.cpu, "pla", "implied", null, [], source),
      );
      state.stackDepth -= 1;
      state.stackXValid = false;
      return;
    }
    // The retention proof admits only consumers that leave X and SP unchanged,
    // so one TSX serves every read until the next push, pop, call or register write.
    ensureStackX(instructions, state, source);
    instructions.push(
      machineInstruction(
        state.input.profile.cpu,
        "lda",
        "absolute-x",
        Object.freeze({
          kind: "absolute" as const,
          value: 0x0100 + state.stackDepth - value.slot + 1,
        }),
        [],
        source,
      ),
    );
    return;
  }
  if (value.kind === "register") {
    if (offset === 0) return;
    if (offset === 1 && value.registers === "ax") {
      instructions.push(
        machineInstruction(state.input.profile.cpu, "txa", "implied", null, [], source),
      );
      return;
    }
    throw loweringFailure("Register value does not retain the requested byte", source);
  }
  instructions.push(loadA(value, offset, state, source));
}

/**
 * Label a store with the logical byte it writes, so a check of the final code
 * can match it across builds. Typed addressing evidence is retained even without
 * equivalence observers because final cycle queries also need it.
 * @param instruction The emitted store.
 * @param label The source construct, object and byte the store writes.
 * @param input Lowering input that says whether observers need evidence.
 * @returns The labelled store.
 * @example labelStore(storeA(home, 0, state, span), { kind: "store", span, place, byte: 0 }, state.input)
 */
export function labelStore(
  instruction: MachineInstruction,
  label: MachineStoreLabel,
  input: { readonly observerEvidence?: boolean },
): MachineInstruction {
  if (input.observerEvidence !== true && label.access === undefined && label.result === undefined)
    return instruction;
  return Object.freeze({ ...instruction, storeLabel: Object.freeze({ ...label }) });
}

/** Store A into one byte of a retained place. */
export function storeA(
  place: LoweredValue,
  offset: number,
  state: FunctionLoweringState,
  source: SourceSpan,
): MachineInstruction {
  if (place.kind !== "storage" && place.kind !== "label") {
    throw loweringFailure("Destination is not a writable machine place", source);
  }
  return machineInstruction(
    state.input.profile.cpu,
    "sta",
    modeForValue(place),
    operandForValue(place, offset),
    [],
    source,
  );
}

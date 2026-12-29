import type { ProjectDiagnostic, SourceSpan } from "../project/types.js";
import type { BorrowedFillOrder } from "./borrowed-fill-loop.js";
import type { MachineResultCall } from "../storage/result-backing-types.js";
import type { ResultStoreProof } from "./result-store-proofs.js";
import type { MachineProgramDefect } from "./machine-defect.js";
import type { VicFieldTransform } from "./vic-fields.js";
import type { VicFetchDemand } from "../target/vic-fetch.js";
import type {
  InterferenceEdge,
  StorageBinder,
  StorageProfile,
  StorageRequest,
  StorageInventory,
  StorageClosureCertificate,
} from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";
import type { CpuFlag, CpuRegister, CpuFacts } from "../target/nmos6510.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { InterruptMaterializations } from "../semantic/interrupt-context-facts.js";
import type { InterruptExecutionContext } from "../semantic/interrupt-contexts.js";
import type { BindingId, PlacementConstraints } from "../frontend/semantic-types.js";
import type { ExecutionDomain } from "../semantic/interrupt-domains.js";
import type { StoragePlacement } from "../storage/storage-types.js";
import type { C64StartupInput, C64StartupPolicy } from "../layout/startup.js";
import type { ClosedObjectFacts } from "../semantic/closed-object-facts.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { OrderedScreenFill } from "../semantic/ordered-raw-writes.js";
import type { ConstantFillLoop } from "../semantic/constant-fill-loops.js";
import type {
  SemanticFunction,
  SemanticBlock,
  SemanticOperation,
  SemanticPlace,
} from "../semantic/operations.js";
import type { SemanticPosition } from "../semantic/whole-program.js";
import type { LoweredValue } from "./lower-control.js";
import type { C64ActiveScreenFact } from "./active-screen.js";
import type { ValueLifetime } from "../semantic/whole-program.js";
import type { FunctionStorageSelection } from "../storage/selection.js";
import type { BooleanCallProof } from "./lower-call.js";
import type { ByteComplementFacts, ByteComplementProof } from "./byte-value-availability.js";
import type { OptimizationFacts } from "./optimization-facts.js";
import type { RetainedIndexLocal } from "./retained-index-local.js";
import type { DestinationMoves } from "./copy-forward-destinations.js";
import type { PrivateFrameWinProof } from "./private-frame-win.js";

/** One masked-value comparison selected for an inline expert branch. */
export interface BooleanMaskTest {
  /** How the masked value is represented at the comparison. */
  readonly form: "byte" | "word" | "word-align" | "word-high";
  /** Byte or word constant compared against the masked value. */
  readonly constant: number;
  /** Compile-time mask value, or null for a runtime mask. */
  readonly mask: number | null;
  /** High mask byte of the word form; absent for the byte form. */
  readonly highMask?: number;
}

/** Symbolic byte identity retained for final reference/candidate observer checks. */
export interface ByteWindowAddress {
  /** Existing SFA request or resident data symbol, never a provisional numeric address. */
  readonly kind: "home" | "symbol";
  /** Exact request or symbol identity. */
  readonly id: string;
  /** Byte displacement inside that original object. */
  readonly offset: number;
}

/** Conditional machine-edge retention, not proof that a physical memory reload is unobservable. */
export interface ByteAvailabilityProof {
  /** Exact source function binding shared with the checked program. */
  readonly function: BindingId;
  /** This early window is admitted only in an ordinary mainline execution context. */
  readonly domain: "main";
  /** Original comparison's source range. */
  readonly producer: SourceSpan;
  /** Original bitwise consumer's source range. */
  readonly consumer: SourceSpan;
  /** Block whose reference EOR is replaced by value-preserving CMP. */
  readonly from: string;
  /** Single-entry successor which consumes that same byte with AND. */
  readonly to: string;
  /** Memory value held in A, including the reload which was omitted. */
  readonly left: ByteWindowAddress;
  /** Unchanged comparison/AND operand. */
  readonly right: ByteWindowAddress;
  /** A/P differences until independent overwrite/return are also final observer obligations. */
  readonly changedState: readonly ("a" | "n" | "z" | "c")[];
  /** Final physical/source/async checks must discharge the omitted read and changed A/P interval. */
  readonly pendingObservers: true;
}

/** One actual shaped edge and its source/entry facts; no CFG or memory fact is guessed. */
export interface ByteAvailabilityInput {
  /** Actual checked source binding owning both machine blocks. */
  readonly function: BindingId;
  /** Actual lowering context; IRQ/NMI variants retain ordinary reloads in this slice. */
  readonly domain: ExecutionDomain;
  /** Existing comparison block. */
  readonly producer: MachineBlock;
  /** Existing immediate bitwise successor. */
  readonly consumer: MachineBlock;
  /** Complete unchanged shaped function, including the sibling edge and ordinary exits. */
  readonly blocks: ReadonlyMap<string, MachineBlock>;
  /** All direct incoming edges to the successor, including long and unconditional edges. */
  readonly incomingEdges: number;
  /** Entry/address references prevent treating this edge as the successor's sole entry. */
  readonly externallyEntered: boolean;
}

/** Exact source/private/native-store window, conditional on complete final observers. */
export interface NativeStoreProof {
  /** Original source function whose arithmetic and variable are represented. */
  readonly function: BindingId;
  /** Only ordinary mainline contexts admit this selected store window. */
  readonly domain: "main";
  /** Actual selected code context after specialization. */
  readonly context: string;
  /** Actual owning machine block. */
  readonly block: string;
  /** Original scalar arithmetic; its captured source value remains identified. */
  readonly arithmetic: Extract<SemanticOperation, { readonly kind: "binary" }>;
  /** Source-variable write that remains in the selected output. */
  readonly write: Extract<SemanticOperation, { readonly kind: "store" }>;
  /** Original source reload replaced by the still-current accumulator. */
  readonly read: Extract<SemanticOperation, { readonly kind: "load" }>;
  /** Exact native indexed source consumer, whose store remains unchanged. */
  readonly consumer: Extract<SemanticOperation, { readonly kind: "store" }>;
  /** Original capture request remains in inventory until observer closure. */
  readonly captureRequestId: string;
  /** Actual source-variable home, not an inferred source-name match. */
  readonly variableRequestId: string;
  /** Complete removed capture/reload instructions, retaining their source and operand identities. */
  readonly removed: readonly MachineInstruction[];
  /** Whether ORA0 restores N/Z before the preserved stores. */
  readonly restoresFlags: boolean;
  /** Transient N/Z intervals remain an asynchronous observer obligation even with restoration. */
  readonly changedState: readonly ("n" | "z")[];
  /** No physical/source/raw/asynchronous observation is discharged by local matching. */
  readonly pendingObservers: true;
}

/** Source facts indexed once for one immutable function, shared by its machine contexts. */
export interface MachineFunctionSourceFacts {
  /** Exact source function; equal binding spellings are not enough after a rebuild. */
  readonly function: SemanticFunction;
  /** Shared whole-source object identities and still-pending observer obligations. */
  readonly objects: ClosedObjectFacts;
  /** Recognized induction facts owned by this exact source function. */
  readonly loops: readonly FixedLoopFacts[];
  /** Conditional private binding occupancy, not permission to overlay or remove a home. */
  readonly lifetimes: ReadonlyMap<string, ValueLifetime>;
  /** Explicit conditional representation; source facts alone never enable a rewrite. */
  readonly storage?: FunctionStorageSelection;
  /** Once-derived complement facts; field/cache selection remains an explicit Closed choice. */
  readonly complements?: ByteComplementFacts;
}

/** Optional internal handoff; carrying facts alone activates no representation change. */
export interface MachineSourceFacts {
  /** Original checked source, before the existing zero-page global placement reservation. */
  readonly program: WholeProgram;
  /** Explicit non-loop choice; omission keeps the existing register/flag selection. */
  readonly nonLoopBundle?: "direct" | "closed";
  /** Explicit finite loop construction; omission keeps original word lowering. */
  readonly loopPolicy?: FixedLoopPolicy;
  /** Selected cooperative startup construction; omission preserves the proof-derived default. */
  readonly startupPolicy?: C64StartupPolicy;
  /** Request a separate optimizer trial for an unreachable normal restore. */
  readonly omitDeadRestore?: true;
  /** One source function offered the wraparound clear of its selected caller-owned result. */
  readonly wrappingResultClear?: SemanticFunction;
  /** Trial the low-nine-bit computation for proved private sprite coordinates. */
  readonly spriteCoordinates?: true;
  /** Trial delivering a fresh accumulator byte directly to a fixed sprite pointer. */
  readonly spritePointers?: true;
  /** Use the proved counter interval at each selected ordinary-RAM row store. */
  readonly rawOrdinalRows?: readonly FixedLoopFacts[];
  /** Private source rows offered a register-held byte induction. */
  readonly heldRawRows?: readonly FixedLoopFacts[];
  /** Reuse one immediate tile across two consecutive held drawing rows. */
  readonly reuseHeldDrawingTile?: true;
  /** Trial the shared fill advance and carried unsigned index as one placement. */
  readonly drawingBiasFill?: true;
  /** One private caller with two floor calls that receive carry instead of a byte. */
  readonly privateFloorCarry?: SemanticFunction;
  /** One private frame predicate and its associated enemy reversal branch. */
  readonly privateFrameWinCarry?: SemanticFunction;
  /** Use guarded in-place Boolean changes only after the literal frame proof closes. */
  readonly privateBooleanTransitions?: true;
  /** Trial page-specific indexed stores for a proved screen and Color RAM clear. */
  readonly orderedScreenFills?: readonly OrderedScreenFill[];
  /** Use two closed zero-page streams for the exact full clear in the composed trial. */
  readonly orderedScreenFillUsesPointers?: true;
  /**
   * Counted loops offered as fills of one fixed array. Each is lowered as a
   * fill only where its function's lowering can prove it, loop by loop.
   */
  readonly constantFills?: readonly ConstantFillLoop[];
  /** Exact source functions offered the comparison-only short-circuit return selection. */
  readonly comparisonTailReturns?: readonly SemanticFunction[];
  /** Exact functions offered the paired sample and captured comparison delivery. */
  readonly inputGuardFunctions?: readonly SemanticFunction[];
  /** A closed straight-line body offered direct paired sprite publication. */
  readonly actorPublication?: SemanticFunction;
  /** Offer exact ordinary byte unit updates as a separate size construction. */
  readonly byteUnitUpdates?: true;
  /**
   * Offer direct input delivery alone, with a compact prefix in either body
   * order, or with the frame counter and input Booleans also held in Y.
   */
  readonly frameDelivery?:
    | "sample"
    | "compact-prefix-in-source-order"
    | "compact-prefix"
    | "register-state";
  /**
   * With the register-held frame state, also drop stores to private homes
   * that nothing reads and let returns fall into a shared bare return.
   */
  readonly tightBodies?: true;
  /**
   * With tight bodies, fold each register unit update of an ordinary module
   * byte into one memory `INC` or `DEC`.
   */
  readonly memoryUnitUpdates?: true;
  /**
   * With memory unit updates, compare a plain module byte after a call that
   * cannot change it instead of saving it before the call.
   */
  readonly callFirstComparisons?: true;
  /**
   * After call-first comparisons, publish the actors reading each plain input
   * where it is used and forming the second sprite pointer from the first.
   */
  readonly actorPublicationReads?: true;
  /**
   * After call-first comparisons, use values the machine already holds:
   * compare against an operand A still holds, and keep a repeated store
   * constant in a free index register.
   */
  readonly heldValueForms?: true;
  /**
   * Module bytes that move into borrowed zero-page bytes whose function homes
   * this lowering releases. Their accesses become zero-page accesses.
   */
  readonly zeroPageResidents?: readonly ZeroPageResident[];
  /** After resident addressing, deliver matching byte arguments directly in a private leaf. */
  readonly privateByteArguments?: true;
  /** After private argument delivery, evaluate saved support only on fresh fire. */
  readonly guardedSupport?: true;
  /** Encode the four certified resident initializer stores with one-byte addresses. */
  readonly narrowResidentInitializers?: true;
  /** Update the guarded player's certified byte column directly in memory. */
  readonly guardedColumnUpdates?: true;
  /** Object-only canonical ABI scope; never activates complement, loop or optimizer admission. */
  readonly objectOnly?: true;
  /** Immutable function keys avoid deriving or scanning source facts per machine variant. */
  readonly functions: ReadonlyMap<SemanticFunction, MachineFunctionSourceFacts>;
}

/**
 * One module byte that takes over a borrowed zero-page byte for the whole run.
 * The byte was the home of function storage that the selected lowering never
 * accesses, so startup still captures it before the byte's initializer runs.
 */
export interface ZeroPageResident {
  /** The module byte that moves. */
  readonly global: BindingId;
  /** Its zero-page address. */
  readonly address: number;
  /** The function homes released so the module byte can own the address. */
  readonly released: readonly string[];
}

/** The finite construction policies; these are internal recipes, not source options. */
export type FixedLoopPolicy =
  | "original"
  | "low-byte"
  | "x-first"
  | "y-first"
  | "flat-eight-x-first"
  | "flat-eight-y-first"
  | "mixed";

/** One emitted occurrence still belongs to the same checked source block and values. */
export interface FixedLoopOccurrence {
  /** Original immutable block, including original operations and storage positions. */
  readonly source: SemanticBlock;
  /** Source proof for an expanded body, absent for an ordinary block. */
  readonly loop: FixedLoopFacts | null;
  /** Source iteration, not a new SSA or storage identity. */
  readonly iteration: number | null;
}

/** Conditional loop provenance which final physical observers and debug evidence must consume. */
export interface FixedLoopProof {
  /** Exact source loop and its still-pending counter/range/alias obligations. */
  readonly loop: FixedLoopFacts;
  /** Actual selected machine-function context, not only the source declaration. */
  readonly context: string;
  /** Selected finite policy, independent of the non-loop bundle. */
  readonly policy: FixedLoopPolicy;
  /** Expanded source body with explicit per-iteration provenance. */
  readonly representation: "flat-eight";
  /** Actual generated blocks for each original source iteration. */
  readonly occurrences: readonly {
    /** Zero-based source iteration. */
    readonly iteration: number;
    /** Complete selected blocks, including bounds and variable-operation continuations. */
    readonly blocks: readonly string[];
  }[];
  /** Registers and arithmetic flags whose removed control intervals need final observation proof. */
  readonly changedState: readonly ("a" | "x" | "y" | "n" | "z" | "c" | "v")[];
  /** Source homes, removed control accesses and changed A/P intervals are not discharged here. */
  readonly pendingObservers: true;
}

/** Closed-storage obligations for one selected source word represented by one byte. */
export interface FixedCounterProof {
  /** Actual source index views consumed by this counter, not a span-derived association. */
  readonly indexUses?: readonly { readonly value: string; readonly consumer: SemanticOperation }[];
  /** Original loop, exits and pending source range/alias observations. */
  readonly loop: FixedLoopFacts;
  /** Exact selected machine context after domain specialization. */
  readonly context: string;
  /** Current memory representation; later register choices carry their own exact register. */
  readonly representation: "low-byte" | "x" | "y";
  /** Reference source word home remains observable until final validation proves otherwise. */
  readonly originalRequestId: string;
  /** Predeclared byte counter, never anonymous target storage. */
  readonly requestId: string | null;
  /** The positive first comparison is omitted; its source state interval still needs final proof. */
  readonly firstTestElided?: boolean;
  /** The sole trip stores at its exact first element and leaves without any remaining counter work. */
  readonly completedSingleTrip?: true;
  /** Original source value reads and any retained two-byte argument stages. */
  readonly reads: readonly { readonly value: string; readonly stagingRequestId: string | null }[];
  /** Conservative control/read intervals whose architectural differences remain to be checked. */
  readonly changedState: readonly ("a" | "x" | "y" | "n" | "z" | "c" | "v")[];
  /** Removed high-byte/control reads and changed A/P intervals still require final validation. */
  readonly pendingObservers: true;
}

/** Context-local counter representation; only its explicit owner can define a held register. */
export interface FixedCounterRuntime {
  /** Original immutable source loop. */
  readonly loop: FixedLoopFacts;
  /** Reference word storage retained until final observer closure. */
  readonly originalRequestId: string;
  /** A predeclared byte home, absent for a held-register representation. */
  readonly home: Extract<LoweredValue, { readonly kind: "storage" }> | null;
  /** Held index register, absent for a byte home. */
  readonly register: "x" | "y" | null;
  /** Sole pure parent-plus-one initializer, if its redundant word arithmetic can be omitted. */
  readonly parentInitialization: SemanticPlace | null;
  /** Explicit initialization/update writes allowed by the register proof. */
  readonly ownWrites: Set<MachineInstruction>;
  /** Logical reads and their existing argument stages. */
  readonly reads: Map<string, string | null>;
}

/** Per-function emission schedule and finite counter recipes; source IR remains immutable. */
export interface FixedLoopRuntime {
  /** Preserve source-block/index associations only for explicitly instrumented size closure. */
  readonly observerEvidence?: boolean;
  /** Selected CPU. */
  readonly cpu: CpuFacts;
  /** Source globals stored entirely in zero page by construction. */
  readonly zeroPageStoreLabels?: ReadonlySet<string>;
  /**
   * Whether anything may write this program's storage while an ordinary loop runs.
   *
   * An installed interrupt route, or a callable or interrupt root reachable from
   * outside, makes a module byte's value unstable between two ordinary
   * instructions. Loop work that depends on the byte staying put is unavailable
   * then, so the fact is carried here rather than re-derived from the schedule,
   * which cannot see the program's roots.
   */
  readonly interruptObservers: boolean;
  /** Source-admitted counters. */
  readonly counterFacts: readonly FixedLoopFacts[];
  /** Chosen register policy after joint nest proof. */
  readonly registers: Map<FixedLoopFacts, "x" | "y">;
  /** Counter-control operation owners. */
  readonly counterOperations: Map<SemanticOperation, FixedCounterRuntime>;
  /** Actual selected counter roots. */
  readonly counters: Map<string, FixedCounterRuntime>;
  /** Sole typed index consumers of held-register values. */
  readonly indexViews: Map<
    string,
    { readonly counter: FixedCounterRuntime; readonly consumer: SemanticOperation }
  >;
  /** Actual use of each native index view. */
  readonly consumedIndices: Set<string>;
  /** Complete source uses, indexed once; null represents a terminator use. */
  readonly consumers: ReadonlyMap<string, readonly (SemanticOperation | null)[]>;
  /** Existing argument-stage identities, indexed once. */
  readonly stageIds: ReadonlySet<string>;
  /** Actual blocks emitted for each original source block. */
  readonly sourceBlocks: Map<SemanticBlock, readonly string[]>;
  /** Canonical source function whose blocks are the stable association keys. */
  readonly sourceFunction?: SemanticFunction;
  /** Original source order. */
  readonly blockIndexes: ReadonlyMap<string, number>;
  /** Original predecessor edges. */
  readonly predecessors: ReadonlyMap<string, readonly string[]>;
  /** Original storage positions. */
  readonly positions: readonly SemanticPosition[];
  /** Emission-only block schedule. */
  readonly blocks: readonly SemanticBlock[];
  /** Each scheduled block's original source occurrence. */
  readonly occurrences: ReadonlyMap<string, FixedLoopOccurrence>;
  /** Removed pure initialization operations. */
  readonly omitted: ReadonlySet<SemanticOperation>;
  /** Body-defined values cleared at an expanded occurrence. */
  readonly expanded: ReadonlyMap<FixedLoopFacts, ReadonlySet<string>>;
  /** Counter-dependent values admitted for constant specialization. */
  readonly ordinalValues: ReadonlyMap<FixedLoopFacts, ReadonlySet<string>>;
  /** Explicit finite construction policy. */
  readonly policy: FixedLoopPolicy | undefined;
  /** Current source occurrence. */
  current: FixedLoopOccurrence | undefined;
  /** Actual blocks of each expanded iteration. */
  readonly emitted: Map<FixedLoopFacts, { iteration: number; blocks: readonly string[] }[]>;
}

/** Machine flags whose validity is tracked across structured instructions. */
export type MachineFlag = CpuFlag;

/** Machine registers whose values or stack state can be read or changed. */
export type MachineRegister = CpuRegister;

/** Registers and status flags read or changed by one machine operation. */
export interface MachineStateUse {
  /** Registers in stable architectural order. */
  readonly registers: readonly MachineRegister[];
  /** Status flags in stable architectural order. */
  readonly flags: readonly MachineFlag[];
}

/** Exact encoded size and path-cycle range for one selected instruction. */
export interface MachineCost {
  /** Encoded bytes. */
  readonly bytes: number;
  /** Cycles on the shortest documented path. */
  readonly minCycles: number;
  /** Cycles on the longest documented path. */
  readonly maxCycles: number;
}

/** Original source association, not a substitute for decoding the final CPU bus accesses. */
export interface MachineObserverOrigin {
  /** Existing source family whose producer emitted this sequence. */
  readonly kind: "raw" | "platform" | "typed";
  /** Exact original operation, retained through deferral, expansion and physical sharing. */
  readonly operation: Extract<
    SemanticOperation,
    { readonly kind: "memory-read" | "memory-write" | "platform" | "load" | "store" }
  >;
  /** Actual producer addressing recipe, before resource binding. */
  readonly recipe:
    | "raw-fixed"
    | "raw-indirect"
    | "raw-indexed"
    | "platform"
    | "typed-fixed"
    | "typed-indexed"
    | "typed-indirect";
  /** Producer position: raw/platform include setup; typed records enumerate effective bytes. */
  readonly position: number;
  /** Producer sequence length, including setup for raw/platform recipes. */
  readonly length: number;
  /** Low-first effective source byte; null identifies setup or a platform sequence member. */
  readonly byte: number | null;
  /** Exact selected platform variant, absent when this is not a platform sequence. */
  readonly variant?: string | null;
  /** Original logical typed place, distinct from any ABI pointer's home. */
  readonly place?: SemanticPlace;
  /** Register actually used by the selected typed index construction. */
  readonly indexRegister?: "x" | "y" | null;
  /** Packed displacement actually used by this typed construction, before byte addition. */
  readonly displacement?: number;
  /** Source element stride actually scaled for a direct indexed construction. */
  readonly stride?: number;
  /** Existing use-site unsigned maxima; conditional loop premises still need final closure. */
  readonly indexBounds?: ReadonlyMap<string, bigint>;
  /** Proved maximum of the scaled byte index actually held by `indexRegister`. */
  readonly indexValueMaximum?: number;
  /** Evaluated source address value before binding; never the generated raw pointer's home. */
  readonly addressInput?: LoweredValue;
}

/**
 * A store into a frame home that a cleanup moved earlier than lowering wrote it.
 *
 * The home now receives its value at the moved store, before the operations
 * that ran between the two stores, so its occupancy must start there. Storage
 * extends the home's occupancy from the moved store's position through the
 * position of the store it replaced, after checking that every instruction
 * between the moved store and the home's next access is attributed to a
 * position where the home is then occupied. A home whose check fails keeps the
 * occupancy it was declared with.
 */
export interface MachineEarlyWrite {
  /** Source span of the store this one replaced; its position ends the extension. */
  readonly through: SourceSpan;
  /**
   * The sealed occupancy already covers this store. Only the shorter occupancy of a record or
   * array, which begins where a complete new object is built, has to be extended for it.
   */
  readonly shorterOnly?: true;
}

/** Operand of one structured machine instruction before or after resource binding. */
export type MachineOperand =
  | { readonly kind: "register"; readonly register: MachineRegister }
  | { readonly kind: "immediate"; readonly value: number }
  | { readonly kind: "absolute"; readonly value: number }
  | {
      readonly kind: "label";
      readonly label: string;
      readonly offset?: number;
      readonly addressByte?: "low" | "high";
      readonly transform?: VicFieldTransform;
      /** Layout-owned address relation resolved after final placement. */
      readonly addressTransform?: "sprite-pointer-table" | "block-index";
    }
  | {
      readonly kind: "storage";
      readonly requestId: string;
      readonly offset?: number;
      readonly addressByte?: "low" | "high";
    }
  | { readonly kind: "indirect-y"; readonly requestId: string; readonly offset?: number };

/** Address observed by a structured memory effect. */
export type MachineMemoryAddress =
  | { readonly kind: "absolute"; readonly value: number }
  | { readonly kind: "symbolic"; readonly label: string; readonly offset?: number }
  | { readonly kind: "storage"; readonly requestId: string; readonly offset?: number }
  | { readonly kind: "indirect-y"; readonly requestId: string; readonly offset?: number }
  | { readonly kind: "indirect-y-bound"; readonly pointer: number; readonly displacement: number };

/** One ordered memory access retained independently from opcode spelling. */
export interface MachineMemoryEffect {
  /** Read or write direction. */
  readonly kind: "read" | "write";
  /** Address identity before or after final resource binding. */
  readonly address: MachineMemoryAddress;
  /** Access width in bytes. */
  readonly width: 1 | 2;
  /** Whether the access count and order are observable. */
  readonly volatile: boolean;
  /** Zero-based order among accesses belonging to the source operation. */
  readonly order: number;
}

/**
 * The logical byte a store writes, recorded by the lowering that emitted it. A
 * check of the final code identifies the store by this label rather than by its
 * address, which differs between layouts, and still confirms the address
 * wherever the instruction makes it visible.
 */
export interface MachineStoreLabel {
  /** Original aggregate constructor for a counted member copy into an ordinary typed place. */
  readonly construction?: Extract<SemanticOperation, { readonly kind: "aggregate" }>;
  /** Original logical result interval; the incoming address slot is not the result object. */
  readonly result?: ResultStoreProof;
  /** Source construct that owns the write: a store, a construction or a constant initializer. */
  readonly kind: "store" | "aggregate" | "initializer";
  /** Source span of that construct; with the byte, the store's identity in every build. */
  readonly span: SourceSpan;
  /** Object written, or null for a raw address or the caller's hidden result pointer. */
  readonly place: SemanticPlace | null;
  /** Byte offset inside the stored, constructed or initialized value. */
  readonly byte: number;
  /** Actual addressing recipe, also retained in builds without equivalence observers. */
  readonly access?: MachineObserverOrigin;
  /** Lowering's exact pointer or direct-index formation through this store, before final binding. */
  readonly formation?: readonly MachineInstruction[];
  /** Authentic unchecked occurrence; an assumption also requires positive final RAM-input evidence. */
  readonly unboundedIndex?: {
    /** Exact source program whose guard/recurrence queries supplied no index bound. */
    readonly program: WholeProgram;
  };
  /**
   * Inclusive byte envelope relative to a typed root or in the raw address domain.
   * A raw end above $ffff records wrapping and is split only at final consumption.
   */
  readonly range?: {
    /** First possible written byte. */
    readonly start: number;
    /** Last possible written byte, including element scaling and this store's byte. */
    readonly end: number;
    /** Exact source program whose per-use proof produced this envelope. */
    readonly program: WholeProgram;
    /** Typed loop premises; a raw store's guards belong to its complete captured region. */
    readonly premises: readonly FixedLoopFacts[];
  };
}

/** One legal or bindable NMOS instruction with explicit effects and cost. */
export interface MachineInstruction {
  /** Original typed or startup interrupt transaction; only its producer authenticates this recipe. */
  readonly interruptPublication?: readonly MachineInstruction[];
  /** Original aggregate call arms and their actual result-pointer setup, in every build mode. */
  readonly resultCalls?: readonly MachineResultCall[];
  /** Opt-in original access associations; optional memory effects are not their bus oracle. */
  readonly observerOrigins?: readonly MachineObserverOrigin[];
  /** Logical destination retained for final equivalence and cycle proofs. */
  readonly storeLabel?: MachineStoreLabel;
  /** Lowercase mnemonic; validation rejects anything outside the selected CPU grid. */
  readonly opcode: string;
  /** Physical addressing mode, or `storage` before final home binding. */
  readonly mode: string;
  /** Structured operand, never assembly text. */
  readonly operand: MachineOperand | null;
  /** Architectural state read by the instruction. */
  readonly uses: MachineStateUse;
  /** Architectural state changed by the instruction. */
  readonly defines: MachineStateUse;
  /** Ordered memory effects caused by this instruction. */
  readonly memory: readonly MachineMemoryEffect[];
  /** Exact selected form cost. */
  readonly cost: MachineCost;
  /** Source span which selected the instruction, when one exists. */
  readonly source: SourceSpan | null;
  /** Every source position of an instruction that several blocks share, the owner's one first. */
  readonly sharedSources?: readonly SourceSpan[];
  /** Original source iteration for an expanded body; not a new source value or scope. */
  readonly sourceIteration?: number;
  /** Size-neutral identity operand retained only until post-layout compaction. */
  readonly foldedIdentity?: true;
  /** Immediate value produced by one final-placement VIC field transform. */
  readonly foldedVicField?: true;
  /** Layout resolved a symbolic block index to its immediate value. */
  readonly foldedBlockIndex?: true;
  /** Loader or call-site attribution for one instruction in a KERNAL load sequence. */
  readonly loadUnitRole?: "loader" | "callSite";
  /**
   * Stack bytes this `txs` releases, counted from the base the preceding `tsx` captured.
   *
   * Setting the stack pointer directly usually leaves the stack's contents unknowable, and anything
   * reasoning about them has to give up at that point. A generated frame unwind is the exception:
   * it raises the pointer by a figure the lowering itself computed, so the bytes it releases and the
   * bytes still beneath them are both known. Recording the figure keeps that knowledge with the
   * instruction rather than inviting a later pass to re-derive it from the surrounding arithmetic.
   *
   * The count is measured from the captured base and not from the depth at this instruction,
   * because the two can differ: reading the topmost slot with a pop between the capture and the
   * write-back consumes a byte that the write-back then restores. Anything following this field has
   * to apply it the same way.
   */
  readonly releasesStackBytes?: number;
  /**
   * The instruction's N/Z are consumed at its current position and must not be
   * folded into an earlier TAX/TYA. A variable-shift count keeps its zero gate
   * here; moving the transfer earlier would let an intervening value load own Z.
   */
  readonly noReloadFold?: true;
  /** This store writes a frame home earlier than lowering placed its store. */
  readonly earlyWrite?: MachineEarlyWrite;
}

/** Unconditional transfer to another structured block. */
export interface MachineJumpTerminator {
  /** Terminator discriminator. */
  readonly kind: "jump";
  /** Official jump mnemonic. */
  readonly opcode: "jmp";
  /** Destination block or function label. */
  readonly target: string;
  /** Exact jump cost. */
  readonly cost: MachineCost;
  /**
   * The jump continues the program into another body, which may be placed
   * directly after this block so that control falls into it for nothing.
   * Layout drops the jump only when it has placed the target there; anywhere
   * else the jump stays.
   */
  readonly continuation?: true;
  /** Source call this continuation replaced, kept for debug and proof owners. */
  readonly source?: SourceSpan;
}

/** In-range conditional transfer with one explicit fallthrough block. */
export interface MachineBranchTerminator {
  /** Terminator discriminator. */
  readonly kind: "branch";
  /** Official conditional-branch mnemonic. */
  readonly opcode: string;
  /** Taken destination. */
  readonly target: string;
  /** Untaken destination. */
  readonly fallthrough: string;
  /** Flag consumed by the branch. */
  readonly uses: MachineStateUse;
  /** Exact path cost. */
  readonly cost: MachineCost;
}

/** Monotonic inverse-branch-over-jump replacement for an out-of-range branch. */
export interface MachineLongBranchTerminator {
  /** Terminator discriminator. */
  readonly kind: "long-branch";
  /** Inverse branch which skips the following absolute jump. */
  readonly opcode: string;
  /** Original untaken destination reached by the inverse branch. */
  readonly fallthrough: string;
  /** Structured absolute jump to the original taken destination. */
  readonly jump: {
    readonly opcode: "jmp";
    readonly target: string;
    readonly cost: MachineCost;
  };
  /** Flag consumed by the inverse branch. */
  readonly uses: MachineStateUse;
  /** Combined five-byte path cost. */
  readonly cost: MachineCost;
}

/** Function return through the hardware call stack. */
export interface MachineReturnTerminator {
  /** Terminator discriminator. */
  readonly kind: "return";
  /** Official return mnemonic. */
  readonly opcode?: "rts";
  /** Exact return cost when already selected. */
  readonly cost?: MachineCost;
}

/** Deliberate adjacent transfer with no emitted instruction. */
export interface MachineFallthroughTerminator {
  /** Terminator discriminator. */
  readonly kind: "fallthrough";
  /** Required immediately adjacent destination. */
  readonly target: string;
  /** Source call a continuation into another body replaced, kept for proof owners. */
  readonly source?: SourceSpan;
}

/** Terminal block which cannot execute another instruction. */
export interface MachineUnreachableTerminator {
  /** Terminator discriminator. */
  readonly kind: "unreachable";
}

/** Structured control transfer ending one machine block. */
export type MachineTerminator =
  | MachineJumpTerminator
  | MachineBranchTerminator
  | MachineLongBranchTerminator
  | MachineReturnTerminator
  | MachineFallthroughTerminator
  | MachineUnreachableTerminator;

/** Ordered instruction sequence with one structured terminator. */
export interface MachineBlock {
  /** Original aggregate call transport retained when an authenticated call becomes a tail transfer. */
  readonly resultCalls?: readonly MachineResultCall[];
  /** Construction origins of a shared helper block, not an execution or preemption proof. */
  readonly observerBodies?: readonly MachineBodyOrigin[];
  /**
   * Entry labels of every function a tail-transferring dispatch block can reach.
   *
   * A block that leaves through `jmp (pointer)` returns nothing itself; the function it reaches
   * returns to whoever called the block. Validation therefore cannot read this block's own exit
   * for the facts a caller needs, and must consult the recorded candidates instead. Only a block
   * whose transfer target is chosen at run time carries this.
   *
   * These are plain function entry labels, so the label redirection applied when physically
   * identical bodies are shared does not rewrite them — it only remaps interrupt-root duplicates
   * and their block labels. Extending that redirection to other labels means remapping these too.
   *
   * Not to be confused with the whole-program map of the same name, which associates each
   * indirect call operation with the source bindings it may reach. That one is keyed by operation
   * and holds binding identities; this one belongs to a single machine block and holds the link
   * labels those bindings were given.
   */
  readonly indirectTargets?: readonly string[];
  /** Stable link label. */
  readonly label: string;
  /** Exact physical origin after final block layout. */
  readonly origin?: number;
  /** Instructions in exact execution order. */
  readonly instructions: readonly MachineInstruction[];
  /** Final structured transfer. */
  readonly terminator: MachineTerminator;
}

/** One original body/ABI association retained when physically identical code is shared. */
export interface MachineBodyOrigin {
  /** Exact source body, never a generated-name match. */
  readonly sourceFunction: BindingId;
  /** Construction descriptor only; actual invocation requires the original execution proof. */
  readonly executionContext: InterruptExecutionContext;
}

/** Compile-time identity of the indexed aggregate base held in the shared address pair. */
export interface AggregateAddressCache {
  /** Stable identity of the aggregate root and scaled index sources. */
  readonly key: string;
  /** Source binding whose packed bytes the pointer addresses. */
  readonly rootBindingKey: string;
  /** Storage homes whose current values contributed dynamic index terms. */
  readonly indexRequestIds: readonly string[];
}

/** One reachable source/startup function in structured machine form. */
export interface MachineFunction {
  /** Original generated startup-loop tokens; only their producer can authenticate these captures. */
  readonly startupLoopProofs?: readonly MachineBlock[];
  /** Maximum bytes the body itself pushes on the hardware stack. */
  readonly stackBytes?: number;
  /** Actual full-object capture demands, not a proof that their copies or consumers are safe. */
  readonly observerCaptures?: readonly {
    /** Exact original evaluated aggregate operation. */
    readonly operation: Extract<SemanticOperation, { readonly kind: "place-address" }>;
    /** Actual producer-created temporary; never reconstructed from its generated spelling. */
    readonly requestId: string;
  }[];
  /** Original source blocks and their actual emitted blocks, including conditional Original loops. */
  readonly observerBlocks?: readonly (readonly [SemanticBlock, readonly string[]])[];
  /** Source-to-physical block mapping for costing, including direct lowering. */
  readonly cycleBlocks?: readonly (readonly [SemanticBlock, readonly string[]])[];
  /** All body-construction associations retained by physical sharing, not an invocation proof. */
  readonly observerBodies?: readonly MachineBodyOrigin[];
  /**
   * Body-construction/ABI provenance, possibly for retained or shared code, not execution proof.
   * Observers must also use the original complete execution analysis.
   */
  readonly executionContext?: InterruptExecutionContext;
  /** Original source owner, independent of display names and context-specific code labels. */
  readonly sourceFunction?: BindingId;
  /** Stable link identity. */
  readonly id: string;
  /** Source display name retained only for readable assembly and evidence. */
  readonly sourceName?: string;
  /** Fixed origin when platform startup owns it. */
  readonly origin?: number;
  /** Blocks in selected layout order. */
  readonly blocks: readonly MachineBlock[];
  /** Conditional byte-retention observers to validate before accepting the complete candidate. */
  readonly byteAvailabilityProofs?: readonly ByteAvailabilityProof[];
  /** One original byte local whose selected index and debugger range must be validated. */
  readonly retainedIndexLocal?: RetainedIndexLocal;
  /** Private requests whose certified RAM slots no longer receive their values. */
  readonly unmaterializedHomes?: readonly string[];
  /** One local held in A from the fixed read through two ordered byte writes. */
  readonly retainedByteCapture?: {
    /** The original source binding, whose reserved home no longer contains the value. */
    readonly binding: BindingId;
    /** The single selected block containing the complete read/write/write sequence. */
    readonly block: string;
    /** Original instruction spans, in read/write/write order, for final debug reconciliation. */
    readonly spans: readonly [SourceSpan, SourceSpan, SourceSpan];
  };
  /** Optimized ordinary main with a proved nonreturning single PAL raster wait. */
  readonly mayReorderRasterMain?: true;
  /** Conditional capture/reload coalescing before proved native indexed stores. */
  readonly nativeStoreProofs?: readonly NativeStoreProof[];
  /** Pending old-home/new-read/cache/A/P obligations from selected complement recipes. */
  readonly byteComplementProofs?: readonly ByteComplementProof[];
  /** Pending reference capture/read and asynchronous state obligations at selected Boolean calls. */
  readonly booleanCallProofs?: readonly BooleanCallProof[];
  /** Conditional source/control/home and occurrence records from fixed-loop selection. */
  readonly fixedLoopProofs?: readonly FixedLoopProof[];
  /** Pending original/new counter homes, word reconstruction and changed-state observations. */
  readonly fixedCounterProofs?: readonly FixedCounterProof[];
  /**
   * Source loops this body lowers as fills, by the loop's header block. The
   * fill replaces the whole loop, so later loop passes must leave these
   * labels alone.
   */
  readonly constantFills?: readonly ConstantFillLoop[];
  /** Optional source placement retained until final layout. */
  readonly placement?: PlacementConstraints;
  /** Qualified cooperative NMI entries must publish at the profile's common low byte. */
  readonly nmiPublicationEntry?: true;
  /** CPU frame plus the actual register/status saves of this selected NMI entry. */
  readonly nmiEntryStackBytes?: number;
}

/** Immutable, mutable or zero-initialized non-function object. */
export interface MachineDataObject {
  /** Stable object identity. */
  readonly id: string;
  /** Source display name retained only for readable assembly and evidence. */
  readonly sourceName?: string;
  /** Platform-layout ownership class. */
  readonly kind: "immutable" | "global" | "bss" | "asset";
  /** Semantic asset identity for an asset object. */
  readonly assetId?: string;
  /** False for ordinary raw data that does not feed a VIC sprite-block operand. */
  readonly vicSpriteBlocks?: boolean;
  /** True when the handler requires this object to be visible to the VIC. */
  readonly vicVisible?: boolean;
  /** True when this object is the program's active VIC screen matrix. */
  readonly vicScreenRole?: boolean;
  /** Exact bytes the VIC consumer reads from this object, when derived. */
  readonly vicConsumerBytes?: number;
  /** Required byte alignment. */
  readonly alignment: number;
  /** Exact resident bytes; BSS bytes are explicit zeroes in this phase. */
  readonly bytes: readonly number[];
  /** Optional source placement retained until final layout. */
  readonly placement?: PlacementConstraints;
  /**
   * Bytes the video chip fetches from this object, inferred from the program.
   * Placement must keep each of these runs reachable by the chip; the rest of
   * the object is ordinary storage, which is what separates this from a region
   * the author wrote against the whole object.
   */
  readonly vicFetch?: VicFetchDemand;
  /** Mutable global storage is allocated from the selected zero-page window. */
  readonly zeropage?: boolean;
}

/** Closed structured machine program before terminal serialization. */
export interface MachineProgram {
  /** Conditional demand/occupancy changes and original authority for final observer checks. */
  readonly storageSelection?: {
    /** Complete original declarations and discovered requests before projection. */
    readonly originalInventory: StorageInventory;
    /** Exact original source packets, including sealed replacement authority. */
    readonly sourceFacts: MachineSourceFacts;
    /** Requests removed only by explicit replacement and complete reference absence. */
    readonly omitted: readonly StorageRequest[];
    /** Physical/raw/alias/asynchronous observers remain a separate acceptance gate. */
    readonly pendingObservers: true;
  };
  /** Reachable ordinary functions in semantic order. */
  readonly functions: readonly MachineFunction[];
  /** Resident globals and immutable data. */
  readonly data: readonly MachineDataObject[];
  /** Selected platform startup and return owner. */
  readonly startup: MachineFunction;
  /** Compiler-proved startup choice; final layout binds actual borrowed caller bytes. */
  readonly c64Startup?: Omit<C64StartupInput, "profile">;
  /** Complete finite storage demand discovered by lowering/binding. */
  readonly requiredStorage: readonly StorageRequest[];
  /** Source-derived steady-state regions when the program provably never returns. */
  readonly cycleRegions?: import("../semantic/cycle-regions.js").CycleRegionCatalogue;
  /** Checked roots and effects retained for cycle-proof interrupt closure, including branch-only builds. */
  readonly cycleSource?: WholeProgram;
  /** Costing-only induction facts; these never authorize a lowering transformation. */
  readonly cycleLoops?: readonly FixedLoopFacts[];
  /** Final data-label addresses retained solely for physical cycle-proof envelopes. */
  readonly cycleData?: readonly (readonly [string, number])[];
  /** Final layout's actual storage certificate, retained only for physical cycle proofs. */
  readonly cycleStorage?: StorageClosureCertificate;
  /** Complete request set covered by the expected final certificate. */
  readonly certifiedStorage?: readonly StorageRequest[];
  /**
   * Homes that some value never reaches, because a register holds it all its life. Those that are
   * not in the certified set have no address any more.
   */
  readonly registerHomes?: readonly StorageRequest[];
  /** Expected final inventory certificate identity for compiler-produced programs. */
  readonly storageInventoryHash?: string;
  /** Target profile identity against which final storage must be certified. */
  readonly storageProfileId?: string;
  /** Exact admitted address windows used to validate every certified home. */
  readonly storageProfile?: StorageProfile;
}

/** Inputs required by direct machine lowering. */
export interface MachineLoweringInput {
  /** Offer the direct fill form; publication still requires its original and selected layouts. */
  readonly borrowedFill?: BorrowedFillOrder;
  /** Retain internal source/access evidence for size reference/candidate closure; none omits it. */
  readonly observerEvidence?: boolean;
  /**
   * Give canonical temporaries and private locals only the occupancy their
   * values need. Set for a build that is published as it stands; an optimized
   * proof reference leaves it unset because its candidates are proved against
   * homes that each have one owner for the whole function.
   */
  readonly narrowLifetimes?: true;
  /** Collect authentic observer metadata without enabling folding, removal or stronger bounds. */
  readonly metadataOnly?: true;
  /** Source binding identities mapped to display names; never used for semantic lookup. */
  readonly bindingNames?: ReadonlyMap<string, string>;
  /** Closed reachable semantic program. */
  readonly program: WholeProgram;
  /** Unique active VIC screen relation, when already derived from the program. */
  readonly c64ActiveScreen?: C64ActiveScreenFact;
  /** Precomputed source facts for a selected attempt; absent on direct none lowering. */
  readonly sourceFacts?: MachineSourceFacts;
  /** Existing constructor selected by a canonical resource retry; recipe facts take precedence. */
  readonly startupPolicy?: C64StartupPolicy;
  /** Optimized-candidate facts; absent keeps the canonical direct lowering path inert. */
  readonly optimizationFacts?: OptimizationFacts;
  /** Actual provisional physical facts, absent during allocation-independent construction. */
  readonly placement?: StoragePlacement;
  /**
   * Lifetime and call-overlap conflicts between storage requests.
   *
   * An edge is the statement that two requests can never share one address,
   * which is what allocation then enforces. It is carried here rather than
   * re-derived because a conclusion drawn from the absence of a reported
   * conflict would be a guess; and because later allocation rounds only ever
   * add edges, an edge present here is present in the final placement too.
   */
  readonly storageInterference?: readonly InterferenceEdge[];
  /** Complete original logical declarations; selected demand is closed after lowering. */
  readonly logicalStorage?: StorageInventory;
  /** NMI local bindings omitted before allocation; lowering only realises this exact set. */
  readonly elidedLocalBindings?: ReadonlySet<string>;
  /** Zero-extending conversion results whose low byte stays in A. */
  readonly zeroExtensionValues?: ReadonlySet<string>;
  /** NMI local bindings retained on the hardware stack for this handler. */
  readonly stackRetainedBindings?: ReadonlySet<string>;
  /** Source binding keys for those stack-retained locals. */
  readonly stackRetainedLocalKeys?: ReadonlySet<string>;
  /** Stack-retained load results consumed with PLA at their final top-slot use. */
  readonly stackConsumedValues?: ReadonlySet<string>;
  /** Size mode may place ordinary function homes in spare zero-page bytes. */
  readonly preferZeroPage?: boolean;
  /** Exact selected target facts. */
  readonly profile: TargetProfile;
  /** Precomputed raw ABI/storage demands, never execution or capture evidence. */
  readonly retainedInterrupts?: InterruptMaterializations;
  /** Emit a pre-division zero test and non-returning target stop when selected. */
  readonly divisionZeroCheck?: boolean;
  /** Check dynamic fixed-array ordinals before forming their machine addresses. */
  readonly boundsCheck?: boolean;
  /** Read one already-loaded source span for a user-facing arithmetic diagnostic. */
  readonly sourceText?: (span: SourceSpan) => string;
}

/** Complete lowering result, or a terminal unsupported/invalid input reason. */
export type MachineLoweringResult =
  | {
      readonly kind: "complete";
      /** Exact complete requests/results used for this machine's certification and allocation. */
      readonly inventory: StorageInventory;
      /** One selected frame predicate and reversal, pending exact linked validation. */
      readonly privateFrameWin?: PrivateFrameWinProof;
      /** Values the cleanup computed straight into their variable, when there was one. */
      readonly destinationMoves?: DestinationMoves;
      readonly program: MachineProgram;
      readonly binder: StorageBinder;
      /** Warnings that depend on the machine sequence actually selected. */
      readonly diagnostics: readonly ProjectDiagnostic[];
    }
  | {
      readonly kind: "error";
      readonly reason: string;
      readonly source: SourceSpan | null;
      /** Exact user-facing code selected by a structured lowering failure. */
      readonly code?: "E10143" | "E10273";
      /** Named objects, addresses or intervals which contributed to the failure. */
      readonly contributors?: readonly string[];
      /** One concrete action the author can take, reported apart from the message. */
      readonly help?: string;
    };

/** Bound machine program or a terminal post-closure-storage failure. */
export type MachineBindingResult =
  | { readonly kind: "complete"; readonly program: MachineProgram }
  | {
      readonly kind: "error";
      readonly reason: "certificate" | "missing-storage" | "invalid-storage";
      readonly requestId: string | null;
      /**
       * The failed check and its source construct, when the refusal came from validating the
       * bound program. Storage failures carry their own witness and leave this absent.
       */
      readonly defect?: MachineProgramDefect;
    };

/** Legal instruction validation or a rejected candidate without partial output. */
export type MachineValidationResult =
  | { readonly kind: "complete"; readonly instruction: MachineInstruction }
  | { readonly kind: "error"; readonly reason: "opcode-mode" | "cost" | "operand" | "flag" };

/** Final branch layout or a terminal malformed-label failure. */
export type BranchRepairResult =
  | {
      readonly kind: "complete";
      readonly function: MachineFunction;
      readonly byteLength: number;
    }
  | { readonly kind: "error"; readonly reason: "missing-label" | "invalid-size" };

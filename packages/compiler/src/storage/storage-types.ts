import type { BindingId, SemanticType } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import type { SemanticOperation, SemanticTerminator } from "../semantic/operations.js";
import type { ValueLifetime, WholeProgram } from "../semantic/whole-program.js";
import type { ExecutionDomain } from "../semantic/interrupt-domains.js";
import type { InterruptExecutionContext } from "../semantic/interrupt-contexts.js";
import type { MachineProgram } from "../machine/machine-types.js";
import type { CallResultBacking } from "./result-backing-types.js";

/** Complete selected demand, or an inconsistent source/result representation. */
export type MachineStorageProjection =
  | {
      /** Requests/results and late discovery agree before any allocation. */
      readonly kind: "complete";
      /** Complete inventory consumed by certification, allocation and shared re-closure. */
      readonly inventory: StorageInventory;
      /** Only surviving machine-discovered requests may be rediscovered. */
      readonly lateRequests: readonly StorageRequest[];
      /** Original demand and source authority remain pending final observer validation. */
      readonly evidence?: NonNullable<MachineProgram["storageSelection"]>;
    }
  | {
      /** Missing or inconsistent actual backing is not a resource rejection. */
      readonly kind: "error";
      /** Specific internal result representation which could not be established. */
      readonly reason: string;
      /** Original function needing that representation. */
      readonly source: SourceSpan;
    };

/** Function-execution storage categories owned by static frame allocation. */
export type StorageClass =
  | "parameter"
  | "return-stage"
  | "local"
  | "argument-stage"
  | "temporary"
  | "pointer"
  | "spill"
  | "helper-scratch";

/** Placement requirement known before a concrete address is selected. */
export type StorageRegionRequirement = "zero-page-required" | "zero-page-preferred" | "ram";

/** One function-owned value which requires a static memory home. */
export interface StorageRequest {
  /** Stable semantic identity of this storage demand. */
  readonly id: string;
  /** Purpose of the requested storage. */
  readonly storageClass: StorageClass;
  /** Source function which owns the value. */
  readonly owner: BindingId;
  /** Invocation domain for a private home; absent on older single-domain inputs. */
  readonly domain?: ExecutionDomain;
  /** Handler invocation whose private home owns this demand, when in IRQ code. */
  readonly activationRoot?: string;
  /** Source binding when the request represents declared storage. */
  readonly binding: BindingId | null;
  /** Semantic value identity when the request represents a computed value. */
  readonly value: string | null;
  /** Exact source type, or null for target-created scratch with no source type. */
  readonly type: SemanticType | null;
  /** Required byte width. */
  readonly bytes: number;
  /** Required power-of-two address alignment. */
  readonly alignment: number;
  /** Required or preferred memory region. */
  readonly region: StorageRegionRequirement;
  /** Two-byte address used by NMOS JMP (indirect), whose low byte cannot be $FF. */
  readonly pageSafeIndirect?: boolean;
  /** Value remains live across all source execution and interrupt domains. */
  readonly persistent?: boolean;
  /** Exact or conservative lifetime used for interference. */
  readonly lifetime: ValueLifetime;
  /** Source location which explains the request, when one exists. */
  readonly source: SourceSpan | null;
  /** Stable human-readable reason for the demand. */
  readonly reason: string;
}

/** ABI location of one completed function result. */
export type ResultLocation =
  | { readonly kind: "a" }
  | { readonly kind: "ax" }
  | { readonly kind: "storage"; readonly requestId: string }
  | {
      /** The byte is not materialized; these two private sites consume its floor predicate in C. */
      readonly kind: "private-floor-predicate";
      /** Pre-movement call whose carry-clear edge allows a launch. */
      readonly support: string;
      /** Post-movement call whose carry-set edge increases the row. */
      readonly gravity: string;
    }
  | {
      /** The frame's Boolean is carried directly in C. */
      readonly kind: "private-frame-predicate";
      /** The sole linked caller's block consumes carry immediately after the call. */
      readonly consumer: string;
    }
  | {
      /** A proved complete source object replaces the hidden result pointer. */
      readonly kind: "fixed-object";
      /** Fully resolved source object, never an erased intermediate pointer. */
      readonly objectBindingId: BindingId;
      /** Source frame owning private object bytes, or null for a verified global. */
      readonly owner: BindingId | null;
      /** Complete packed object width. */
      readonly bytes: number;
      /** Actual retained private object request, or null only for a global. */
      readonly backingRequestId: string | null;
    };

/** ABI result decision for one reachable source function. */
export interface FunctionResultLocation {
  /** Source function. */
  readonly function: BindingId;
  /** Entry domain when the same source function has distinct private homes. */
  readonly domain?: ExecutionDomain;
  /** Handler invocation owning this result's private storage, when relevant. */
  readonly activationRoot?: string;
  /** Selected result location. */
  readonly location: ResultLocation;
}

/** Complete provisional function-storage inventory. */
export interface StorageInventory {
  /** Closed semantic program which owns the requests. */
  readonly program: WholeProgram;
  /** Deterministically ordered static storage requests. */
  readonly requests: readonly StorageRequest[];
  /** Result ABI decisions in semantic function order. */
  readonly results: readonly FunctionResultLocation[];
  /** NMI local bindings whose request was omitted before allocation. */
  readonly elidedLocalBindings?: ReadonlySet<string>;
  /** Zero-extending conversion results kept in A for an elided word local. */
  readonly zeroExtensionValues?: ReadonlySet<string>;
  /** NMI local bindings retained on the hardware stack for this handler. */
  readonly stackRetainedBindings?: ReadonlySet<string>;
  /** Source binding keys for those stack-retained locals. */
  readonly stackRetainedLocalKeys?: ReadonlySet<string>;
  /** Load results consumed with PLA because they are the last top-of-stack use. */
  readonly stackConsumedValues?: ReadonlySet<string>;
  /** Keep private values off every byte a read of a run-time address may find. */
  readonly separateExposed?: true;
}

/** One inclusive address window available to SFA. */
export interface StorageRange {
  /** First usable address. */
  readonly start: number;
  /** Last usable address. */
  readonly end: number;
}

/** Memory and stack resources supplied by the selected target. */
export interface StorageProfile {
  /** Stable selected profile identity used by closure evidence. */
  readonly profileId?: string;
  /** Inclusive zero-page windows available to compiler-owned storage. */
  readonly zeroPage: readonly StorageRange[];
  /** Inclusive ordinary-RAM windows available to compiler-owned storage. */
  readonly ram: readonly StorageRange[];
  /** Raw hardware-stack capacity, when this phase is asked to prove it. */
  readonly hardwareStackCapacity?: number;
  /** Stack bytes reserved by the selected platform contract. */
  readonly hardwareStackReserve?: number;
  /** Legacy explicit interrupt stack demand for direct storage probes. */
  readonly interruptStackBytes?: number;
  /** Always-installed default IRQ frame when no source IRQ route replaces it. */
  readonly defaultIrqStackBytes?: number;
  /** Always-installed default NMI frame included in the finite system peak. */
  readonly defaultNmiStackBytes?: number;
  /** Bytes retained on the hardware stack while startup-owned code executes. */
  readonly startupStackBytes?: number;
}

/** Actual platform-only stack demand produced by the selected startup constructor. */
export interface StartupStackDemand {
  /** Bytes held once beneath module initializers and main, not beneath independent callable roots. */
  readonly heldBytes: number;
  /** Absolute startup-only peak, already including any held bytes present at that boundary. */
  readonly transientPeakBytes: number;
}

/** Context-bound helper use before its live request set is constructed. */
export interface SelectedHelperUse {
  /** Stable selected helper-call identity. */
  readonly id: string;
  /** Original function or executable initializer invoking the helper. */
  readonly caller: BindingId;
  /** Actual execution domain, never inferred from the generated ID. */
  readonly domain: ExecutionDomain;
  /** Actual activation root when the existing specialization requires one. */
  readonly activationRoot?: string;
  /** Exact selected scratch identities owned by this helper invocation. */
  readonly requestIds: readonly string[];
  /** Original semantic operation which selected the helper. */
  readonly source: SourceSpan;
}

/** One selected direct helper call and its complete storage/stack overlap facts. */
export interface HelperCallDemand {
  /** Stable helper-call identity from machine binding. */
  readonly id: string;
  /** Source execution context which invokes the helper. */
  readonly caller: BindingId;
  /** Source operation that selected this call; absent for synthetic storage probes. */
  readonly source?: SourceSpan;
  /** Requests live across the helper call. */
  readonly liveRequestIds: readonly string[];
  /** Scratch requests owned by the helper invocation. */
  readonly helperRequestIds: readonly string[];
  /** Complete additional hardware-stack peak while the helper executes. */
  readonly stackBytes: number;
}

/** Exact IRQ conflicts discovered from simultaneously live roots and links. */
export interface IrqOverlapFacts {
  /** Unordered pairs of handler roots whose private values may overlap. */
  readonly rootPairs: readonly (readonly [string, string])[];
  /** Unordered pairs of saved predecessor slots live at the same time. */
  readonly linkPairs: readonly (readonly [string, string])[];
  /** Saved slot and handler root whose private values may overlap. */
  readonly linkRootPairs: readonly (readonly [string, string])[];
}

/** No-addition discovery callback used for direct stable checks. */
export type StorageDiscovery = (
  placement: StoragePlacement,
  round: number,
) => readonly StorageRequest[];

/** Actual selected NMI entry facts supplied before function storage is closed. */
export interface NmiEntryStackDemand {
  /** Stable published machine entry identity. */
  readonly id: string;
  /** Source handler whose executed body is represented by this entry. */
  readonly handler: BindingId;
  /** Only actual reached contexts sharing this selected body, never raw retention. */
  readonly contexts: readonly InterruptExecutionContext[];
  /** CPU frame plus the selected wrapper's register/status saves. */
  readonly entryStackBytes: number;
}

/** One generated NMI entry's finite use, not unrestricted external aggregate use. */
export interface NmiEntryStackPeak {
  /** Published entry identity for debug and existing evidence correlation. */
  readonly id: string;
  /** CPU-inclusive selected entry/body/helper peak. */
  readonly bytes: number;
  /** Actual body/call/helper path determining this scoped peak. */
  readonly route: readonly string[];
  /** Entry CPU/register/status saves, for canonical warning decomposition. */
  readonly entryStackBytes: number;
}

/** Finite machine-binding seam used when closure may discover new storage. */
export interface StorageBinder {
  /** Surviving caller-owned aggregate result relations, separate from allocation demand. */
  readonly resultBackings?: readonly CallResultBacking[];
  /**
   * Fixed bytes still to be sampled when each private request is written.
   * Omit for an unconstrained program. A null proof contradicts the selected
   * instructions and must prevent certification, even for an optional recipe.
   */
  readonly pendingReads?:
    | readonly {
        /** Surviving argument stage or incoming parameter. */
        readonly requestId: string;
        /** Distinct bus addresses in ascending order, sealed before placement. */
        readonly addresses: readonly number[];
      }[]
    | null;
  /** Actual constructor facts; absent legacy binders retain profile-only startup accounting. */
  readonly startupStack?: StartupStackDemand;
  /** Complete finite set of request identities which binding may introduce. */
  readonly candidateRequestIds: readonly string[];
  /** Selected direct helper calls with explicit storage and stack effects. */
  readonly helperCalls: readonly HelperCallDemand[];
  /** Selected NMI entry demands known before closure, with real execution contexts. */
  readonly nmiEntries?: readonly NmiEntryStackDemand[];
  /**
   * Source operations which actually emit instructions. A terminator is included
   * only when its value setup emits work before the final jump, branch or return.
   * Stack proof uses this to distinguish an IRQ-mask delay from erased expressions.
   */
  readonly instructionSites?: ReadonlySet<SemanticOperation | SemanticTerminator>;
  /** Discover the selected requests for one provisional placement. */
  readonly discover: StorageDiscovery;
}

/** One undirected storage-conflict edge. */
export interface InterferenceEdge {
  /** Lexically smaller request identity. */
  readonly left: string;
  /** Lexically larger request identity. */
  readonly right: string;
  /** Durable explanation of the overlap proof. */
  readonly reason: "lifetime" | "call-overlap" | "exposure";
}

/** One concrete static memory home. */
export interface StorageHome {
  /** Request assigned to this home. */
  readonly requestId: string;
  /** Inclusive first byte address. */
  readonly address: number;
  /** Number of contiguous bytes. */
  readonly bytes: number;
  /** Selected address region. */
  readonly region: "zero-page" | "ram";
}

/** Complete provisional placement for one inventory. */
export interface StoragePlacement {
  /** One home for every inventory request. */
  readonly homes: readonly StorageHome[];
}

/** Deterministic placement or a resource failure without partial homes. */
export type StorageAllocationResult =
  | { readonly kind: "complete"; readonly placement: StoragePlacement }
  | { readonly kind: "error"; readonly reason: "resource"; readonly requestId: string };

/** RAM and zero-page byte totals. */
export interface ResourceTotals {
  /** Distinct ordinary RAM bytes. */
  readonly ram: number;
  /** Distinct zero-page bytes. */
  readonly zeroPage: number;
}

/** Provisional proof that all currently known storage has a home. */
export interface StorageClosureCertificate {
  /** Symbolic call destinations validated against this inventory and its existing lifetimes. */
  readonly resultBackings?: readonly CallResultBacking[];
  /** Deterministic identity of the separate result-backing table; never an inventory/graph change. */
  readonly resultBackingHash?: string;
  /** Hash of the final ordered storage inventory. */
  readonly inventoryHash: string;
  /** Hash of the final ordered interference graph. */
  readonly graphHash: string;
  /** Selected profile identity, or a stable unspecified marker. */
  readonly profileId: string;
  /** Final provisional homes. */
  readonly homes: readonly StorageHome[];
  /** Final provisional interference graph. */
  readonly interference: readonly InterferenceEdge[];
  /** Selected helper calls included in interference and stack proof. */
  readonly helperCalls: readonly HelperCallDemand[];
  /** Distinct physical bytes occupied by the selected homes. */
  readonly staticBytes: ResourceTotals;
  /** Maximum simultaneous logical demand proved by the interference graph. */
  readonly peakBytes: ResourceTotals;
  /** Proved call/interrupt hardware-stack peak. */
  readonly hardwareStackPeak: number;
  /** Program-owned bytes live on the route which determines the total peak. */
  readonly hardwareStackProgramPeak: number;
  /** Interrupt-owned bytes simultaneously live on that same peak route. */
  readonly hardwareStackSystemPeak: number;
  /** Program and interrupt route which determines the simultaneous total peak. */
  readonly hardwareStackRoute: readonly string[];
  /** Independently scoped generated NMI entry peaks; never summed over external arrivals. */
  readonly nmiEntryPeaks?: readonly NmiEntryStackPeak[];
  /** Marker preventing a partial record from masquerading as a certificate. */
  readonly closed: true;
}

/** Stable storage closure or a terminal failure with no certificate. */
export type StorageClosureResult =
  | {
      readonly kind: "complete";
      readonly inventory: StorageInventory;
      readonly placement: StoragePlacement;
      readonly certificate: StorageClosureCertificate;
      /** Selected IRQ overlap facts used before allocation, when available. */
      readonly irqOverlap?: IrqOverlapFacts;
      /** Instruction boundaries of this selected representation, used by final source proofs. */
      readonly instructionSites?: readonly (SemanticOperation | SemanticTerminator)[];
    }
  | {
      readonly kind: "error";
      readonly reason: "resource" | "nonconvergent" | "stack";
      readonly requestId?: string;
      /** Measured path depth for an overflowing hardware stack. */
      readonly measured?: number;
      /** Capacity after the platform reserve is removed. */
      readonly available?: number;
      /** Exact overflowing program and interrupt route. */
      readonly route?: readonly string[];
    };

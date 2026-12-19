import type { BindingId, SemanticType } from "../frontend/semantic-types.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { InterruptExecutionContext } from "../semantic/interrupt-contexts.js";
import type {
  CallOperation,
  IndirectCallOperation,
  SemanticPlace,
} from "../semantic/operations.js";
import type { SemanticPosition } from "../semantic/whole-program.js";
import type { MachineInstruction } from "../machine/machine-types.js";

/** Source identity of a call before finite indirect dispatch creates synthetic direct arms. */
export interface ResultBackingCall {
  /** Source owner of the actual call occurrence. */
  readonly owner: BindingId;
  /** Original operation object, never a span-based reconstruction or a synthetic arm. */
  readonly operation: CallOperation | IndirectCallOperation;
  /** Original control-flow position which owns the call's lifetime boundary. */
  readonly position: SemanticPosition;
}

/** Selected code and invocation context at one end of a hidden-result call. */
export interface ResultCallEndpoint {
  /** Exact source function or executable initializer. */
  readonly function: BindingId;
  /** Selected symbolic body, before any physically equivalent bodies are shared. */
  readonly bodyId: string;
  /** Invocation context owning the corresponding private storage. */
  readonly context: InterruptExecutionContext;
}

/** Actual caller-owned destination chosen by aggregate result lowering. */
export type ResultBackingDestination =
  | {
      readonly kind: "place";
      /** Evaluated source selection, with no later reload of its index expressions. */
      readonly place: SemanticPlace;
      /** Complete declared root extent, not the width of a borrowed address slot. */
      readonly rootBytes: number;
      /** Existing per-use bounds of the captured starting offset; null means unproved. */
      readonly offsets: {
        readonly minimum: number;
        readonly maximum: number;
        readonly premises: readonly FixedLoopFacts[];
      } | null;
    }
  | {
      readonly kind: "temporary";
      /** Actual request returned by the existing result temporary allocation. */
      readonly requestId: string;
    }
  | {
      readonly kind: "caller";
      /** Actual incoming destination forwarded by the caller. */
      readonly callerPointerRequestId: string;
    };

/** One surviving hidden-result call arm and its symbolic caller-owned backing. */
export interface CallResultBacking {
  /** Original direct or indirect source operation and its exact position. */
  readonly call: ResultBackingCall;
  /** Distinct emitted expansion inside the caller body. */
  readonly occurrence: string;
  /** Caller context owning the selected destination. */
  readonly caller: ResultCallEndpoint;
  /** Callee context owning the hidden result pointer. */
  readonly callee: ResultCallEndpoint;
  /** Existing callee-owned two-byte pointer request. */
  readonly pointerRequestId: string;
  /** Complete packed result type retained independently of its pointer representation. */
  readonly type: Extract<SemanticType, { readonly kind: "array" | "struct" }>;
  /** Complete packed result width. */
  readonly bytes: number;
  /** Actual destination selected by lowering, including generic-ABI bridges. */
  readonly destination: ResultBackingDestination;
}

/** Instruction-local transport whose setup is rebound from the original symbolic instructions. */
export interface MachineResultCall {
  /** Symbolic row certified without changing storage requests or interference. */
  readonly relation: CallResultBacking;
  /** Exact pointer setup; binding changes operands, never the symbolic relation. */
  readonly setup: readonly MachineInstruction[];
}

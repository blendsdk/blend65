import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import type { BindingId, SemanticType } from "../frontend/semantic-types.js";
import type {
  CallOperation,
  IndirectCallOperation,
  SemanticPlace,
} from "../semantic/operations.js";
import { retainResultBacking } from "../storage/result-backings.js";
import type {
  CallResultBacking,
  MachineResultCall,
  ResultBackingDestination,
} from "../storage/result-backing-types.js";
import type { StorageHome } from "../storage/storage-types.js";
import { bindingLabel } from "./lower-control.js";
import type { MachineInstruction } from "./machine-types.js";
import type { FunctionLoweringState } from "./lower-state.js";
import { aggregateResultPointer, isReturnedLocalPlace } from "./lower-state.js";
import { typedStoreRange } from "./typed-store-range.js";

/** Only original lowering transports and their genuine remaps can authorize a call setup. */
const calls = new WeakMap<MachineResultCall, readonly StorageHome[] | null>();

/**
 * Transport an existing producer's actual setup through specialization or final binding.
 * A copied public packet is not an earlier producer and cannot mint a replacement recipe.
 */
export function remapResultCall(
  original: MachineResultCall,
  relation: CallResultBacking,
  setup: readonly MachineInstruction[],
  homes?: ReadonlyMap<string, StorageHome>,
): MachineResultCall | undefined {
  if (!calls.has(original)) return undefined;
  const selected = Object.freeze({ relation, setup });
  calls.set(selected, homes === undefined ? null : Object.freeze([...homes.values()]));
  return selected;
}

/** Authenticate the final call packet and its exact allocation before consuming its source relation. */
export function validResultCall(call: MachineResultCall, homes: readonly StorageHome[]): boolean {
  const original = calls.get(call);
  return (
    original !== undefined &&
    original !== null &&
    original.length === homes.length &&
    original.every((home, index) => home === homes[index])
  );
}

/** Reuse the metadata-only per-use query for the destination captured at this call. */
export function resultPlaceBacking(
  place: SemanticPlace,
  state: FunctionLoweringState,
): ResultBackingDestination {
  if (isReturnedLocalPlace(place, state))
    return Object.freeze({
      kind: "caller",
      callerPointerRequestId: aggregateResultPointer(state.owner, state, place.root.span).requestId,
    });
  const range = typedStoreRange(place, 0, state);
  return Object.freeze({
    kind: "place",
    place,
    rootBytes: place.rootType === undefined ? 0 : semanticTypeSize(place.rootType),
    offsets:
      range === undefined
        ? null
        : Object.freeze({
            minimum: range.start,
            maximum: range.end,
            premises: range.premises,
          }),
  });
}

/**
 * Associate the actual result setup with the original call before an indirect arm is synthesized.
 * Missing optional source association supplies no proof, without changing valid executable code.
 */
export function resultCallBacking(
  original: CallOperation | IndirectCallOperation,
  callee: BindingId,
  type: Extract<SemanticType, { readonly kind: "array" | "struct" }>,
  prepared: {
    readonly pointerRequestId: string;
    readonly backing: ResultBackingDestination;
    readonly instructions: readonly MachineInstruction[];
  },
  state: FunctionLoweringState,
  selectedOccurrence?: string,
): MachineResultCall | undefined {
  const owner = [
    ...state.input.program.semantic.functions,
    ...state.input.program.semantic.globals,
  ].find((fn) => fn.id === state.owner);
  const block = owner?.blocks.find((block) => block.operations.includes(original));
  if (!owner || !block) return undefined;
  if (
    original.kind === "indirect-call" &&
    !state.input.program.indirectTargets?.get(original)?.includes(callee)
  )
    return undefined;
  if (original.kind === "call" && original.callee !== callee) return undefined;
  const position = Object.freeze({
    block: block.id,
    operation: block.operations.indexOf(original),
  });
  const occurrence =
    selectedOccurrence ??
    `${state.currentSemanticBlockId}:${position.operation}:${state.resultCallOrdinal ?? 0}`;
  state.resultCallOrdinal = (state.resultCallOrdinal ?? 0) + 1;
  const relation = retainResultBacking(
    Object.freeze({
      call: Object.freeze({ owner: state.owner, operation: original, position }),
      occurrence,
      caller: Object.freeze({
        function: state.owner,
        bodyId: state.machineBodyId ?? bindingLabel("fn", state.owner),
        context: state.interruptDepth,
      }),
      callee: Object.freeze({
        function: callee,
        bodyId: bindingLabel("fn", callee),
        context: state.interruptDepth,
      }),
      pointerRequestId: prepared.pointerRequestId,
      type,
      bytes: type.size,
      destination: prepared.backing,
    }),
    state.input.program,
  );
  const call = Object.freeze({ relation, setup: prepared.instructions });
  calls.set(call, null);
  return call;
}

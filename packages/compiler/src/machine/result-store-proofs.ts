import type { BindingId } from "../frontend/semantic-types.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { ReturnTerminator, SemanticOperation, SemanticPlace } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineStoreLabel,
} from "./machine-types.js";
import type { FunctionLoweringState } from "./lower-state.js";
import { aggregateResultPointer } from "./lower-state.js";
import { typedStoreRange } from "./typed-store-range.js";
import type { StorageHome } from "../storage/storage-types.js";

/** Lowering's logical result interval, independent of the hidden pointer slot's two-byte extent. */
export interface ResultStoreProof {
  /** Exact original source used to select the result's physical writer. */
  readonly program: WholeProgram;
  /** Source function whose caller supplied the result object. */
  readonly owner: BindingId;
  /** Original construction, returned-local store or explicit return. */
  readonly operation: SemanticOperation | ReturnTerminator;
  /** Existing incoming hidden result request, not the scratch pointer used by an individual store. */
  readonly pointerRequestId: string;
  /** Exact logical byte identity inside the source write. */
  readonly byte: number;
  /** Inclusive possible first byte in the complete returned object. */
  readonly start: number;
  /** Inclusive possible last byte in the complete returned object. */
  readonly end: number;
  /** Existing source guard premises which still need placed-code closure. */
  readonly premises: readonly FixedLoopFacts[];
}

/** Only original producer packets can authorize result bytes; copied labels remain unproved. */
const proofs = new WeakMap<ResultStoreProof, WeakSet<readonly MachineInstruction[]>>();
/** A counted recipe includes its entry, every page edge, and any restoration prefix. */
export interface ResultStoreRegion {
  /** Exact generated blocks, without recursively embedded proof labels. */
  readonly blocks: readonly MachineBlock[];
  /** First block after the generated region. */
  readonly continuation: string;
  /** Generated pointer restoration before ordinary continuation instructions. */
  readonly restoration: readonly MachineInstruction[];
  /** Generated writes to the incoming result pointer, never preceding caller code. */
  readonly updates: readonly MachineInstruction[];
}

/** A public replacement formation cannot select or rewrite its privately captured region. */
const regions = new WeakMap<readonly MachineInstruction[], ResultStoreRegion>();
/** Removing or replacing a region must not downgrade its stores to a one-instruction recipe. */
const regionRanges = new WeakSet<NonNullable<MachineStoreLabel["range"]>>();

/** Whether this actual range was emitted under a complete region recipe. */
export function requiresStoreRegion(range: NonNullable<MachineStoreLabel["range"]>): boolean {
  return regionRanges.has(range);
}
/** Recipes rebound for one allocation cannot attest instructions using another allocation. */
const boundHomes = new WeakMap<readonly MachineInstruction[], readonly StorageHome[]>();

/** Require the actual final allocation members, not merely an unchanged inventory marker. */
function sameHomes(
  formation: readonly MachineInstruction[],
  homes: readonly StorageHome[],
): boolean {
  const original = boundHomes.get(formation);
  return (
    original !== undefined &&
    original.length === homes.length &&
    original.every((home, index) => home === homes[index])
  );
}

/** Remove evidence edges while preserving the original instruction, operand and source facts. */
function plainInstruction(step: MachineInstruction): MachineInstruction {
  const { storeLabel: _label, observerOrigins: _origins, resultCalls: _calls, ...plain } = step;
  return Object.freeze(plain);
}

/**
 * Retain a caller-result store without changing its instruction or creating function storage.
 * The supplied prefix is the actual emission prefix; final consumers authenticate that recipe.
 */
export function labelResultStore(
  instruction: MachineInstruction,
  operation: SemanticOperation | ReturnTerminator,
  state: FunctionLoweringState,
  byte: number,
  start: number,
  end: number,
  prefix: readonly MachineInstruction[],
  premises: readonly FixedLoopFacts[] = [],
): MachineInstruction {
  const result = aggregateResultPointer(state.owner, state, instruction.source ?? state.owner.span);
  const proof: ResultStoreProof = Object.freeze({
    program: state.input.program,
    owner: state.owner,
    operation,
    pointerRequestId: result.requestId,
    byte,
    start,
    end,
    premises: Object.freeze([...premises]),
  });
  const formation = Object.freeze([...prefix, instruction].map(plainInstruction));
  proofs.set(proof, new WeakSet([formation]));
  return Object.freeze({
    ...instruction,
    storeLabel: Object.freeze({
      ...(instruction.storeLabel ?? {
        kind: operation.kind === "aggregate" ? ("aggregate" as const) : ("store" as const),
        span: instruction.source ?? state.owner.span,
        place: null,
        byte,
      }),
      result: proof,
      formation,
    }),
  });
}

/** Reject missing, copied or reassigned logical-result proof packets. */
export function validResultStoreProof(
  proof: ResultStoreProof,
  byte: number,
  formation: readonly MachineInstruction[] | undefined,
  homes: readonly StorageHome[],
): boolean {
  return (
    formation !== undefined &&
    proofs.get(proof)?.has(formation) === true &&
    sameHomes(formation, homes) &&
    proof.byte === byte
  );
}

/**
 * Retain recipe authority only when the binder starts from a genuine earlier recipe.
 * Registering a new physical recipe cannot turn a replaced public label into producer evidence.
 */
export function bindResultStoreFormation(
  proof: ResultStoreProof,
  original: readonly MachineInstruction[],
  bound: readonly MachineInstruction[],
  bind: (instruction: MachineInstruction) => MachineInstruction | null,
  homes: ReadonlyMap<string, StorageHome>,
): void {
  const formations = proofs.get(proof);
  if (!formations?.has(original)) return;
  if (!bindStoreRegion(original, bound, bind, homes)) return;
  boundHomes.set(bound, Object.freeze([...homes.values()]));
  formations.add(bound);
}

/** Rebind only a region already captured by the real counted-store producer. */
export function bindStoreRegion(
  original: readonly MachineInstruction[],
  bound: readonly MachineInstruction[],
  bind: (instruction: MachineInstruction) => MachineInstruction | null,
  homes: ReadonlyMap<string, StorageHome>,
): boolean {
  const region = regions.get(original);
  if (region) {
    const mapped = new Map<MachineInstruction, MachineInstruction>();
    for (const step of [
      ...region.blocks.flatMap((block) => block.instructions),
      ...region.restoration,
    ]) {
      const selected = bind(step);
      if (!selected) return false;
      mapped.set(step, selected);
    }
    regions.set(
      bound,
      Object.freeze({
        blocks: Object.freeze(
          region.blocks.map((block) =>
            Object.freeze({
              ...block,
              instructions: Object.freeze(block.instructions.map((step) => mapped.get(step)!)),
            }),
          ),
        ),
        continuation: region.continuation,
        restoration: Object.freeze(region.restoration.map((step) => mapped.get(step)!)),
        updates: Object.freeze(region.updates.map((step) => mapped.get(step)!)),
      }),
    );
    boundHomes.set(bound, Object.freeze([...homes.values()]));
  }
  return true;
}

/** Return the private counted recipe associated with an original or genuinely bound formation. */
export function storeRegion(
  formation: readonly MachineInstruction[] | undefined,
  homes: readonly StorageHome[],
): ResultStoreRegion | undefined {
  return formation === undefined || !sameHomes(formation, homes)
    ? undefined
    : regions.get(formation);
}

/** Retrieve only the original or genuinely rebound counted recipe for this exact proof. */
export function resultStoreRegion(
  proof: ResultStoreProof,
  formation: readonly MachineInstruction[] | undefined,
  homes: readonly StorageHome[],
): ResultStoreRegion | undefined {
  return validResultStoreProof(proof, proof.byte, formation, homes)
    ? regions.get(formation!)
    : undefined;
}

/**
 * Capture a complete generated fill/copy, including its page controls and pointer restoration.
 * The lowering caller supplies its known logical interval and actual destination pointer;
 * no instruction interpretation discovers storage, ownership, or index bounds.
 * An ordinary typed place is kept distinct from the caller's incoming result.
 */
export function labelResultRegion(
  blocks: readonly MachineBlock[],
  continuation: string,
  restoration: readonly MachineInstruction[],
  prefixLength: number,
  operation: SemanticOperation | ReturnTerminator,
  state: FunctionLoweringState,
  destination: string,
  start: number,
  bytes: number,
  place?: SemanticPlace,
): readonly MachineBlock[] {
  const incoming =
    place === undefined
      ? aggregateResultPointer(state.owner, state, state.owner.span).requestId
      : undefined;
  const plainBlocks = blocks.map((block) =>
    Object.freeze({
      ...block,
      instructions: Object.freeze(block.instructions.map(plainInstruction)),
    }),
  );
  const reset = Object.freeze(restoration.map(plainInstruction));
  const updates = [
    ...plainBlocks.flatMap((block, index) =>
      block.instructions.slice(index === 0 ? prefixLength : 0),
    ),
    ...reset,
  ].filter(
    (step) =>
      step.operand?.kind === "storage" &&
      step.operand.requestId === incoming &&
      ["inc", "dec", "sta"].includes(step.opcode),
  );
  const region: ResultStoreRegion = Object.freeze({
    blocks: Object.freeze(plainBlocks),
    continuation,
    restoration: reset,
    updates: Object.freeze(updates),
  });
  return Object.freeze(
    blocks.map((block) =>
      Object.freeze({
        ...block,
        instructions: Object.freeze(
          block.instructions.map((instruction) => {
            if (
              instruction.opcode !== "sta" ||
              instruction.operand?.kind !== "indirect-y" ||
              instruction.operand.requestId !== destination
            )
              return instruction;
            let selected: MachineInstruction;
            if (place !== undefined) {
              if (operation.kind !== "aggregate") return instruction;
              const range = typedStoreRange(place, start, state, bytes);
              if (range === undefined) return instruction;
              regionRanges.add(range);
              selected = Object.freeze({
                ...instruction,
                storeLabel: Object.freeze({
                  kind: "aggregate",
                  construction: operation,
                  span: operation.span,
                  byte: start,
                  place,
                  range,
                  formation: Object.freeze([plainInstruction(instruction)]),
                }),
              });
            } else {
              const range =
                operation.kind === "aggregate" && operation.destination?.kind === "place"
                  ? typedStoreRange(operation.destination.place, start, state, bytes)
                  : undefined;
              if (
                operation.kind === "aggregate" &&
                operation.destination?.kind === "place" &&
                range === undefined
              )
                return instruction;
              selected = labelResultStore(
                instruction,
                operation,
                state,
                start,
                range?.start ?? start,
                range?.end ?? start + bytes - 1,
                [],
                range?.premises,
              );
            }
            regions.set(selected.storeLabel!.formation!, region);
            return selected;
          }),
        ),
      }),
    ),
  );
}

/**
 * Retain existing cached-address decisions whose initializer may be in an earlier block.
 * The lowering already proved its cache entries and joins. Capture that complete
 * emitted body rather than inventing another pointer or reaching-definition analysis.
 */
export function labelCachedStoreRegions(fn: MachineFunction): MachineFunction {
  const cached = (instruction: MachineInstruction) => {
    const label = instruction.storeLabel;
    return (
      instruction.opcode === "sta" &&
      instruction.mode === "indirect-indexed-y" &&
      label?.access?.operation.kind === "store" &&
      label.range !== undefined &&
      label.formation === undefined &&
      label.result === undefined
    );
  };
  if (!fn.blocks.some((block) => block.instructions.some(cached))) return fn;
  const region: ResultStoreRegion = Object.freeze({
    blocks: Object.freeze(
      fn.blocks.map((block) =>
        Object.freeze({
          ...block,
          instructions: Object.freeze(block.instructions.map(plainInstruction)),
        }),
      ),
    ),
    continuation: fn.id,
    restoration: Object.freeze([]),
    updates: Object.freeze([]),
  });
  return Object.freeze({
    ...fn,
    blocks: Object.freeze(
      fn.blocks.map((block) =>
        Object.freeze({
          ...block,
          instructions: Object.freeze(
            block.instructions.map((instruction) => {
              if (!cached(instruction)) return instruction;
              regionRanges.add(instruction.storeLabel!.range!);
              const formation = Object.freeze([plainInstruction(instruction)]);
              regions.set(formation, region);
              return Object.freeze({
                ...instruction,
                storeLabel: Object.freeze({ ...instruction.storeLabel!, formation }),
              });
            }),
          ),
        }),
      ),
    ),
  });
}

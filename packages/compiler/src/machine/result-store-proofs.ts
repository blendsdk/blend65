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
/** Whole-body regions behind cached-address stores, the only kind cleanup may re-capture. */
const cachedRegions = new WeakSet<ResultStoreRegion>();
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
    const selected = Object.freeze({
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
    });
    regions.set(bound, selected);
    if (cachedRegions.has(region)) cachedRegions.add(selected);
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
 * Retain cached typed addresses and source-bounded raw stores. Their initializer or
 * guard may be in an earlier block. Capture the complete emitted body rather than
 * inventing another pointer or reaching-definition analysis.
 */
export function labelCachedStoreRegions(fn: MachineFunction): MachineFunction {
  const cached = (instruction: MachineInstruction) => {
    const label = instruction.storeLabel;
    return (
      instruction.opcode === "sta" &&
      ((instruction.mode === "indirect-indexed-y" && label?.access?.operation.kind === "store") ||
        label?.access?.operation.kind === "memory-write") &&
      label.range !== undefined &&
      label.formation === undefined &&
      label.result === undefined
    );
  };
  if (!fn.blocks.some((block) => block.instructions.some(cached))) return fn;
  for (const block of fn.blocks)
    for (const instruction of block.instructions)
      if (cached(instruction)) regionRanges.add(instruction.storeLabel!.range!);
  return withCachedRegion(fn, cached);
}

/**
 * Capture one function body as the region of its selected cached-address stores.
 * Each selected store receives a fresh one-step formation bound to that region,
 * so a consumer can only use the region together with this exact body.
 * @param selected Chooses a store by the instruction and the label of its block.
 */
function withCachedRegion(
  fn: MachineFunction,
  selected: (instruction: MachineInstruction, block: string) => boolean,
): MachineFunction {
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
  cachedRegions.add(region);
  return Object.freeze({
    ...fn,
    blocks: Object.freeze(
      fn.blocks.map((block) =>
        Object.freeze({
          ...block,
          instructions: Object.freeze(
            block.instructions.map((instruction) => {
              if (!selected(instruction, block.label)) return instruction;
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

/** Compare the encoded step and its source, ignoring evidence metadata such as labels. */
function sameEncodedStep(left: MachineInstruction, right: MachineInstruction): boolean {
  return (
    left.opcode === right.opcode &&
    left.mode === right.mode &&
    left.source === right.source &&
    JSON.stringify(left.operand) === JSON.stringify(right.operand)
  );
}

/** Whether a captured region is exactly this function body, block for block. */
function regionIsBody(region: ResultStoreRegion, fn: MachineFunction): boolean {
  return (
    region.continuation === fn.id &&
    region.blocks.length === fn.blocks.length &&
    region.blocks.every((captured, index) => {
      const block = fn.blocks[index]!;
      return (
        captured.label === block.label &&
        JSON.stringify(captured.terminator) === JSON.stringify(block.terminator) &&
        captured.instructions.length === block.instructions.length &&
        captured.instructions.every((step, at) => sameEncodedStep(step, block.instructions[at]!))
      );
    })
  );
}

/**
 * Keep cached-address store regions current across proved cleanup of their body.
 *
 * A cached-address store reuses a pointer formed earlier in its function, so its
 * region is the complete function body it was lowered in. Cleanup rules such as
 * register forwarding and dead private-store removal change that body.
 * Left alone, the stale capture names removed instructions and homes, so binding
 * withdraws the store's object envelope and every cost that depends on it.
 *
 * This moves trust. The refresh runs once, after the whole cleanup chain, and
 * compares nothing rule by rule: it trusts every rule in that chain, whichever
 * ones actually changed the body, to keep the source store, the address it
 * writes and every other observable write. The final check then compares placed
 * code with the cleaned body rather than the lowered one. A cleanup rule that
 * moved or retargeted a kept store would therefore be trusted here; the refresh
 * of composed store recipes already relies on the same soundness.
 *
 * Only an authentic capture qualifies: the store keeps the same label identity
 * in a block with the same label, its region was captured by the cached-store
 * producer, and that region is exactly the body supplied to cleanup. Only that
 * exact label and block pair is re-captured; another occurrence of the same label
 * object elsewhere keeps its stale capture. The new region is the cleaned body.
 * Final consumers still compare it with the placed instructions, so any later
 * unproved change continues to withdraw the envelope.
 * @param before The function supplied to the cleanup rules.
 * @param after Those rules' proved output for the same function, before binding.
 * @returns The cleaned function, re-captured where an authentic region qualified.
 * @example const current = refreshCachedStoreRegions(lowered, cleaned);
 */
export function refreshCachedStoreRegions(
  before: MachineFunction,
  after: MachineFunction,
): MachineFunction {
  if (before.id !== after.id) return after;
  const placements = labelPlacements(before);
  const authentic = new Map<MachineStoreLabel, Set<string>>();
  for (const block of after.blocks)
    for (const instruction of block.instructions) {
      const label = instruction.storeLabel;
      const region = label?.formation === undefined ? undefined : regions.get(label.formation);
      if (
        label === undefined ||
        region === undefined ||
        !cachedRegions.has(region) ||
        label.range === undefined ||
        !regionRanges.has(label.range) ||
        label.result !== undefined ||
        instruction.opcode !== "sta" ||
        (instruction.mode !== "indirect-indexed-y" &&
          label.access?.operation.kind !== "memory-write") ||
        placements.get(label)?.has(block.label) !== true ||
        !regionIsBody(region, before) ||
        regionIsBody(region, after)
      )
        continue;
      const blocks = authentic.get(label) ?? new Set<string>();
      blocks.add(block.label);
      authentic.set(label, blocks);
    }
  if (authentic.size === 0) return after;
  return withCachedRegion(
    after,
    (instruction, block) =>
      instruction.storeLabel !== undefined &&
      authentic.get(instruction.storeLabel)?.has(block) === true,
  );
}

/**
 * Replay a placement-owned transformation on authentic whole-body store regions.
 * The expected body is transformed independently, never replaced with the actual
 * output being checked. Copied labels or formations cannot acquire authority.
 * Each output receives its own recipe, so earlier candidates keep their captures.
 *
 * This is for the same existing placement/folding operation that produced `after`.
 * Final consumers still compare all instructions and control edges with that
 * independently transformed expectation.
 *
 * This moves trust: the replay trusts the placement and folding operations to
 * keep the source store, the address it writes and every other observable write.
 * Applying the same operation to the private capture is not an independent
 * proof of that operation's soundness, just as a cleanup refresh trusts the
 * cleanup chain before comparing final code with its refreshed capture.
 * @param before Input body whose original label occurrences may retain authority.
 * @param after Actual output of the placement transformation.
 * @param transform The producer's same operation, applied to each private capture.
 * @returns Output body with authenticated regions carried through that operation.
 * @example transformCachedStoreRegions(input, placed, placeFunction)
 */
export function transformCachedStoreRegions(
  before: MachineFunction,
  after: MachineFunction,
  transform: (fn: MachineFunction) => MachineFunction | null,
): MachineFunction {
  if (before.id !== after.id) return after;
  const placements = labelPlacements(before);
  const transformed = new Map<ResultStoreRegion, ResultStoreRegion | null>();
  return Object.freeze({
    ...after,
    blocks: Object.freeze(
      after.blocks.map((block) =>
        Object.freeze({
          ...block,
          instructions: Object.freeze(
            block.instructions.map((instruction) => {
              const label = instruction.storeLabel;
              const formation = label?.formation;
              const region = formation === undefined ? undefined : regions.get(formation);
              const homes = formation === undefined ? undefined : boundHomes.get(formation);
              if (
                !label ||
                !formation ||
                !region ||
                !homes ||
                !cachedRegions.has(region) ||
                region.continuation !== before.id ||
                placements.get(label)?.has(block.label) !== true
              )
                return instruction;
              let selected = transformed.get(region);
              if (selected === undefined) {
                const output = transform(Object.freeze({ ...before, blocks: region.blocks }));
                selected =
                  output === null ? null : Object.freeze({ ...region, blocks: output.blocks });
                transformed.set(region, selected);
                if (selected !== null) cachedRegions.add(selected);
              }
              if (selected === null) return instruction;
              const recipe = Object.freeze([plainInstruction(instruction)]);
              regions.set(recipe, selected);
              boundHomes.set(recipe, homes);
              return Object.freeze({
                ...instruction,
                storeLabel: Object.freeze({ ...label, formation: recipe }),
              });
            }),
          ),
        }),
      ),
    ),
  });
}

/** Every block label holding each store label object, keyed by label identity. */
function labelPlacements(fn: MachineFunction): ReadonlyMap<MachineStoreLabel, ReadonlySet<string>> {
  const placements = new Map<MachineStoreLabel, Set<string>>();
  for (const block of fn.blocks)
    for (const instruction of block.instructions) {
      const label = instruction.storeLabel;
      if (label === undefined) continue;
      const blocks = placements.get(label) ?? new Set<string>();
      blocks.add(block.label);
      placements.set(label, blocks);
    }
  return placements;
}

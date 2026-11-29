import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { placeUses } from "../semantic/aggregate-place-proof.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { StorageRequest } from "../storage/storage-types.js";
import type { MachineInstruction } from "./machine-types.js";

/** One local whose selected value is held across the exact call and indexed store. */
export interface RetainedIndexLocal {
  /** Original declared request, before selected storage projection. */
  readonly requestId: string;
  /** Symbolic block whose only entry is the start of the instruction sequence. */
  readonly block: string;
  /** Actual selected transfer which replaces the reference memory delivery. */
  readonly transfer: MachineInstruction;
}

/**
 * Identify a single definition and use of a private byte local in its original source block.
 * This recipe admits a constant logical shift followed by a direct void call and one typed
 * indexed byte store. It is deliberately narrower than ordinary retained-store forwarding.
 * @param source Original checked function, before machine or semantic recipe replacement.
 * @param request Complete declared local from the original storage inventory.
 * @returns Source identities and constants needed by both the producer and final verifier.
 * @example const window = retainedIndexSource(main, declaredColumn);
 */
export function retainedIndexSource(source: SemanticFunction, request: StorageRequest) {
  if (
    request.storageClass !== "local" ||
    request.binding === null ||
    request.bytes !== 1 ||
    request.type?.kind !== "scalar" ||
    request.type.name !== "byte" ||
    request.persistent === true ||
    request.activationRoot !== undefined ||
    (request.domain !== undefined && request.domain !== "main") ||
    request.owner !== source.id
  )
    return null;
  const key = bindingIdentityKey(request.binding);
  const references = source.blocks.flatMap((block) =>
    block.operations.flatMap((operation, index) =>
      placeUses(operation).some(({ place }) => bindingIdentityKey(place.root) === key)
        ? [{ block, operation, index }]
        : [],
    ),
  );
  const [definition, read] = references;
  if (
    references.length !== 2 ||
    definition?.operation.kind !== "store" ||
    read?.operation.kind !== "load" ||
    definition.block !== read.block ||
    definition.operation.place.path.length !== 0 ||
    read.operation.place.path.length !== 0 ||
    read.index !== definition.index + 2
  )
    return null;
  const { block, index, operation: store } = definition;
  const [input, count, shift, , call, , literal, consumer] = block.operations.slice(
    index - 3,
    index + 5,
  );
  if (
    input?.kind !== "load" ||
    input.place.path.length !== 0 ||
    input.type.kind !== "scalar" ||
    input.type.name !== "byte" ||
    count?.kind !== "constant" ||
    typeof count.value !== "bigint" ||
    count.value < 1n ||
    count.value > 7n ||
    shift?.kind !== "binary" ||
    shift.operator !== ">>" ||
    shift.left !== input.result ||
    shift.right !== count.result ||
    shift.result !== store.value ||
    call?.kind !== "call" ||
    call.arguments.length !== 0 ||
    call.result !== null ||
    literal?.kind !== "constant" ||
    typeof literal.value !== "bigint" ||
    literal.value < 0n ||
    literal.value > 255n ||
    consumer?.kind !== "store" ||
    consumer.type.kind !== "scalar" ||
    consumer.type.name !== "byte" ||
    consumer.place.path.length !== 1 ||
    consumer.place.path[0]?.kind !== "index" ||
    consumer.place.path[0].value !== read.operation.result ||
    consumer.value !== literal.result
  )
    return null;
  return {
    block,
    input,
    shift,
    shiftCount: Number(count.value),
    store,
    call,
    consumer,
    value: Number(literal.value),
  };
}

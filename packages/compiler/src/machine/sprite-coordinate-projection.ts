import { bindingIdentityKey, type SemanticType } from "../frontend/semantic-types.js";
import { literalResolver, placeUses, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import type {
  SemanticBlock,
  SemanticFunction,
  SemanticOperation,
  StoreOperation,
} from "../semantic/operations.js";
import { hasNoAsynchronousInterleaving } from "./byte-capture-observers.js";
import { machineInstruction } from "./lower-control.js";
import { appendLoadA, loweringFailure, storeA, type FunctionLoweringState } from "./lower-state.js";
import type { MachineInstruction, MachineLoweringInput } from "./machine-types.js";

/** Source byte and existing local home for one private nine-bit coordinate. */
interface SpriteCoordinate {
  readonly value: string;
  readonly home: string;
}

/** The exact operations replaced by one low-nine-bit assignment at the original store. */
interface SpriteCoordinates {
  readonly skip: ReadonlySet<SemanticOperation>;
  readonly stores: ReadonlyMap<SemanticOperation, SpriteCoordinate>;
}

/** Require the source's unsigned scalar shape, not just its storage width. */
function isScalar(type: SemanticType | undefined, name: "byte" | "word"): boolean {
  return type?.kind === "scalar" && type.name === name;
}

/** Permit ordinary evaluation between the store and consumer, with no status observation. */
function keepsPrivateCoordinate(operation: SemanticOperation): boolean {
  switch (operation.kind) {
    case "constant":
    case "load":
    case "store":
    case "memory-read":
    case "convert":
    case "place-address":
      return true;
    case "binary":
      return operation.operator === "+" || operation.operator === "*";
    case "platform":
      return (
        operation.capability === "c64.vic.vicSpriteBlock" ||
        operation.capability === "c64.vic.setSpritePosition"
      );
    default:
      return false;
  }
}

/**
 * Select only `24 + 8*x` held in a whole, private local and consumed once by a
 * fixed sprite slot. The two bytes still have their declared local lifetime.
 * The removed intermediate values never need homes. Closed physical observers
 * must still exclude raw aliases of either layout before publishing the trial.
 */
export function selectSpriteCoordinates(
  input: MachineLoweringInput,
  source: SemanticFunction | undefined,
  blocks: readonly SemanticBlock[],
  singleUse: ReadonlySet<string>,
): SpriteCoordinates {
  const skip = new Set<SemanticOperation>();
  const stores = new Map<SemanticOperation, SpriteCoordinate>();
  if (
    input.sourceFacts?.spriteCoordinates !== true ||
    input.metadataOnly === true ||
    source === undefined ||
    blocks.length !== source.blocks.length ||
    blocks.some((block, index) => block !== source.blocks[index]) ||
    !hasNoAsynchronousInterleaving(input, source)
  )
    return { skip, stores };

  const owner = bindingIdentityKey(source.id);
  const locals = new Map(
    input.logicalStorage?.requests.flatMap((request) =>
      request.storageClass === "local" &&
      request.bytes === 2 &&
      request.binding !== null &&
      bindingIdentityKey(request.owner) === owner
        ? [[bindingIdentityKey(request.binding), request.id] as const]
        : [],
    ),
  );
  const places = new Map<string, SemanticOperation[]>();
  for (const { operations } of blocks) {
    for (const operation of operations) {
      for (const { place } of placeUses(operation)) {
        const key = bindingIdentityKey(place.root);
        const uses = places.get(key) ?? [];
        uses.push(operation);
        places.set(key, uses);
      }
    }
  }
  for (const block of blocks) {
    const definitions = valueDefinitions([block]);
    const literal = literalResolver(definitions);
    for (const [index, consumer] of block.operations.entries()) {
      if (consumer.kind !== "platform" || consumer.capability !== "c64.vic.setSpritePosition")
        continue;
      const slot = literal(consumer.arguments[0]!);
      const read = definitions.get(consumer.arguments[1]!);
      if (
        slot === undefined ||
        slot < 0n ||
        slot > 7n ||
        read?.kind !== "load" ||
        read.place.path.length !== 0 ||
        !isScalar(read.type, "word") ||
        !singleUse.has(read.result)
      )
        continue;
      const root = bindingIdentityKey(read.place.root);
      const home = locals.get(root);
      const uses = places.get(root);
      if (home === undefined || uses?.length !== 2) continue;
      const store = uses.find(
        (operation): operation is StoreOperation => operation.kind === "store",
      );
      if (store === undefined || store.place.path.length !== 0) continue;
      const position = block.operations.indexOf(store);
      if (
        position < 4 ||
        position >= block.operations.indexOf(read) ||
        !block.operations.slice(position + 1, index).every(keepsPrivateCoordinate)
      )
        continue;
      const [convert, factor, multiply, add] = block.operations.slice(position - 4, position);
      const sourceByte = convert?.kind === "convert" ? definitions.get(convert.operand) : undefined;
      if (
        convert?.kind !== "convert" ||
        convert.conversion !== "zero-extend" ||
        !isScalar(convert.type, "word") ||
        sourceByte === undefined ||
        !("type" in sourceByte) ||
        !isScalar(sourceByte.type, "byte") ||
        !singleUse.has(convert.result) ||
        factor?.kind !== "constant" ||
        literal(factor.result) !== 8n ||
        multiply?.kind !== "binary" ||
        multiply.operator !== "*" ||
        !isScalar(multiply.type, "word") ||
        multiply.left !== convert.result ||
        multiply.right !== factor.result ||
        !singleUse.has(multiply.result) ||
        add?.kind !== "binary" ||
        add.operator !== "+" ||
        !isScalar(add.type, "word") ||
        literal(add.left) !== 24n ||
        add.right !== multiply.result ||
        store.value !== add.result ||
        !singleUse.has(add.result)
      )
        continue;
      skip.add(convert);
      skip.add(multiply);
      skip.add(add);
      stores.set(store, { value: convert.operand, home });
    }
  }
  return { skip, stores };
}

/** Emit `(byte + 3) << 3` modulo 512, with its ninth bit staged alongside the low byte. */
export function lowerSpriteCoordinate(
  projection: SpriteCoordinate,
  operation: SemanticOperation,
  state: FunctionLoweringState,
): readonly MachineInstruction[] {
  const value = state.values.get(projection.value);
  if (value === undefined || value.kind === "condition" || value.bytes !== 1)
    throw loweringFailure("Projected sprite coordinate has no selected input byte", operation.span);
  const { span } = operation;
  const { cpu } = state.input.profile;
  const home = { kind: "storage", requestId: projection.home, bytes: 2 } as const;
  const instructions: MachineInstruction[] = [];
  appendLoadA(instructions, value, 0, state, span);
  instructions.push(
    machineInstruction(cpu, "clc", "implied", null, [], span),
    machineInstruction(cpu, "adc", "immediate", { kind: "immediate", value: 3 }, [], span),
  );
  for (let shift = 0; shift < 3; shift++)
    instructions.push(machineInstruction(cpu, "asl", "accumulator", null, [], span));
  instructions.push(
    storeA(home, 0, state, span),
    machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 0 }, [], span),
    // Adding the carry to zero materializes 0/1 and clears both C and V,
    // as the unprojected high-byte addition does in binary mode.
    machineInstruction(cpu, "adc", "immediate", { kind: "immediate", value: 0 }, [], span),
    storeA(home, 1, state, span),
  );
  return instructions;
}

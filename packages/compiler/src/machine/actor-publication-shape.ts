import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticType } from "../frontend/semantic-types.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import type {
  LoadOperation,
  PlaceAddressOperation,
  PlatformOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticGlobal,
  SemanticOperation,
  StoreOperation,
} from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageInventory, StorageRequest } from "../storage/storage-types.js";
import { plainModuleBytes } from "./plain-module-bytes.js";

/** Source dependencies of the fixed slot pair. No display names or physical addresses select it. */
export interface ActorPublicationShape {
  /** The only executable block and its original void return. */
  readonly block: SemanticBlock;
  /** Three original coordinate reads and the first animation read, in source order. */
  readonly inputs: readonly [LoadOperation, LoadOperation, LoadOperation, LoadOperation];
  /** The source evaluates the animation byte again after writing the first pointer. */
  readonly nextPhase: LoadOperation;
  /** The two position calls followed by the two pointer calls. */
  readonly outputs: readonly [
    PlatformOperation,
    PlatformOperation,
    PlatformOperation,
    PlatformOperation,
  ];
  /** The exact immutable backing and the pure selector source. */
  readonly address: PlaceAddressOperation;
  /** The pure selector whose span binds the symbolic block operand. */
  readonly selector: PlatformOperation;
  /** Declarations whose values have no remaining memory representation. */
  readonly locals: readonly [StoreOperation, StoreOperation, StoreOperation, StoreOperation];
  /** Constant Y coordinate of slot one. */
  readonly enemyY: number;
  /** Binding identities of the inputs declared in zero page, read with zero-page operands. */
  readonly zeroPageInputs: ReadonlySet<string>;
}

function scalar(type: SemanticType, name: "byte" | "word" | "void"): boolean {
  return type.kind === "scalar" && type.name === name;
}

const binding = ({ place }: LoadOperation | StoreOperation) => bindingIdentityKey(place.root);
const isLoad = (op: SemanticOperation | undefined): op is LoadOperation =>
  op?.kind === "load" && op.place.path.length === 0;
const isStore = (op: SemanticOperation | undefined): op is StoreOperation =>
  op?.kind === "store" && op.place.path.length === 0;

/**
 * Recognize the complete effect window; an extra call, raw access, or consumer makes it ineligible.
 * @param placedAt Address final layout gave a module byte, when known; see `plainModuleBytes`.
 */
export function actorPublicationShape(
  program: WholeProgram,
  source: SemanticFunction,
  placedAt?: (global: SemanticGlobal) => number | undefined,
): ActorPublicationShape | undefined {
  const [block] = source.blocks;
  if (
    block === undefined ||
    source.blocks.length !== 1 ||
    source.entry !== block.id ||
    block.terminator.kind !== "return" ||
    block.terminator.value !== null ||
    source.parameters.length !== 0 ||
    !scalar(source.result, "void") ||
    source.entryKind !== "ordinary" ||
    source.placement != null ||
    source.id === program.semantic.main
  )
    return;

  const computations = block.operations.filter(({ kind }) => kind !== "constant");
  if (computations.length !== 31) return;
  const literal = literalResolver(valueDefinitions([block]));
  const combines = (
    op: SemanticOperation | undefined,
    operator: "*" | "+",
    width: "byte" | "word",
    left: string,
    right: string,
  ) =>
    op?.kind === "binary" &&
    op.operator === operator &&
    scalar(op.type, width) &&
    op.left === left &&
    op.right === right;

  /** Bind the affine computation through its actual source operations, not just its result. */
  const coordinate = (start: number, x: boolean) => {
    const [load, ...tail] = computations.slice(start, start + (x ? 5 : 4));
    const [extend, multiply, add, store] = x ? tail : [undefined, ...tail];
    if (
      !isLoad(load) ||
      !scalar(load.type, "byte") ||
      (x &&
        (extend?.kind !== "convert" ||
          extend.conversion !== "zero-extend" ||
          extend.operand !== load.result ||
          !scalar(extend.type, "word"))) ||
      multiply?.kind !== "binary" ||
      !combines(
        multiply,
        "*",
        x ? "word" : "byte",
        extend?.kind === "convert" ? extend.result : load.result,
        multiply.right,
      ) ||
      literal(multiply.right) !== 8n ||
      add?.kind !== "binary" ||
      !combines(add, "+", x ? "word" : "byte", add.left, multiply.result) ||
      literal(add.left) !== (x ? 24n : 29n) ||
      !isStore(store) ||
      store.value !== add.result ||
      !scalar(store.type, x ? "word" : "byte")
    )
      return;
    return { load, store };
  };
  const player = coordinate(0, true);
  const height = coordinate(5, false);
  const enemy = coordinate(9, true);
  const [
    address,
    selector,
    blockStore,
    playerRead,
    heightRead,
    playerPosition,
    enemyRead,
    enemyPosition,
    blockRead,
    phase,
    pointer,
    playerPointer,
    nextBlockRead,
    advance,
    nextPhase,
    secondPointer,
    enemyPointer,
  ] = computations.slice(14);

  const readsLocal = (
    op: SemanticOperation | undefined,
    store: StoreOperation,
  ): op is LoadOperation => isLoad(op) && binding(op) === binding(store);
  const fixedOutput = (
    op: SemanticOperation | undefined,
    suffix: "Position" | "Pointer",
    slot: bigint,
    value: string,
  ): op is PlatformOperation =>
    op?.kind === "platform" &&
    op.capability === `c64.vic.setSprite${suffix}` &&
    op.result === null &&
    op.effect === "volatile-write" &&
    op.arguments.length === (suffix === "Position" ? 3 : 2) &&
    literal(op.arguments[0]!) === slot &&
    op.arguments[1] === value;
  if (
    player === undefined ||
    height === undefined ||
    enemy === undefined ||
    address?.kind !== "place-address" ||
    address.place.path.length !== 0 ||
    address.place.asset !== undefined ||
    selector?.kind !== "platform" ||
    selector.capability !== "c64.vic.vicSpriteBlock" ||
    selector.effect !== "pure" ||
    selector.result === null ||
    selector.arguments.length !== 1 ||
    selector.arguments[0] !== address.result ||
    !isStore(blockStore) ||
    blockStore.value !== selector.result ||
    !readsLocal(playerRead, player.store) ||
    !readsLocal(heightRead, height.store) ||
    !readsLocal(enemyRead, enemy.store) ||
    !fixedOutput(playerPosition, "Position", 0n, playerRead.result) ||
    playerPosition.arguments[2] !== heightRead.result ||
    !fixedOutput(enemyPosition, "Position", 1n, enemyRead.result) ||
    !readsLocal(blockRead, blockStore) ||
    !readsLocal(nextBlockRead, blockStore) ||
    !isLoad(phase) ||
    !scalar(phase.type, "byte") ||
    !isLoad(nextPhase) ||
    !scalar(nextPhase.type, "byte") ||
    binding(nextPhase) !== binding(phase) ||
    pointer?.kind !== "binary" ||
    !combines(pointer, "+", "byte", blockRead.result, phase.result) ||
    !fixedOutput(playerPointer, "Pointer", 0n, pointer.result) ||
    advance?.kind !== "binary" ||
    !combines(advance, "+", "byte", nextBlockRead.result, advance.right) ||
    literal(advance.right) !== 2n ||
    secondPointer?.kind !== "binary" ||
    !combines(secondPointer, "+", "byte", advance.result, nextPhase.result) ||
    !fixedOutput(enemyPointer, "Pointer", 1n, secondPointer.result)
  )
    return;
  const enemyY = literal(enemyPosition.arguments[2]!);
  if (enemyY === undefined || enemyY < 0n || enemyY > 255n) return;

  const locals = [player.store, height.store, enemy.store, blockStore] as const;
  if (
    new Set(locals.map(binding)).size !== locals.length ||
    locals.some(({ place }) => {
      const { span } = place.root;
      return (
        span.sourceId !== source.source.sourceId ||
        span.start < source.source.start ||
        span.end > source.source.end
      );
    })
  )
    return;
  const inputs = [player.load, height.load, enemy.load, phase] as const;
  const plain = plainModuleBytes(program, placedAt);
  if (
    new Set(inputs.map(binding)).size !== inputs.length ||
    inputs.some((input) => !plain.has(binding(input)))
  )
    return;
  const zeroPage = new Set(
    program.semantic.globals
      .filter(({ zeropage }) => zeropage === true)
      .map(({ id }) => bindingIdentityKey(id)),
  );
  const zeroPageInputs = new Set(inputs.map(binding).filter((key) => zeroPage.has(key)));
  return {
    block,
    inputs,
    nextPhase,
    outputs: [playerPosition, enemyPosition, playerPointer, enemyPointer],
    address,
    selector,
    locals,
    enemyY: Number(enemyY),
    zeroPageInputs,
  };
}

/** Reuse the enemy coordinate's private home for its original input until the second call. */
export function actorEnemyCapture(
  shape: ActorPublicationShape,
  inventory: StorageInventory,
): StorageRequest | undefined {
  const key = binding(shape.locals[2]);
  return inventory.requests.find(
    ({ storageClass, binding: owner, bytes }) =>
      storageClass === "local" &&
      owner !== null &&
      bindingIdentityKey(owner) === key &&
      bytes === 2,
  );
}

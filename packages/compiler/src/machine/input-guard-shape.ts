import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import { placeUses } from "../semantic/aggregate-place-proof.js";
import type {
  BinaryOperation,
  LoadOperation,
  PlatformOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticOperation,
  StoreOperation,
} from "../semantic/operations.js";
import { semanticSuccessors } from "./lower-control.js";

type CallOperation = Extract<SemanticOperation, { kind: "call" }>;

/** Source edges and effects that form one direction of an exclusive byte update. */
interface DirectionGuard {
  /** First source test of the active input. */
  readonly test: SemanticBlock;
  /** The source test that rejects a simultaneously pressed opposite input. */
  readonly opposite: SemanticBlock;
  /** Original unsigned bound test on the column. */
  readonly bound: SemanticBlock;
  /** One source assignment after both the input and the bound succeed. */
  readonly update: SemanticBlock;
  /** Original empty continuation when either test fails. */
  readonly bypass: SemanticBlock;
  /** Place where both original paths rejoin. */
  readonly next: SemanticBlock;
  /** Load of the local Boolean for this direction. */
  readonly ownLoad: LoadOperation;
  /** Load of the opposite local Boolean, consumed only by its negation. */
  readonly otherLoad: LoadOperation;
  /** Checked unsigned endpoint of the direction's range. */
  readonly limit: number;
  /** Original byte object constrained and updated by the direction. */
  readonly column: BindingId;
}

/** Exact checked operations with a separate address for the left operand and the call byte. */
export interface InputGuardShape {
  /** Source function whose saved scalar byte supplies both direction guards. */
  readonly function: SemanticFunction;
  /** The pre-call zero guard. */
  readonly entry: SemanticBlock;
  /** Original selected arm containing the capture, arguments, call and equality. */
  readonly captureBlock: SemanticBlock;
  /** Original false arm when the short-circuit skips the call. */
  readonly bypass: SemanticBlock;
  /** First operand captured before the original argument list and call. */
  readonly capture: LoadOperation;
  /** Unchanged source call that returns the byte in A. */
  readonly call: CallOperation;
  /** Source equality that tests the returned byte against the capture. */
  readonly compare: BinaryOperation;
  /** Private Boolean set from that comparison or its false bypass. */
  readonly supportStore: StoreOperation;
  /** Pure left predicate with the exact source provenance of the saved sample. */
  readonly left: PlatformOperation;
  /** Pure right predicate of the same by-value sample. */
  readonly right: PlatformOperation;
  /** Local value discarded after all left-direction uses move to guards. */
  readonly leftStore: StoreOperation;
  /** Local value discarded after all right-direction uses move to guards. */
  readonly rightStore: StoreOperation;
  /** Mixed-use fire Boolean kept in its original private home. */
  readonly fireStore: StoreOperation;
  /** Branches and continuation for a left-only sample. */
  readonly leftGuard: DirectionGuard;
  /** Branches and continuation for a right-only sample. */
  readonly rightGuard: DirectionGuard;
}

const sameBinding = (left: BindingId, right: BindingId) =>
  bindingIdentityKey(left) === bindingIdentityKey(right);

const isByte = (operation: LoadOperation | CallOperation) =>
  operation.type.kind === "scalar" && operation.type.name === "byte";

/** A dropped assignment may only target a binding declared inside this function. */
function isLocalBinding(fn: SemanticFunction, binding: BindingId): boolean {
  const { span } = binding;
  return (
    span.sourceId === fn.source.sourceId &&
    span.start >= fn.source.start &&
    span.end <= fn.source.end &&
    !fn.parameters.some(({ id }) => sameBinding(id, binding))
  );
}

function isWholeLoad(operation: SemanticOperation | undefined): operation is LoadOperation {
  return operation?.kind === "load" && operation.place.path.length === 0;
}

function isWholeStore(operation: SemanticOperation | undefined): operation is StoreOperation {
  return operation?.kind === "store" && operation.place.path.length === 0;
}

/** Return the literal only for a checked unsigned byte, without implicit truncation. */
function byteLiteral(operation: SemanticOperation | undefined): number | undefined {
  if (
    operation?.kind === "constant" &&
    typeof operation.value === "bigint" &&
    operation.value >= 0n &&
    operation.value <= 255n
  )
    return Number(operation.value);
}

/** Match one active-low predicate of the immutable sample and its exact local store. */
function sampleTest(
  operations: readonly SemanticOperation[],
  sample: BindingId,
  direction: "Left" | "Right" | "Fire",
) {
  const [load, operation, store] = operations;
  if (
    !isWholeLoad(load) ||
    !sameBinding(load.place.root, sample) ||
    operation?.kind !== "platform" ||
    operation.capability !== `c64.input.joystick${direction}` ||
    operation.effect !== "pure" ||
    operation.arguments.length !== 1 ||
    operation.arguments[0] !== load.result ||
    !isWholeStore(store) ||
    store.value !== operation.result
  )
    return;
  return { operation, store, load };
}

/** Decode the real branch chain, including the two separate update and skip paths. */
function directionGuard(
  test: SemanticBlock,
  block: (id: string) => SemanticBlock | undefined,
  local: StoreOperation,
  other: StoreOperation,
  descending: boolean,
): DirectionGuard | undefined {
  const ownLoad = test.operations.at(-1);
  const testEdge = test.terminator;
  if (
    testEdge.kind !== "branch" ||
    !isWholeLoad(ownLoad) ||
    ownLoad.result !== testEdge.condition ||
    !sameBinding(ownLoad.place.root, local.place.root)
  )
    return;
  const opposite = block(testEdge.whenTrue);
  const bypass = block(testEdge.whenFalse);
  const oppositeEdge = opposite?.terminator;
  const [otherLoad, negation] = opposite?.operations ?? [];
  if (
    opposite === undefined ||
    bypass === undefined ||
    opposite.operations.length !== 2 ||
    oppositeEdge?.kind !== "branch" ||
    oppositeEdge.whenFalse !== bypass?.id ||
    !isWholeLoad(otherLoad) ||
    !sameBinding(otherLoad.place.root, other.place.root) ||
    negation?.kind !== "unary" ||
    negation.operator !== "!" ||
    negation.operand !== otherLoad.result ||
    negation.result !== oppositeEdge.condition ||
    bypass.operations.length !== 0 ||
    bypass.terminator.kind !== "jump"
  )
    return;
  const bound = block(oppositeEdge.whenTrue);
  const edge = bound?.terminator;
  const [current, literal, comparison] = bound?.operations ?? [];
  const limit = byteLiteral(literal);
  if (
    bound === undefined ||
    bound.operations.length !== 3 ||
    edge?.kind !== "branch" ||
    edge.whenFalse !== bypass.id ||
    !isWholeLoad(current) ||
    !isByte(current) ||
    literal?.kind !== "constant" ||
    literal.type.kind !== "scalar" ||
    literal.type.name !== "byte" ||
    limit === undefined ||
    (descending && limit === 255) ||
    comparison?.kind !== "binary" ||
    comparison.operator !== (descending ? ">" : "<") ||
    comparison.left !== current.result ||
    comparison.right !== literal.result ||
    comparison.result !== edge.condition
  )
    return;
  const update = block(edge.whenTrue);
  const next = block(bypass.terminator.target);
  const [again, one, step, store] = update?.operations ?? [];
  if (
    update === undefined ||
    next === undefined ||
    update.operations.length !== 4 ||
    update.terminator.kind !== "jump" ||
    update.terminator.target !== next.id ||
    !isWholeLoad(again) ||
    !sameBinding(again.place.root, current.place.root) ||
    one?.kind !== "constant" ||
    byteLiteral(one) !== 1 ||
    step?.kind !== "binary" ||
    step.operator !== (descending ? "-" : "+") ||
    step.integer?.width !== 8 ||
    step.integer.signed ||
    step.left !== again.result ||
    step.right !== one.result ||
    !isWholeStore(store) ||
    !sameBinding(store.place.root, current.place.root) ||
    store.value !== step.result
  )
    return;
  return {
    test,
    opposite,
    bound,
    update,
    bypass,
    next,
    ownLoad,
    otherLoad,
    limit,
    column: current.place.root,
  };
}

/** Recognize a closed slice rooted at an ordinary void function's entry. No binding names participate. */
export function inputGuardShape(fn: SemanticFunction): InputGuardShape | undefined {
  const sample = fn.parameters[0];
  if (
    fn.entryKind === "interrupt" ||
    fn.parameters.length !== 1 ||
    sample?.type.kind !== "scalar" ||
    sample.type.name !== "byte" ||
    fn.result.kind !== "scalar" ||
    fn.result.name !== "void"
  )
    return;
  const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
  const byId = (id: string) => blocks.get(id);
  const entry = byId(fn.entry);
  const [guardLoad, guardZero, guardCompare] = entry?.operations ?? [];
  if (
    entry?.terminator.kind !== "branch" ||
    entry.operations.length !== 3 ||
    !isWholeLoad(guardLoad) ||
    !isByte(guardLoad) ||
    guardZero?.kind !== "constant" ||
    byteLiteral(guardZero) !== 0 ||
    guardCompare?.kind !== "binary" ||
    guardCompare.operator !== "==" ||
    guardCompare.left !== guardLoad.result ||
    guardCompare.right !== guardZero.result ||
    guardCompare.result !== entry.terminator.condition
  )
    return;
  const captureBlock = byId(entry.terminator.whenTrue);
  const bypass = byId(entry.terminator.whenFalse);
  if (
    captureBlock?.terminator.kind !== "jump" ||
    bypass?.terminator.kind !== "jump" ||
    captureBlock.terminator.target !== bypass.terminator.target
  )
    return;
  const join = byId(captureBlock.terminator.target);
  const [capture, firstArg, secondArg, call, compare] = captureBlock.operations;
  const [zero] = bypass.operations;
  const [merge, supportStore] = join?.operations ?? [];
  if (
    join === undefined ||
    captureBlock.operations.length !== 5 ||
    bypass.operations.length !== 1 ||
    !isWholeLoad(capture) ||
    !isByte(capture) ||
    !isWholeLoad(firstArg) ||
    !isWholeLoad(secondArg) ||
    call?.kind !== "call" ||
    !isByte(call) ||
    call.arguments.length !== 2 ||
    call.arguments[0] !== firstArg.result ||
    call.arguments[1] !== secondArg.result ||
    compare?.kind !== "binary" ||
    compare.operator !== "==" ||
    compare.left !== capture.result ||
    compare.right !== call.result ||
    zero?.kind !== "constant" ||
    zero.value !== false ||
    merge?.kind !== "merge" ||
    merge.incoming.length !== 2 ||
    !merge.incoming.some(
      ({ block, value }) => block === captureBlock.id && value === compare.result,
    ) ||
    !merge.incoming.some(({ block, value }) => block === bypass.id && value === zero.result) ||
    !isWholeStore(supportStore) ||
    supportStore.value !== merge.result
  )
    return;
  const left = sampleTest(join.operations.slice(2, 5), sample.id, "Left");
  const right = sampleTest(join.operations.slice(5, 8), sample.id, "Right");
  const fire = sampleTest(join.operations.slice(8, 11), sample.id, "Fire");
  if (
    join.operations.length !== 12 ||
    left === undefined ||
    right === undefined ||
    fire === undefined ||
    ![supportStore, left.store, right.store, fire.store].every(({ place }) =>
      isLocalBinding(fn, place.root),
    )
  )
    return;
  const leftGuard = directionGuard(join, byId, left.store, right.store, true);
  if (leftGuard === undefined) return;
  const rightGuard = directionGuard(leftGuard.next, byId, right.store, left.store, false);
  if (
    rightGuard === undefined ||
    rightGuard.test.operations.length !== 1 ||
    !sameBinding(leftGuard.column, rightGuard.column)
  )
    return;

  // Every replaced block is private to this region. A new predecessor could
  // bypass the sample or use the eliminated Boolean homes along another path.
  const incoming = [
    [captureBlock, [entry]],
    [bypass, [entry]],
    [join, [captureBlock, bypass]],
    [leftGuard.opposite, [join]],
    [leftGuard.bound, [leftGuard.opposite]],
    [leftGuard.update, [leftGuard.bound]],
    [leftGuard.bypass, [join, leftGuard.opposite, leftGuard.bound]],
    [rightGuard.test, [leftGuard.update, leftGuard.bypass]],
    [rightGuard.opposite, [rightGuard.test]],
    [rightGuard.bound, [rightGuard.opposite]],
    [rightGuard.update, [rightGuard.bound]],
    [rightGuard.bypass, [rightGuard.test, rightGuard.opposite, rightGuard.bound]],
  ] as const;
  for (const [target, expected] of incoming) {
    const actual = fn.blocks.filter(({ terminator }) =>
      semanticSuccessors(terminator).includes(target.id),
    );
    if (
      actual.length !== expected.length ||
      actual.some((source) => !expected.some((block) => block === source))
    )
      return;
  }
  const locals = new Map([
    [
      bindingIdentityKey(left.store.place.root),
      new Set<SemanticOperation>([left.store, leftGuard.ownLoad, rightGuard.otherLoad]),
    ],
    [
      bindingIdentityKey(right.store.place.root),
      new Set<SemanticOperation>([right.store, rightGuard.ownLoad, leftGuard.otherLoad]),
    ],
  ]);
  if (locals.size !== 2) return;
  for (const operation of fn.blocks.flatMap(({ operations }) => operations)) {
    for (const use of placeUses(operation)) {
      const owner = locals.get(bindingIdentityKey(use.place.root));
      if (owner !== undefined && !owner.has(operation)) return;
      if (sameBinding(use.place.root, sample.id) && operation.kind !== "load") return;
    }
  }
  return {
    function: fn,
    entry,
    captureBlock,
    bypass,
    capture,
    call,
    compare,
    supportStore,
    left: left.operation,
    right: right.operation,
    leftStore: left.store,
    rightStore: right.store,
    fireStore: fire.store,
    leftGuard,
    rightGuard,
  };
}

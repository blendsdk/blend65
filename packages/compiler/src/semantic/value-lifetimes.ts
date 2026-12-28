import type { SourceSpan } from "../project/types.js";
import type {
  BlockId,
  SemanticBlock,
  SemanticFunction,
  SemanticOperation,
  SemanticPlace,
  ValueId,
} from "./operations.js";
import type { SemanticPosition, ValueLifetime } from "./whole-program.js";

/**
 * Return the blocks one block's terminator can transfer control to.
 * @param block Source block whose terminator is read.
 * @returns Jump target, both branch targets, or nothing for a return or unreachable end.
 * @example const next = blockSuccessors(block); // ["b1", "b2"] for a branch
 */
export function blockSuccessors(block: SemanticBlock): readonly BlockId[] {
  const end = block.terminator;
  if (end.kind === "jump") return [end.target];
  if (end.kind === "branch") return [end.whenTrue, end.whenFalse];
  return [];
}

/**
 * Whether control can reach some block twice in one activation. Without such
 * a cycle every reachable block runs at most once per call, so its operations
 * happen at most once and in source order.
 * @param entry Block where the function starts.
 * @param blocks Every block of that function.
 * @returns True when a reachable block can be re-entered by its own successors.
 * @example hasReachableCycle(fn.entry, fn.blocks); // false for if/else that rejoins
 */
export function hasReachableCycle(entry: BlockId, blocks: readonly SemanticBlock[]): boolean {
  const byId = new Map(blocks.map((block) => [block.id, block] as const));
  // Depth-first search: a successor still on the active path closes a cycle.
  const active = new Set<BlockId>();
  const finished = new Set<BlockId>();
  const visit = (id: BlockId): boolean => {
    if (active.has(id)) return true;
    if (finished.has(id)) return false;
    const block = byId.get(id);
    if (block === undefined) throw new Error(`Semantic CFG references missing block '${id}'`);
    active.add(id);
    const cyclic = blockSuccessors(block).some(visit);
    active.delete(id);
    finished.add(id);
    return cyclic;
  };
  return visit(entry);
}

/** Return blocks reachable through explicit semantic terminators. */
export function reachableBlocks(
  entry: BlockId,
  blocks: readonly SemanticBlock[],
): readonly SemanticBlock[] {
  const byId = new Map(blocks.map((block) => [block.id, block] as const));
  const reached = new Set<BlockId>();
  const pending: BlockId[] = [entry];
  while (pending.length > 0) {
    const id = pending.shift()!;
    if (reached.has(id)) continue;
    const block = byId.get(id);
    if (block === undefined) throw new Error(`Semantic CFG references missing block '${id}'`);
    reached.add(id);
    pending.push(...blockSuccessors(block));
  }
  return Object.freeze(blocks.filter(({ id }) => reached.has(id)));
}

/** Return the value defined by an operation, when it defines one. */
function operationResult(operation: SemanticOperation): ValueId | null {
  return "result" in operation ? operation.result : null;
}

/**
 * Values an evaluated place reads: every ordinal, and its variable part when it is split.
 * @param place Place of an access.
 * @returns The values of its indexes in path order.
 * @example placeInputs(operation.place)
 */
export function placeInputs(place: SemanticPlace): readonly ValueId[] {
  return place.path.flatMap((part) =>
    part.kind === "field"
      ? []
      : [
          part.value,
          ...(part.split === undefined ? [] : [part.split.variable]),
          ...(part.walk === undefined ? [] : [part.walk.byte]),
          ...(part.walk?.base == null ? [] : [part.walk.base]),
        ],
  );
}

/** Return every existing value used by one operation. */
function operationUses(operation: SemanticOperation): readonly ValueId[] {
  switch (operation.kind) {
    case "convert":
    case "unary":
      return [operation.operand];
    case "binary":
    case "bcd":
      return [operation.left, operation.right];
    case "store":
      return [operation.value, ...placeInputs(operation.place)];
    case "load":
    case "place-address":
      return placeInputs(operation.place);
    case "call":
    case "platform":
      return operation.arguments;
    case "indirect-call":
      return [operation.target, ...operation.arguments];
    case "memory-read":
      return [operation.address];
    case "memory-write":
      return [operation.address, operation.value];
    case "aggregate":
      return [
        ...operation.elements.map(({ value }) => value),
        ...(operation.fill === null ? [] : [operation.fill]),
        ...(operation.destination?.kind === "place"
          ? operation.destination.place.path.flatMap((part) =>
              part.kind === "index" ? [part.value] : [],
            )
          : []),
      ];
    case "merge":
      return [];
    default:
      return [];
  }
}

/**
 * List conservative operands for backing-home occupancy, including hidden places.
 * Unlike SSA edge liveness, a potential backing read keeps every merge input:
 * it may be copied or deferred by the selected representation. Existing SSA
 * liveness below retains its separate predecessor-edge handling unchanged.
 * @param operation Original source operation before machine representation selection.
 * @returns Every value which may keep a source home needed by this operation.
 */
export function potentialValueInputs(operation: SemanticOperation): readonly ValueId[] {
  if (operation.kind === "merge") return operation.incoming.map((incoming) => incoming.value);
  const values = operationUses(operation);
  if (
    (operation.kind === "call" || operation.kind === "indirect-call") &&
    operation.aggregateDestination?.kind === "place"
  )
    return [
      ...values,
      ...operation.aggregateDestination.place.path.flatMap((part) =>
        part.kind === "index" ? [part.value] : [],
      ),
    ];
  return values;
}

/** The index of an access whose address, or its unchanged part, was prepared for a loop. */
function preparedIndex(operation: SemanticOperation) {
  if (operation.kind !== "load" && operation.kind !== "store") return undefined;
  for (const step of operation.place.path)
    if (step.kind === "index" && step.walk !== undefined) return step.walk;
  return undefined;
}

/**
 * Keep of an operation's inputs what its code reads. An access through a prepared address reads
 * only the byte that Y adds, and a sum that every access takes apart has no code at all.
 */
function readByCode(
  operation: SemanticOperation,
  inputs: readonly ValueId[],
  unread: ReadonlySet<ValueId>,
): readonly ValueId[] {
  const result = operationResult(operation);
  if (result !== null && unread.has(result)) return [];
  const prepared = preparedIndex(operation);
  if (prepared === undefined) return inputs;
  return operation.kind === "store" ? [operation.value, prepared.byte] : [prepared.byte];
}

/**
 * List the values whose homes an operation may read at its own place. Unlike
 * {@link potentialValueInputs} this leaves out what was read before its loop.
 * @param operation Original source operation before machine representation selection.
 * @param unread Sums without code, see `splitSums`.
 * @returns Every value whose home has to last until this operation.
 * @example for (const value of valuesReadAt(operation, splitSums(blocks))) live.add(value);
 */
export function valuesReadAt(
  operation: SemanticOperation,
  unread: ReadonlySet<ValueId>,
): readonly ValueId[] {
  return readByCode(operation, potentialValueInputs(operation), unread);
}

/** Return the values consumed by a block terminator. */
function terminatorUses(block: SemanticBlock): readonly ValueId[] {
  if (block.terminator.kind === "branch") return [block.terminator.condition];
  if (block.terminator.kind === "return" && block.terminator.value !== null) {
    return [block.terminator.value];
  }
  return [];
}

/** Compare two value sets without depending on insertion order. */
function sameValues(left: ReadonlySet<ValueId>, right: ReadonlySet<ValueId>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

/**
 * Compute exact CFG liveness without imposing a false linear block order.
 * @param fn Body to analyse.
 * @param unread Sums without code, see `splitSums`; what only they read is not kept for them.
 * @returns The life of every value the body defines.
 * @example valueLifetimes(fn, splitSums(fn.blocks))
 */
export function valueLifetimes(
  fn: Pick<SemanticFunction, "id" | "entry" | "blocks">,
  unread: ReadonlySet<ValueId>,
): readonly ValueLifetime[] {
  const blocks = reachableBlocks(fn.entry, fn.blocks);
  const uses = (operation: SemanticOperation) =>
    readByCode(operation, operationUses(operation), unread);
  // The end of a block also forms the addresses of the loop behind it, from their base values.
  const bases = new Map<BlockId, Set<ValueId>>();
  for (const { before, base } of blocks.flatMap(({ operations }) =>
    operations.flatMap((operation) => preparedIndex(operation) ?? []),
  ))
    if (base !== null) bases.set(before, (bases.get(before) ?? new Set()).add(base));
  const endUses = (block: SemanticBlock): readonly ValueId[] => [
    ...terminatorUses(block),
    ...(bases.get(block.id) ?? []),
  ];
  const definitions = new Map<ValueId, SemanticPosition>();
  const definitionsByBlock = new Map<BlockId, ReadonlySet<ValueId>>();
  const usesByBlock = new Map<BlockId, ReadonlySet<ValueId>>();
  const mergeUses = new Map<string, ReadonlySet<ValueId>>();

  for (const block of blocks) {
    const defined = new Set<ValueId>();
    const usedBeforeDefinition = new Set<ValueId>();
    block.operations.forEach((op, operation) => {
      const result = operationResult(op);
      if (result !== null) {
        defined.add(result);
        definitions.set(result, Object.freeze({ block: block.id, operation }));
      }
      for (const value of uses(op)) {
        if (!defined.has(value)) usedBeforeDefinition.add(value);
      }
      if (op.kind === "merge") {
        for (const incoming of op.incoming) {
          const key = `${incoming.block}\0${block.id}`;
          mergeUses.set(key, new Set([...(mergeUses.get(key) ?? []), incoming.value]));
        }
      }
    });
    for (const value of endUses(block)) {
      if (!defined.has(value)) usedBeforeDefinition.add(value);
    }
    definitionsByBlock.set(block.id, defined);
    usesByBlock.set(block.id, usedBeforeDefinition);
  }

  const liveIn = new Map(blocks.map(({ id }) => [id, new Set<ValueId>()] as const));
  const liveOut = new Map(blocks.map(({ id }) => [id, new Set<ValueId>()] as const));
  let changed = true;
  while (changed) {
    changed = false;
    for (const block of [...blocks].reverse()) {
      const nextOut = new Set<ValueId>();
      for (const successor of blockSuccessors(block)) {
        const successorLive = liveIn.get(successor);
        if (successorLive === undefined) {
          throw new Error(`Semantic CFG references missing block '${successor}'`);
        }
        const successorDefinitions = definitionsByBlock.get(successor) ?? new Set<ValueId>();
        for (const value of successorLive) {
          if (!successorDefinitions.has(value)) nextOut.add(value);
        }
        for (const value of mergeUses.get(`${block.id}\0${successor}`) ?? []) {
          nextOut.add(value);
        }
      }
      const nextIn = new Set(usesByBlock.get(block.id) ?? []);
      const localDefinitions = definitionsByBlock.get(block.id) ?? new Set<ValueId>();
      for (const value of nextOut) {
        if (!localDefinitions.has(value)) nextIn.add(value);
      }
      if (!sameValues(liveOut.get(block.id)!, nextOut)) {
        liveOut.set(block.id, nextOut);
        changed = true;
      }
      if (!sameValues(liveIn.get(block.id)!, nextIn)) {
        liveIn.set(block.id, nextIn);
        changed = true;
      }
    }
  }

  const positions = new Map<ValueId, Map<string, SemanticPosition>>();
  const calls = new Map<ValueId, SourceSpan[]>();
  const addPosition = (value: ValueId, block: BlockId, operation: number): void => {
    const position = Object.freeze({ block, operation });
    const byKey = positions.get(value) ?? new Map<string, SemanticPosition>();
    byKey.set(`${block}\0${operation}`, position);
    positions.set(value, byKey);
  };
  for (const [value, definition] of definitions) {
    addPosition(value, definition.block, definition.operation);
  }
  for (const block of blocks) {
    let live = new Set(liveOut.get(block.id) ?? []);
    for (const value of endUses(block)) live.add(value);
    for (const value of live) addPosition(value, block.id, block.operations.length);
    for (let index = block.operations.length - 1; index >= 0; index -= 1) {
      const operation = block.operations[index]!;
      const after = new Set(live);
      const result = operationResult(operation);
      if (result !== null) live.delete(result);
      for (const value of uses(operation)) live.add(value);
      if (operation.kind === "call" || operation.kind === "indirect-call") {
        for (const value of live) {
          if (!after.has(value)) continue;
          const crossed = calls.get(value) ?? [];
          crossed.push(operation.span);
          calls.set(value, crossed);
        }
      }
      for (const value of live) addPosition(value, block.id, index);
    }
  }

  return Object.freeze(
    [...definitions].map(([value, definition]) =>
      Object.freeze({
        function: fn.id,
        value,
        definition,
        liveAt: Object.freeze([...(positions.get(value)?.values() ?? [])]),
        callsCrossed: Object.freeze(calls.get(value) ?? []),
      }),
    ),
  );
}

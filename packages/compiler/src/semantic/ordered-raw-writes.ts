import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { literalResolver, valueDefinitions } from "./aggregate-place-proof.js";
import type { FixedLoopFacts } from "./fixed-loop-facts.js";
import type { MemoryWriteOperation, SemanticOperation } from "./operations.js";
import type { WholeProgram } from "./whole-program.js";

/** One byte store in a simple loop, addressed by the current unsigned word counter. */
export interface CounterByteWrite {
  /** Source operation whose volatile write must stay in order. */
  readonly operation: MemoryWriteOperation;
  /** Literal base before adding the current counter. */
  readonly base: number;
  /** Exact loaded counter value used by the address expression. */
  readonly index: string;
  /** Byte the source writes on every iteration. */
  readonly value: number;
}

/**
 * Recover the ordered stores from a raw induction body. Only direct counter
 * loads are usable: a conversion, call or second assignment can change the
 * meaning or observation point of an index.
 */
export function counterByteWrites(loop: FixedLoopFacts): readonly CounterByteWrite[] {
  const operations = loop.body.operations;
  if (
    loop.parameter ||
    loop.body !== loop.update ||
    loop.initial.kind !== "constant" ||
    loop.exactIterations === null ||
    loop.bodyDomain === null ||
    operations.some(
      (operation) =>
        operation !== loop.updateStore &&
        operation.kind !== "constant" &&
        operation.kind !== "load" &&
        operation.kind !== "convert" &&
        operation.kind !== "binary" &&
        operation.kind !== "memory-write",
    )
  )
    return [];
  const definitions = valueDefinitions([loop.body]);
  const literal = literalResolver(valueDefinitions(loop.function.blocks));
  const counter = bindingIdentityKey(loop.counter);
  const matches = (operation: SemanticOperation | undefined) =>
    operation?.kind === "load" &&
    operation.place.path.length === 0 &&
    bindingIdentityKey(operation.place.root) === counter;
  const writes: CounterByteWrite[] = [];
  for (const operation of operations) {
    if (operation.kind !== "memory-write") continue;
    const address = definitions.get(operation.address);
    const value = literal(operation.value);
    if (
      operation.width !== 1 ||
      value === undefined ||
      value < 0n ||
      value > 0xffn ||
      address?.kind !== "binary" ||
      address.operator !== "+" ||
      address.integer?.width !== 16 ||
      address.integer.signed
    )
      return [];
    const index = matches(definitions.get(address.left)) ? address.left : address.right;
    const base = literal(index === address.left ? address.right : address.left);
    if (!matches(definitions.get(index)) || base === undefined || base < 0n || base > 0xffffn)
      return [];
    writes.push({ operation, base: Number(base), index, value: Number(value) });
  }
  return writes;
}

/**
 * Select only ordinary-RAM byte stores for the existing native ordinal path.
 * The counter remains a word. Final observers still have to prove both homes,
 * the emitted indexed bus accesses and every intervening effect.
 */
export function rawOrdinalRows(loops: readonly FixedLoopFacts[]): readonly FixedLoopFacts[] {
  return loops.filter((loop) => {
    const domain = loop.bodyDomain;
    if (domain === null || domain.maximum > 255) return false;
    const writes = counterByteWrites(loop);
    const write = writes[0];
    return (
      writes.length === 1 &&
      write !== undefined &&
      write.base >= 0x0400 &&
      write.base + domain.maximum <= 0xcfff
    );
  });
}

/**
 * Find short, straight rows whose word counter is private to the selected
 * loops and their resets. In a reused counter, each reset starts a new
 * range; a read between rows or after the last row makes the group ineligible.
 * @param rows The exact raw ordinal facts for the checked construction.
 * @returns Rows that can hold X without materializing the source word.
 */
export function heldRawRows(rows: readonly FixedLoopFacts[]): readonly FixedLoopFacts[] {
  const possible = rawOrdinalRows(rows).filter((loop) => {
    const [write] = counterByteWrites(loop);
    if (
      write === undefined ||
      loop.initial.kind !== "constant" ||
      loop.bound > 255 ||
      loop.initial.value >= loop.bound ||
      (write.base & 0xff) + loop.bound - 1 > 255 ||
      loop.preheader.terminator.kind !== "jump" ||
      loop.preheader.terminator.target !== loop.header.id ||
      loop.header.terminator.kind !== "branch" ||
      loop.header.terminator.condition !== loop.comparison.result ||
      loop.header.terminator.whenTrue !== loop.body.id ||
      loop.header.terminator.whenFalse !== loop.exit.id ||
      loop.body.terminator.kind !== "jump" ||
      loop.body.terminator.target !== loop.header.id
    )
      return false;
    const literal = literalResolver(valueDefinitions(loop.function.blocks));
    const counter = bindingIdentityKey(loop.counter);
    const pureOperand = (op: SemanticOperation) =>
      op.kind === "constant" ||
      (op.kind === "convert" && literal(op.result) !== undefined) ||
      (op.kind === "load" &&
        op.place.path.length === 0 &&
        bindingIdentityKey(op.place.root) === counter);
    return (
      loop.preheader.operations.every(
        (op) =>
          op === loop.initialization ||
          op.kind === "constant" ||
          (op.kind === "convert" && literal(op.result) !== undefined),
      ) &&
      loop.header.operations.every((op) => op === loop.comparison || pureOperand(op)) &&
      loop.body.operations.every(
        (op) =>
          op === write.operation ||
          op === loop.updateStore ||
          (op.kind === "binary" && op.operator === "+") ||
          pureOperand(op),
      )
    );
  });
  const groups = new Map<string, FixedLoopFacts[]>();
  for (const loop of possible) {
    const key = bindingIdentityKey(loop.counter);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [loop]);
    else group.push(loop);
  }
  const admitted = new Set<FixedLoopFacts>();
  for (const group of groups.values()) {
    const owned = new Set(
      group.flatMap((peer) => [
        peer.initialization,
        ...peer.header.operations,
        ...peer.body.operations,
      ]),
    );
    if (
      group.every(
        (peer) =>
          peer.function === group[0]!.function && peer.outsideAccesses.every((op) => owned.has(op)),
      )
    )
      for (const loop of group) admitted.add(loop);
  }
  return possible.filter((loop) => admitted.has(loop));
}

/**
 * Find the one pair of adjacent held rows that stores the same tile.
 * The source relationship is only a candidate; actual machine entries
 * and register lifetimes still have to close after placement.
 */
export function heldRowTilePair(rows: readonly FixedLoopFacts[]) {
  const [first, second] = rows;
  if (
    rows.length !== 2 ||
    first === undefined ||
    second === undefined ||
    first.function !== second.function
  )
    return undefined;
  const [producer, consumer] = first.exit === second.preheader ? [first, second] : [second, first];
  if (producer.exit !== consumer.preheader) return undefined;
  const [source] = counterByteWrites(producer);
  const [target] = counterByteWrites(consumer);
  return source !== undefined && source.value === target?.value
    ? { producer, consumer, tile: source.value }
    : undefined;
}

/** Fixed screen/Color RAM stores repeated in that order over whole pages and one tail. */
export interface OrderedScreenFill {
  /** Source loop and unchanged entry/exit boundaries. */
  readonly loop: FixedLoopFacts;
  /** The screen store is issued before the color store, once per cell. */
  readonly writes: readonly [CounterByteWrite, CounterByteWrite];
  /** Exact source trip count, at most the visible 1,000 cells. */
  readonly cells: number;
}

/**
 * Admit only the fixed PAL screen clear. The source counter cannot be used at
 * exit, so only its address sequence survives. A status observer anywhere in
 * the call graph keeps ordinary lowering: the new loop leaves different N/Z.
 */
export function orderedScreenFills(
  program: WholeProgram,
  loops: readonly FixedLoopFacts[],
): readonly OrderedScreenFill[] {
  const reached = new Set(program.reachableFunctions.map(bindingIdentityKey));
  const executable = [
    ...program.semantic.functions.filter((fn) => reached.has(bindingIdentityKey(fn.id))),
    ...program.semantic.globals.filter(({ entry }) => entry !== null),
  ];
  if (
    executable.some(({ blocks }) =>
      blocks.some(({ operations }) =>
        operations.some(
          (operation) => operation.kind === "cpu-control" && operation.control === "asm_php",
        ),
      ),
    )
  )
    return [];
  return loops.flatMap((loop) => {
    const cells = loop.exactIterations;
    if (
      loop.initial.kind !== "constant" ||
      loop.initial.value !== 0 ||
      loop.outsideAccesses.length !== 0 ||
      cells === null ||
      cells === 0 ||
      cells > 1000
    )
      return [];
    const writes = counterByteWrites(loop);
    const [screen, color] = writes;
    if (
      writes.length !== 2 ||
      screen?.base !== 0x0400 ||
      screen.value !== 32 ||
      color?.base !== 0xd800 ||
      color.value !== 1 ||
      loop.body.operations.some((operation) =>
        operation.kind === "load"
          ? operation.place.path.length !== 0 ||
            bindingIdentityKey(operation.place.root) !== bindingIdentityKey(loop.counter)
          : operation.kind === "binary" && operation.operator !== "+",
      ) ||
      loop.header.operations.some(
        (operation) =>
          operation.kind === "load" &&
          (operation.place.path.length !== 0 ||
            bindingIdentityKey(operation.place.root) !== bindingIdentityKey(loop.counter)),
      )
    )
      return [];
    return [{ loop, writes: [screen, color] as const, cells }];
  });
}

import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { literalResolver, placeUses, valueDefinitions } from "./aggregate-place-proof.js";
import type {
  BlockId,
  SemanticBlock,
  SemanticIndexPath,
  SemanticOperation,
  SemanticPlace,
  ValueId,
} from "./operations.js";
import { blockSuccessors, reachableBlocks } from "./value-lifetimes.js";
import { valueReaders } from "./value-rewrite.js";

/** One loop: every way into it leads through `before`, which jumps to its first block. */
export interface NaturalLoop {
  /** Block that runs once before the loop and nowhere else goes. */
  readonly before: BlockId;
  /** First block of the loop, the target of every jump back. */
  readonly header: BlockId;
  /** Every block of the loop, the header included. */
  readonly members: ReadonlySet<BlockId>;
}

/**
 * Find every loop of a body by itself, whatever surrounds or follows it.
 *
 * A jump back is an edge to a block that every path to its source already passed. All jumps back
 * to one block form one loop. A loop without a block of its own in front of it is left out.
 * @param entry Block where the body starts.
 * @param blocks Reachable blocks of the body.
 * @returns The loops, inner loops before the loops around them.
 * @example naturalLoops(fn.entry, reachableBlocks(fn.entry, fn.blocks))
 */
export function naturalLoops(
  entry: BlockId,
  blocks: readonly SemanticBlock[],
): readonly NaturalLoop[] {
  const ids = blocks.map(({ id }) => id);
  const sources = new Map<BlockId, BlockId[]>(ids.map((id) => [id, []]));
  for (const block of blocks)
    for (const next of blockSuccessors(block)) sources.get(next)!.push(block.id);
  /** Blocks on every path from the entry to a block, itself included. */
  const passed = new Map(ids.map((id) => [id, new Set(id === entry ? [id] : ids)] as const));
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of ids) {
      if (id === entry) continue;
      const before = sources.get(id)!.map((from) => passed.get(from)!);
      const now = passed.get(id)!;
      for (const one of [...now])
        if (one !== id && !before.every((set) => set.has(one))) changed = now.delete(one);
    }
  }
  const byId = new Map(blocks.map((block) => [block.id, block]));
  return ids
    .flatMap((header): readonly NaturalLoop[] => {
      const back = sources.get(header)!.filter((from) => passed.get(from)!.has(header));
      if (back.length === 0) return [];
      const members = new Set([header]);
      for (const pending = [...back]; pending.length > 0; ) {
        const id = pending.pop()!;
        if (members.has(id)) continue;
        members.add(id);
        pending.push(...sources.get(id)!);
      }
      const outside = sources.get(header)!.filter((from) => !members.has(from));
      const before = outside[0];
      return outside.length === 1 && byId.get(before!)!.terminator.kind === "jump"
        ? [
            Object.freeze({
              before: before!,
              header,
              members,
            }),
          ]
        : [];
    })
    .sort((left, right) => left.members.size - right.members.size);
}

/** The one index of a place whose other steps are fields, with the array it selects from. */
function onlyIndex(
  place: SemanticPlace,
):
  | { readonly step: SemanticIndexPath; readonly size: number; readonly length: number }
  | undefined {
  let type = place.rootType;
  let found: ReturnType<typeof onlyIndex>;
  for (const step of place.path) {
    if (step.kind === "field") {
      if (type?.kind !== "struct") return undefined;
      type = type.fields.find((field) => field.name === step.name)?.type;
      continue;
    }
    if (type?.kind !== "array" || found !== undefined) return undefined;
    found = { step, size: semanticTypeSize(type.element), length: type.length };
    type = type.element;
  }
  return found;
}

/** The byte a loop test keeps below a limit in every block behind it. */
interface RangedCounter {
  /** Variable the test reads. */
  readonly load: Extract<SemanticOperation, { readonly kind: "load" }>;
  /** Largest value it has until its update. */
  readonly maximum: number;
  /** First block behind the test; it starts every trip. */
  readonly body: BlockId;
  /** The updates; each is in a block that goes straight back to the test. */
  readonly updates: ReadonlySet<SemanticOperation>;
}

/**
 * Read the range of a loop's counter from its test, `counter < constant` or `counter <= constant`.
 *
 * It holds because the loop enters its body only through the test, and changes the counter only
 * in blocks that go straight back to it.
 */
function rangedCounter(
  loop: NaturalLoop,
  blocks: readonly SemanticBlock[],
  shared: ReadonlySet<string>,
): RangedCounter | null {
  const header = blocks.find(({ id }) => id === loop.header)!;
  const end = header.terminator;
  if (end.kind !== "branch" || !loop.members.has(end.whenTrue) || loop.members.has(end.whenFalse))
    return null;
  const definitions = valueDefinitions([header]);
  const test = definitions.get(end.condition);
  if (test?.kind !== "binary" || test.ordering === "signed") return null;
  if (test.operator !== "<" && test.operator !== "<=") return null;
  const load = definitions.get(test.left);
  const limit = literalResolver(definitions)(test.right);
  if (load?.kind !== "load" || load.place.path.length > 0 || limit === undefined) return null;
  const maximum = Number(limit) - (test.operator === "<" ? 1 : 0);
  if (load.type.kind !== "scalar" || load.type.name !== "byte" || maximum < 0 || maximum > 255)
    return null;
  const root = bindingIdentityKey(load.place.root);
  const inside = blocks.filter(({ id }) => loop.members.has(id));
  const updates = new Set<SemanticOperation>();
  for (const { operations, terminator } of inside)
    for (const one of operations) {
      if (
        one.kind === "load" ||
        !placeUses(one).some(({ place }) => bindingIdentityKey(place.root) === root)
      )
        continue;
      if (terminator.kind !== "jump" || terminator.target !== loop.header) return null;
      updates.add(one);
    }
  const once = blocks.every(
    ({ id, terminator }) =>
      id === loop.header ||
      !(
        terminator.kind === "jump"
          ? [terminator.target]
          : terminator.kind === "branch"
            ? [terminator.whenTrue, terminator.whenFalse]
            : []
      ).includes(end.whenTrue),
  );
  return once && end.whenTrue !== loop.header && !shared.has(root)
    ? { load, maximum, body: end.whenTrue, updates }
    : null;
}

/**
 * What a loop may prepare for its accesses: addresses in zero page and scaled counters, only
 * scaled counters, or nothing.
 */
export type LoopAddresses = "pointers" | "counters" | "none";

/** Computations that may run before the loop, also when the loop would never reach them. */
const MOVABLE: ReadonlySet<string> = new Set(["+", "-", "*", "&", "|", "^", "<<", ">>"]);

/**
 * Take the part of an index that never changes in its loop out of the loop.
 *
 * An index such as `base + i` with a byte `i` selects `object + base` plus `i`. The first part is
 * one address, formed once before the loop, and the processor adds the byte itself. Both sums are
 * taken in the 16-bit address domain, so the address is the same one even where the index wraps.
 * No range of `i`, step or number of trips has to be known for that.
 *
 * Elements of more than one byte need `i * size` in Y, and so does an index such as `i * 8` in the
 * source. That product is computed once per trip, and only where the loop test proves that it fits
 * a byte. Such an index needs no pointer at all: the processor adds Y to the object's own address.
 *
 * An address needs a zero-page pair during its loop. It gets one only when just accesses read the
 * sum. Then forming the address once replaces that sum, which is cheaper even for a single trip.
 *
 * What does not change is proved per loop: a constant, a computation on unchanged values, or a
 * variable of the function itself that the loop never writes and whose address is never taken.
 * No call, interrupt or raw write can change such a variable.
 * @param entry Block where the body starts.
 * @param original Blocks of one body, built without run-time bounds checks.
 * @param globals Module variables; code elsewhere can change these.
 * @param prepared What a loop may prepare; an address takes a zero-page pair during its loop.
 * @returns The blocks with the unchanged computations in front of their loop.
 * @example walkLoopAddresses(fn.entry, fn.blocks, globals)
 */
export function walkLoopAddresses(
  entry: BlockId,
  original: readonly SemanticBlock[],
  globals: ReadonlySet<string>,
  prepared: LoopAddresses = "pointers",
): readonly SemanticBlock[] {
  if (prepared === "none") return original;
  let blocks = original;
  const reached = reachableBlocks(entry, original);
  const shared = new Set(globals);
  /** Sums with a constant that only accesses read, each as an address plus that constant. */
  const apart = new Set<ValueId>();
  for (const { operations } of reached)
    for (const one of operations) {
      if (one.kind === "place-address") shared.add(bindingIdentityKey(one.place.root));
      if (one.kind !== "load" && one.kind !== "store") continue;
      for (const step of one.place.path)
        if (step.kind === "index" && step.split !== undefined) apart.add(step.value);
    }
  for (const loop of naturalLoops(entry, reached)) {
    const inside = blocks.filter(({ id }) => loop.members.has(id));
    const own = valueDefinitions(inside);
    const definitions = valueDefinitions(blocks);
    const literal = literalResolver(definitions);
    const written = new Set(
      inside.flatMap(({ operations }) =>
        operations.flatMap((one) =>
          one.kind === "load"
            ? []
            : placeUses(one).map(({ place }) => bindingIdentityKey(place.root)),
        ),
      ),
    );
    /** The loop's own computations behind an unchanged value, in order; null when it changes. */
    const unchanged = (value: ValueId): readonly SemanticOperation[] | null => {
      const one = own.get(value);
      if (one === undefined) return [];
      if (one.kind === "constant") return [one];
      if (one.kind === "load") {
        const root = bindingIdentityKey(one.place.root);
        const fixed = one.place.path.length === 0 && one.type.kind === "scalar";
        return fixed && !shared.has(root) && !written.has(root) ? [one] : null;
      }
      const inputs =
        one.kind === "convert"
          ? [one.operand]
          : one.kind === "binary" && one.integer !== null && MOVABLE.has(one.operator)
            ? [one.left, one.right]
            : null;
      const parts = inputs?.map(unchanged);
      return parts === undefined || parts.includes(null)
        ? null
        : [...parts.flatMap((part) => part!), one];
    };
    const counter = rangedCounter(loop, blocks, shared);
    /** Values that hold the counter as the test left it. */
    const counted = new Set<ValueId>();
    if (counter !== null)
      for (const { operations } of inside) {
        const update = operations.findIndex((one) => counter.updates.has(one));
        for (const one of update < 0 ? operations : operations.slice(0, update))
          if (
            one.kind === "load" &&
            one.place.path.length === 0 &&
            bindingIdentityKey(one.place.root) === bindingIdentityKey(counter.load.place.root)
          )
            counted.add(one.result);
      }
    const scaled = new Map<number, ValueId>();
    const readers = valueReaders(blocks);
    const within = Object.freeze([...loop.members]);
    const moved = new Set<SemanticOperation>();
    const walks = new Map<SemanticPlace, NonNullable<SemanticIndexPath["walk"]>>();
    const seen = new Set<SemanticPlace>();
    /** The unsigned byte a value widens, or the byte itself. */
    const narrow = (value: ValueId): ValueId | undefined => {
      const wide = definitions.get(value);
      const from = wide?.kind === "convert" ? wide.operand : value;
      if (wide?.kind === "convert" && wide.conversion !== "zero-extend") return undefined;
      const one = definitions.get(from);
      const type = one !== undefined && "type" in one ? one.type : undefined;
      return type?.kind === "scalar" && type.name === "byte" ? from : undefined;
    };
    /** Whether code for the counter's scaling, at the start of the body, was generated by now. */
    let scaledByNow = false;
    for (const { id, operations } of inside) {
      // Code is generated in the order of this list. With a second part in the loop's condition the
      // body starts there, and that block can come behind the ones that would read the product.
      scaledByNow ||= id === counter?.body;
      for (const operation of operations) {
        if (operation.kind !== "load" && operation.kind !== "store") continue;
        const found = operation.type.kind === "scalar" ? onlyIndex(operation.place) : undefined;
        if (found === undefined || found.step.walk !== undefined || seen.has(operation.place))
          continue;
        seen.add(operation.place);
        const { step, size, length } = found;
        const width = semanticTypeSize(operation.type);
        const index = step.split?.variable ?? step.value;
        const sum = own.get(index);
        const added =
          sum?.kind === "binary" && sum.operator === "+" && sum.integer?.width === 16
            ? sum
            : undefined;
        const product =
          sum?.kind === "binary" && sum.operator === "*" && sum.integer?.width === 16
            ? sum
            : undefined;
        const factor = product === undefined ? 1 : Number(literal(product.right) ?? 0n);
        const byte = narrow(added?.right ?? product?.left ?? index);
        if (byte === undefined || !own.has(byte) || unchanged(byte) !== null) continue;
        const walk = (base: ValueId | null, offset: ValueId) =>
          walks.set(
            operation.place,
            Object.freeze({ before: loop.before, within, base, byte: offset }),
          );
        if (added === undefined) {
          // Y counts bytes, so the counter is scaled, once per trip, where the product fits. The
          // processor adds it to the object itself. The source can multiply the counter as well.
          const last = (counter?.maximum ?? 256) * factor;
          const stride = size * factor;
          if (
            stride < 2 ||
            !counted.has(byte) ||
            !scaledByNow ||
            id === loop.header ||
            last * size + width - 1 > 0xff ||
            last + (step.split?.offset ?? 0) >= length
          )
            continue;
          const offset = `${loop.header}:offset:${stride}`;
          scaled.set(stride, offset);
          walk(null, offset);
          continue;
        }
        const base = added.left;
        const parts =
          prepared === "pointers" && size === 1 && literal(base) === undefined
            ? unchanged(base)
            : null;
        if (parts === null) continue;
        const onlyAccesses = readers
          .get(index)
          ?.every(
            (one) =>
              (one?.kind === "binary" && apart.has(one.result)) ||
              one?.kind === "load" ||
              (one?.kind === "store" && one.value !== index),
          );
        if (onlyAccesses !== true) continue;
        for (const part of parts) moved.add(part);
        walk(base, byte);
      }
    }
    if (walks.size === 0) continue;
    /** Compute `counter * size` as a byte. */
    const scaling = ([size, result]: readonly [number, ValueId]): readonly SemanticOperation[] => {
      const load = Object.freeze({ ...counter!.load, result: `${result}:counter` });
      const integer = Object.freeze({ width: 8 as const, signed: false, wrap: true });
      const facts = { type: load.type, integer, span: load.span };
      const factor = `${result}:size`;
      return [
        load,
        Object.freeze({ kind: "constant", result: factor, value: BigInt(size), ...facts }),
        Object.freeze({
          kind: "binary",
          operator: "*",
          result,
          left: load.result,
          right: factor,
          ...facts,
        }),
      ];
    };
    // A read and a write of one element share their place, and go on sharing the new one.
    const places = new Map<SemanticPlace, SemanticPlace>();
    const place = (from: SemanticPlace): SemanticPlace => {
      const walk = walks.get(from)!;
      const path = from.path.map((step) =>
        step.kind === "index" ? Object.freeze({ ...step, walk }) : step,
      );
      const made = places.get(from) ?? Object.freeze({ ...from, path: Object.freeze(path) });
      places.set(from, made);
      return made;
    };
    blocks = blocks.map((block) => {
      if (block.id === loop.before)
        return Object.freeze({
          ...block,
          operations: Object.freeze([...block.operations, ...moved]),
        });
      if (!loop.members.has(block.id)) return block;
      const operations = block.operations
        .filter((one) => !moved.has(one))
        .map((one) =>
          (one.kind === "load" || one.kind === "store") && walks.has(one.place)
            ? Object.freeze({ ...one, place: place(one.place) })
            : one,
        );
      const start = block.id === counter?.body ? [...scaled].flatMap(scaling) : [];
      return Object.freeze({ ...block, operations: Object.freeze([...start, ...operations]) });
    });
  }
  return blocks;
}

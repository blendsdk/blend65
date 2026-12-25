import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import { literalResolver, valueDefinitions } from "./aggregate-place-proof.js";
import type { ClosedObjectFacts, ClosedObjectObservation } from "./closed-object-facts.js";
import { deriveFixedLoopFacts } from "./fixed-loop-facts.js";
import type { FixedLoopFacts } from "./fixed-loop-facts.js";
import type { SemanticOperation, StoreOperation, ValueId } from "./operations.js";
import type { WholeProgram } from "./whole-program.js";

/**
 * A counted loop that does nothing but store one constant byte pattern into
 * consecutive bytes of one fixed array, so it can be lowered as a fill.
 */
export interface ConstantFillLoop {
  /** The loop's source facts; its header, body and update are replaced together. */
  readonly loop: FixedLoopFacts;
  /** The only store in the loop. */
  readonly store: StoreOperation;
  /** Source object the bytes belong to: a module array, or the borrowed array's one origin. */
  readonly object: BindingId;
  /** Byte written to every filled byte; every byte of each element is the same. */
  readonly value: number;
  /** Offset of the first filled byte from the start of the array. */
  readonly firstByte: number;
  /** Number of filled bytes; zero when the loop runs no trips. */
  readonly byteCount: number;
}

/** Follow value-preserving conversions back to the value they start from. */
function unconverted(
  value: ValueId,
  definitions: ReadonlyMap<ValueId, SemanticOperation>,
): SemanticOperation | undefined {
  let operation = definitions.get(value);
  while (
    operation?.kind === "convert" &&
    (operation.conversion === "identity" || operation.conversion === "zero-extend")
  )
    operation = definitions.get(operation.operand);
  return operation;
}

/**
 * The single byte that makes up every byte of a stored element, or undefined
 * when the element's bytes differ. A word store of 0 or $FFFF qualifies.
 */
function repeatedByte(value: bigint, bytes: number): number | undefined {
  const width = BigInt(bytes * 8);
  const unsigned = BigInt.asUintN(bytes * 8, value);
  if (value < -(1n << (width - 1n)) || value >= 1n << width) return undefined;
  const low = Number(unsigned & 0xffn);
  for (let at = 1; at < bytes; at += 1)
    if (Number((unsigned >> BigInt(at * 8)) & 0xffn) !== low) return undefined;
  return low;
}

/**
 * Functions an interrupt, a callable entry or anything they share can run:
 * every function that can be entered from a domain other than the main line,
 * plus everything reachable from an independently callable root.
 */
function asynchronousFunctions(program: WholeProgram): ReadonlySet<string> | undefined {
  if (program.executionDomains === undefined && (program.interruptRoutes?.length ?? 0) > 0)
    return undefined;
  const callees = new Map(
    program.callGraph.map((node) => [
      bindingIdentityKey(node.function),
      node.callees.map(bindingIdentityKey),
    ]),
  );
  const pending = [
    ...(program.executionDomains ?? []).flatMap((entry) =>
      entry.domains.some((domain) => domain !== "main") ? [bindingIdentityKey(entry.function)] : [],
    ),
    ...program.roots.flatMap((root) =>
      root.kind === "callable" || root.kind === "interrupt"
        ? [bindingIdentityKey(root.function)]
        : [],
    ),
  ];
  const result = new Set<string>();
  while (pending.length > 0) {
    const key = pending.pop()!;
    if (result.has(key)) continue;
    result.add(key);
    pending.push(...(callees.get(key) ?? []));
  }
  return result;
}

/**
 * Whether code that can preempt or call into the main line can see the array.
 * A typed access to it, a borrowed parameter that can name it, a raw access
 * that can reach its bytes, or a platform effect without a known disjoint
 * envelope all make it visible, as does any access whose target is unknown.
 */
function visibleAsynchronously(
  object: BindingId,
  range: { readonly start: number; readonly end: number } | null,
  facts: ClosedObjectFacts,
  asynchronous: ReadonlySet<string>,
): boolean {
  const key = bindingIdentityKey(object);
  const names = (root: BindingId): boolean => {
    const rootKey = bindingIdentityKey(root);
    if (rootKey === key) return true;
    const origins = facts.parameterOrigins.get(rootKey);
    if (origins === undefined)
      return facts.program.semantic.functions.some((fn) =>
        fn.parameters.some((parameter) => bindingIdentityKey(parameter.id) === rootKey),
      );
    return origins.some((origin) => bindingIdentityKey(origin.place.root) === key);
  };
  const sees = ({ target }: ClosedObjectObservation): boolean => {
    if (target.kind === "platform") return !target.envelopeDisjoint;
    if (target.kind === "raw")
      return (
        target.ranges === null ||
        range === null ||
        target.ranges.some((raw) => raw.start <= range.end && raw.end >= range.start)
      );
    return !target.withinRoot || names(target.place.root);
  };
  return facts.observations.some(
    (observation) => asynchronous.has(bindingIdentityKey(observation.owner)) && sees(observation),
  );
}

/**
 * Recognize every loop that can be lowered as a fill of one fixed array.
 *
 * A loop qualifies when it counts upward by one from a constant to a constant
 * bound, so its trip count is exact (zero included); when it has no `break`
 * or `return` and nothing uses its counter after it, so the counter's final
 * value cannot be observed; when its body does nothing but store one
 * constant into `array[counter]`, with every byte of the element equal; and
 * when every stored element lies inside the array, so a checked index can
 * never fail. Only typed stores qualify, so a raw `poke` loop to a device is
 * never a fill, and the language does not let an object overlap device
 * registers. The array must be a module array, or a borrowed array whose
 * every caller passes the same module array, and no interrupt, callable entry
 * or code they share may see it. Word-counter loops of at most the small
 * fixed-loop bound stay with the existing counter narrowing, which owns them;
 * narrowing never rewrites a byte counter, so a small byte-counter loop can
 * still be a fill.
 *
 * Whether each recognized loop is actually lowered as a fill is decided per
 * loop when its function is lowered.
 * @param program Checked source program.
 * @param objects Whole-object facts of the same program.
 * @returns The recognized loops in source order.
 * @example const fills = constantFillLoops(program, optimizationFacts.objects);
 */
export function constantFillLoops(
  program: WholeProgram,
  objects: ClosedObjectFacts,
): readonly ConstantFillLoop[] {
  const asynchronous = asynchronousFunctions(program);
  if (objects.program !== program || asynchronous === undefined) return [];
  const small = new Set(deriveFixedLoopFacts(program).map(({ header }) => header));
  const globals = new Map(
    program.semantic.globals.map((global) => [bindingIdentityKey(global.id), global]),
  );
  return deriveFixedLoopFacts(program, undefined, "cycle-accounting").flatMap(
    (loop): ConstantFillLoop[] => {
      const { body, update, header, function: fn } = loop;
      const straight =
        (loop.members.size === 1 && body === update) ||
        (loop.members.size === 2 &&
          body.terminator.kind === "jump" &&
          body.terminator.target === update.id);
      const counter = bindingIdentityKey(loop.counter);
      const stores = body.operations.filter(
        (operation): operation is StoreOperation =>
          operation.kind === "store" && operation !== loop.updateStore,
      );
      const store = stores[0];
      if (
        small.has(header) ||
        asynchronous.has(bindingIdentityKey(fn.id)) ||
        !straight ||
        (loop.step ?? 1) !== 1 ||
        loop.comparison.operator !== "<" ||
        loop.parameter ||
        loop.outsideAccesses.length !== 0 ||
        loop.exits.some(({ kind }) => kind !== "update") ||
        stores.length !== 1 ||
        store === undefined ||
        body.operations.some(
          (operation) =>
            operation !== store &&
            operation !== loop.updateStore &&
            operation.kind !== "constant" &&
            operation.kind !== "convert" &&
            !(
              operation.kind === "load" &&
              operation.place.path.length === 0 &&
              bindingIdentityKey(operation.place.root) === counter
            ),
        )
      )
        return [];
      const { place } = store;
      const index = place.path[0];
      const element = place.rootType?.kind === "array" ? place.rootType.element : undefined;
      const definitions = valueDefinitions(fn.blocks);
      const indexLoad = index?.kind === "index" ? unconverted(index.value, definitions) : undefined;
      const stored = literalResolver(definitions)(store.value);
      const elementBytes = element === undefined ? 0 : semanticTypeSize(element);
      const value =
        stored === undefined || elementBytes < 1 ? undefined : repeatedByte(stored, elementBytes);
      const trips = loop.exactIterations;
      if (
        place.asset !== undefined ||
        place.path.length !== 1 ||
        place.rootType?.kind !== "array" ||
        (element?.kind !== "scalar" && element?.kind !== "enum") ||
        indexLoad?.kind !== "load" ||
        indexLoad.place.path.length !== 0 ||
        bindingIdentityKey(indexLoad.place.root) !== counter ||
        loop.initial.kind !== "constant" ||
        trips === null ||
        value === undefined ||
        elementBytes < 1 ||
        loop.initial.value + trips > place.rootType.length
      )
        return [];
      // The array must be a module array, named directly or through a borrow
      // whose every caller passes the same one.
      const rootKey = bindingIdentityKey(place.root);
      const borrowed = fn.parameters.find(({ id }) => bindingIdentityKey(id) === rootKey);
      const origin = borrowed === undefined ? undefined : objects.parameters.get(rootKey)?.origin;
      const objectId =
        borrowed === undefined
          ? place.root
          : origin?.owner === null && origin.place.path.length === 0
            ? origin.place.root
            : undefined;
      const global = objectId === undefined ? undefined : globals.get(bindingIdentityKey(objectId));
      if (
        objectId === undefined ||
        global === undefined ||
        global.storage !== "module" ||
        global.type.kind !== "array" ||
        global.type.size !== place.rootType.size ||
        (borrowed !== undefined && borrowed.outerUnsized === true)
      )
        return [];
      const at = global.placement?.at;
      const placedAt = typeof at === "number" && Number.isInteger(at) ? at : null;
      const range =
        placedAt === null ? null : { start: placedAt, end: placedAt + global.type.size - 1 };
      if (visibleAsynchronously(objectId, range, objects, asynchronous)) return [];
      return [
        Object.freeze({
          loop,
          store,
          object: objectId,
          value,
          firstByte: loop.initial.value * elementBytes,
          byteCount: trips * elementBytes,
        }),
      ];
    },
  );
}

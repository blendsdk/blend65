import { semanticTypesEqual } from "../frontend/semantic-type-relations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { literalResolver, placeUses } from "./aggregate-place-proof.js";
import type { ProgramWalk, ScannedBody } from "./block-index-program.js";
import {
  onlyUse,
  rawSelectorReadMayObserve,
  terminalSelectorLoad,
} from "./block-index-terminal.js";
import { staticPlaceOffset } from "./block-index-values.js";
import type {
  CallOperation,
  LoadOperation,
  PlaceAddressOperation,
  SemanticPlace,
  StoreOperation,
} from "./operations.js";

/** Source storage reached through a whole-array address and its typed readers. */
interface LocalBorrow {
  /** The only use that can pass the actual's address out of the caller. */
  readonly address: PlaceAddressOperation;
  /** Every typed read of the observed cell inside the caller. */
  readonly reads: readonly LoadOperation[];
  /** The store completing a local array literal, whose extent comes from the declaration. */
  readonly initialization: StoreOperation | undefined;
}

/**
 * Match one literal byte index on an unsized parameter. The declaration has
 * no extent, so the caller still has to prove this index on every entry.
 */
function borrowedByteIndex(
  place: SemanticPlace,
  literal: ReturnType<typeof literalResolver>,
): number | undefined {
  const type = place.rootType;
  const part = place.path[0];
  if (
    type?.kind !== "array" ||
    type.element.kind !== "scalar" ||
    type.element.name !== "byte" ||
    place.path.length !== 1 ||
    part?.kind !== "index"
  )
    return undefined;
  const index = literal(part.value);
  return index !== undefined && index >= 0n && index <= 0xffffn ? Number(index) : undefined;
}

/**
 * Close one whole-array borrow through a named call. The pointer must be
 * used only for that argument, and every possible entry must supply an
 * extent that contains the observed element.
 */
function directBorrowAccess(
  address: PlaceAddressOperation,
  caller: ScannedBody,
  walk: ProgramWalk,
  index: number,
  length: number,
): { readonly body: ScannedBody; readonly access: LoadOperation | StoreOperation } | undefined {
  const call = onlyUse(address.result, caller);
  if (address.place.path.length !== 0 || address.captureValue === true || call?.kind !== "call")
    return undefined;

  const position = call.arguments.indexOf(address.result);
  const count = call.argumentArrayCounts?.[position];
  const key = bindingIdentityKey(call.callee);
  const body = walk.bodiesByOwner.get(key);
  const parameter = body?.parameters[position];
  if (
    count?.kind !== "fixed" ||
    count.count !== length ||
    body === undefined ||
    parameter?.borrowed !== true ||
    walk.functionAddressTaken.has(key)
  )
    return undefined;

  for (const scanned of walk.bodies) {
    const literal = literalResolver(scanned.definitions);
    for (const { operations } of scanned.blocks) {
      for (const operation of operations) {
        if (rawSelectorReadMayObserve(operation, literal, true, scanned, walk)) return undefined;
        if (operation.kind !== "call" || bindingIdentityKey(operation.callee) !== key) continue;
        const actualCount = operation.argumentArrayCounts?.[position];
        if (actualCount?.kind !== "fixed" || actualCount.count <= index) return undefined;
      }
    }
  }

  const literal = literalResolver(body.definitions);
  let access: LoadOperation | StoreOperation | undefined;
  for (const { operations } of body.blocks) {
    for (const operation of operations) {
      if (
        !placeUses(operation).some(({ place }) => bindingIdentityKey(place.root) === parameter.key)
      )
        continue;
      if (
        access !== undefined ||
        (operation.kind !== "load" && operation.kind !== "store") ||
        borrowedByteIndex(operation.place, literal) !== index
      )
        return undefined;
      access = operation;
    }
  }
  return access === undefined ? undefined : { body, access };
}

/**
 * Match every use of a local actual that could expose the observed byte.
 * Reads both before and after the call matter when a call site runs repeatedly.
 */
function localBorrow(
  place: SemanticPlace,
  caller: ScannedBody,
  walk: ProgramWalk,
  index: number,
): LocalBorrow | undefined {
  const root = bindingIdentityKey(place.root);
  const type = place.rootType;
  if (
    walk.hasResidentAssets ||
    type?.kind !== "array" ||
    type.element.kind !== "scalar" ||
    type.element.name !== "byte" ||
    index >= type.length ||
    walk.moduleObjects.has(root) ||
    caller.parameters.some((parameter) => parameter.key === root)
  )
    return undefined;

  let address: PlaceAddressOperation | undefined;
  let initialization: StoreOperation | undefined;
  const callerReads: LoadOperation[] = [];
  for (const { operations } of caller.blocks) {
    for (const operation of operations) {
      if (!placeUses(operation).some(({ place }) => bindingIdentityKey(place.root) === root))
        continue;
      if (operation.kind === "store") continue;
      if (operation.kind === "load") {
        const readIndex = staticPlaceOffset(operation.place, caller.definitions);
        if (readIndex === null) return undefined;
        if (readIndex === index) callerReads.push(operation);
      } else if (
        operation.kind === "aggregate" &&
        operation.destination?.kind === "place" &&
        operation.destination.freshLocal === true &&
        initialization === undefined
      ) {
        // The literal's result can only complete the same local initialization.
        // A construction whose result goes anywhere else still escapes.
        const store = onlyUse(operation.result, caller);
        if (
          store?.kind !== "store" ||
          store.place.path.length !== 0 ||
          bindingIdentityKey(store.place.root) !== root ||
          !semanticTypesEqual(store.type, type)
        )
          return undefined;
        initialization = store;
      } else if (operation.kind === "place-address" && address === undefined) {
        address = operation;
      } else {
        return undefined;
      }
    }
  }
  return address === undefined ? undefined : { address, reads: callerReads, initialization };
}

/** Retain the exact source access and, if present, its complete array initializer. */
function borrowAccesses(
  access: LoadOperation | StoreOperation,
  actual: LocalBorrow,
): ReadonlySet<LoadOperation | StoreOperation> {
  const accesses = new Set([access]);
  if (actual.initialization !== undefined) accesses.add(actual.initialization);
  return accesses;
}

/** All typed reads must reach a known terminal before narrowing placement. */
function callerTerminals(
  reads: readonly LoadOperation[],
  caller: ScannedBody,
  walk: ProgramWalk,
  accesses: ReadonlySet<LoadOperation | StoreOperation>,
  destination?: "sprite" | "cpu",
): "sprite" | "cpu" | undefined {
  for (const load of reads) {
    const terminal = terminalSelectorLoad(load, caller, walk, accesses);
    if (terminal === undefined) return undefined;
    if (terminal === "sprite" || destination === undefined) destination = terminal;
  }
  return destination;
}

/**
 * Follow a selector in a local byte array to a borrowed reader, accounting
 * for caller reads as well. Later stores cannot undo an earlier publication.
 */
export function terminalBorrowedByteUse(
  place: SemanticPlace,
  caller: ScannedBody,
  walk: ProgramWalk,
): "sprite" | "cpu" | undefined {
  const index = staticPlaceOffset(place, caller.definitions);
  if (index === null || place.path.length !== 1 || place.rootType?.kind !== "array")
    return undefined;
  const actual = localBorrow(place, caller, walk, index);
  if (actual === undefined) return undefined;
  const reader = directBorrowAccess(actual.address, caller, walk, index, place.rootType.length);
  if (reader?.access.kind !== "load") return undefined;
  const accesses = borrowAccesses(reader.access, actual);
  const destination = terminalSelectorLoad(reader.access, reader.body, walk, accesses);
  return destination === undefined
    ? undefined
    : callerTerminals(actual.reads, caller, walk, accesses, destination);
}

/** Find the one static caller of a writer rather than guessing which actual receives its store. */
function soleDirectCaller(
  key: string,
  walk: ProgramWalk,
): { readonly body: ScannedBody; readonly call: CallOperation } | undefined {
  let caller: { readonly body: ScannedBody; readonly call: CallOperation } | undefined;
  for (const body of walk.bodies) {
    for (const { operations } of body.blocks) {
      for (const operation of operations) {
        if (operation.kind !== "call" || bindingIdentityKey(operation.callee) !== key) continue;
        if (caller !== undefined) return undefined;
        caller = { body, call: operation };
      }
    }
  }
  return caller;
}

/** Follow an exact write through a borrowed formal back to its caller's typed reads. */
export function terminalBorrowedByteWrite(
  store: StoreOperation,
  body: ScannedBody,
  walk: ProgramWalk,
): "sprite" | "cpu" | undefined {
  if (body.owner === null || walk.functionAddressTaken.has(body.owner)) return undefined;
  const index = borrowedByteIndex(store.place, literalResolver(body.definitions));
  if (index === undefined) return undefined;
  const parameter = bindingIdentityKey(store.place.root);
  const position = body.parameters.findIndex(({ key, borrowed }) => key === parameter && borrowed);
  if (position === -1) return undefined;

  const caller = soleDirectCaller(body.owner, walk);
  if (caller === undefined) return undefined;
  const argument = caller.call.arguments[position];
  const address = argument === undefined ? undefined : caller.body.definitions.get(argument);
  if (address?.kind !== "place-address" || address.place.rootType?.kind !== "array")
    return undefined;
  const actual = localBorrow(address.place, caller.body, walk, index);
  if (actual?.address !== address) return undefined;
  const writer = directBorrowAccess(
    address,
    caller.body,
    walk,
    index,
    address.place.rootType.length,
  );
  if (writer?.access !== store) return undefined;
  return callerTerminals(actual.reads, caller.body, walk, borrowAccesses(store, actual));
}

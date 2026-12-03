import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { literalResolver, placeUses } from "./aggregate-place-proof.js";
import type { ProgramWalk, ScannedBody } from "./block-index-program.js";
import {
  onlyUse,
  rawSelectorReadMayObserve,
  terminalSelectorLoad,
} from "./block-index-terminal.js";
import { staticPlaceOffset } from "./block-index-values.js";
import type { LoadOperation, PlaceAddressOperation, SemanticPlace } from "./operations.js";

/**
 * Match one literal byte index on an unsized parameter. The declaration has
 * no extent, so the caller still has to prove this index on every entry.
 */
function readsBorrowedByte(
  load: LoadOperation,
  index: number,
  literal: ReturnType<typeof literalResolver>,
): boolean {
  const type = load.place.rootType;
  const part = load.place.path[0];
  return (
    type?.kind === "array" &&
    type.element.kind === "scalar" &&
    type.element.name === "byte" &&
    load.place.path.length === 1 &&
    part?.kind === "index" &&
    literal(part.value) === BigInt(index)
  );
}

/**
 * Close one whole-array borrow through a named call. The pointer must be
 * used only for that argument, and every possible entry must supply an
 * extent that contains the observed element.
 */
function directBorrowReader(
  address: PlaceAddressOperation,
  caller: ScannedBody,
  walk: ProgramWalk,
  index: number,
  length: number,
): { readonly body: ScannedBody; readonly load: LoadOperation } | undefined {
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
  let load: LoadOperation | undefined;
  for (const { operations } of body.blocks) {
    for (const operation of operations) {
      if (
        !placeUses(operation).some(({ place }) => bindingIdentityKey(place.root) === parameter.key)
      )
        continue;
      if (
        load !== undefined ||
        operation.kind !== "load" ||
        !readsBorrowedByte(operation, index, literal)
      )
        return undefined;
      load = operation;
    }
  }
  return load === undefined ? undefined : { body, load };
}

/**
 * Classify a local byte array lent to one terminal reader. Match the writer's
 * index to the callee load, and account for typed reads in the caller too.
 * The proof does not depend on the order of writes to the cell.
 */
export function terminalBorrowedByteUse(
  place: SemanticPlace,
  caller: ScannedBody,
  walk: ProgramWalk,
): "sprite" | "cpu" | undefined {
  const root = bindingIdentityKey(place.root);
  const type = place.rootType;
  if (
    walk.hasResidentAssets ||
    type?.kind !== "array" ||
    type.element.kind !== "scalar" ||
    type.element.name !== "byte" ||
    caller.parameters.some((parameter) => parameter.key === root)
  )
    return undefined;

  const index = staticPlaceOffset(place, caller.definitions);
  if (index === null || place.path.length !== 1) return undefined;
  let address: PlaceAddressOperation | undefined;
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
      } else if (operation.kind === "place-address" && address === undefined) {
        address = operation;
      } else {
        return undefined;
      }
    }
  }
  if (address === undefined) return undefined;
  const reader = directBorrowReader(address, caller, walk, index, type.length);
  if (reader === undefined) return undefined;

  let destination = terminalSelectorLoad(reader.load, reader.body, walk, reader.load);
  for (const load of callerReads) {
    if (destination === undefined) return undefined;
    const terminal = terminalSelectorLoad(load, caller, walk, reader.load);
    if (terminal === undefined) return undefined;
    if (terminal === "sprite") destination = terminal;
  }
  return destination;
}

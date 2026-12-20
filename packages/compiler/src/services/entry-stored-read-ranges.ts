import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { constantPlaceOffset } from "../semantic/aggregate-place-proof.js";
import type { SemanticPlace } from "../semantic/operations.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { StoredByteBounds } from "./entry-stored-byte-state.js";
import { bodyStorageRequest } from "./entry-storage-requests.js";

/**
 * Resolve a typed read to final data or certified storage, including every
 * backing of an authenticated incoming borrow. Width and object containment
 * are checked before querying the complete physical writer inventory.
 * The callback must deny a byte when any writer lacks a value proof.
 */
export function storedPlaceMaximum(
  program: MachineProgram,
  fn: MachineFunction,
  borrows: ReadonlyMap<number, LoopBorrow>,
  place: SemanticPlace,
  literal: (value: string) => bigint | undefined,
  bytes: number,
  readByte: (byte: number) => StoredByteBounds | undefined,
): bigint | undefined {
  const offset = constantPlaceOffset(place, literal);
  if (offset === null || offset < 0 || !Number.isSafeInteger(bytes) || bytes < 1) return undefined;
  const root = bindingIdentityKey(place.root);
  const global = program.cycleSource?.semantic.globals.find(
    (global) => bindingIdentityKey(global.id) === root,
  );
  const starts: number[] = [];
  if (global) {
    const id = bindingLabel("global", global.id);
    const base = program.cycleData?.find(([label]) => label === id)?.[1];
    const data = program.data.find((data) => data.id === id);
    if (base === undefined || !data || offset + bytes > data.bytes.length) return undefined;
    starts.push(base + offset);
  } else {
    const request = bodyStorageRequest(program, fn, place.root);
    if (!request) return undefined;
    const home = program.cycleStorage?.homes.find((home) => home.requestId === request.id);
    if (!home) return undefined;
    if (
      request.storageClass === "parameter" &&
      (request.type?.kind === "struct" || request.type?.kind === "array")
    ) {
      const borrow = borrows.get(home.address);
      if (!borrow || offset + bytes > borrow.length) return undefined;
      starts.push(
        ...[borrow.range, ...(borrow.range.alternatives ?? [])].map(
          (range) => range.start + offset,
        ),
      );
    } else {
      if (offset + bytes > home.bytes) return undefined;
      starts.push(home.address + offset);
    }
  }
  let maximum = 0n;
  for (const start of starts) {
    let value = 0n;
    for (let byte = 0; byte < bytes; byte++) {
      const bounds = readByte(start + byte);
      if (!bounds) return undefined;
      value += BigInt(bounds.maximum) << BigInt(byte * 8);
    }
    if (value > maximum) maximum = value;
  }
  return starts.length ? maximum : undefined;
}

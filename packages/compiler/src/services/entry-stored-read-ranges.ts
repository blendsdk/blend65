import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { semanticTypesEqual } from "../frontend/semantic-type-relations.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { constantPlaceOffset } from "../semantic/aggregate-place-proof.js";
import type { SemanticOperation, SemanticPlace } from "../semantic/operations.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { StoredByteBounds } from "./entry-stored-byte-state.js";
import { bodyStorageRequest } from "./entry-storage-requests.js";
import { storedDirectAddress } from "./entry-stored-writers.js";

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

/** One emitted instruction that reads a byte of a typed load at a fixed final address. */
export interface StoredOriginRead {
  /** Actual block holding the read. */
  readonly block: MachineBlock;
  /** Zero-based physical position of the read in that block. */
  readonly index: number;
  /** Final address the read names. */
  readonly address: number;
}

/**
 * Find the emitted reads that realize each byte of a typed load directly from a global.
 *
 * Optimization can replace a borrowed field read with a direct read of the one global
 * every caller lends. The source load still names the parameter, so the borrowed-place
 * walk finds no borrow. The read's producer record names the exact original operation,
 * the place actually read and the byte, which is checked here against the final data
 * address and the source place's type and path. Every byte needs at least one such read;
 * any other read claiming the operation, or any doubt about one, refuses the whole load.
 *
 * @param program Final placed program.
 * @param fn Body whose emitted reads realize the load.
 * @param operation Original source load.
 * @param bytes Width of the loaded value.
 * @param literal Constant resolver of the load's owner, for constant indices in the path.
 * @returns Reads for every byte, low byte first, or undefined when the load is not covered.
 * @example const reads = storedOriginReads(program, plot, load, 1, literal);
 */
export function storedOriginReads(
  program: MachineProgram,
  fn: MachineFunction,
  operation: SemanticOperation,
  bytes: number,
  literal: (value: string) => bigint | undefined,
): readonly (readonly StoredOriginRead[])[] | undefined {
  if (operation.kind !== "load" || !Number.isSafeInteger(bytes) || bytes < 1) return undefined;
  const reads: StoredOriginRead[][] = Array.from({ length: bytes }, () => []);
  for (const block of fn.blocks)
    for (const [index, instruction] of block.instructions.entries())
      for (const origin of instruction.observerOrigins ?? []) {
        if (origin.operation !== operation) continue;
        const place = origin.place;
        const byte = origin.byte;
        const global =
          place === undefined
            ? undefined
            : program.cycleSource?.semantic.globals.find(
                (global) => bindingIdentityKey(global.id) === bindingIdentityKey(place.root),
              );
        const id = global === undefined ? undefined : bindingLabel("global", global.id);
        const base = program.cycleData?.find(([label]) => label === id)?.[1];
        const data = program.data.find((data) => data.id === id);
        const offset = place === undefined ? null : constantPlaceOffset(place, literal);
        if (
          origin.kind !== "typed" ||
          origin.recipe !== "typed-fixed" ||
          byte === null ||
          !Number.isSafeInteger(byte) ||
          byte < 0 ||
          byte >= bytes ||
          !place ||
          !samePlaceShape(place, operation.place) ||
          base === undefined ||
          !data ||
          offset === null ||
          offset + bytes > data.bytes.length ||
          !["lda", "ldx", "ldy"].includes(instruction.opcode) ||
          !["absolute", "zero-page"].includes(instruction.mode) ||
          instruction.memory.some((effect) => effect.volatile) ||
          storedDirectAddress(program, instruction) !== base + offset + byte
        )
          return undefined;
        reads[byte]!.push({ block, index, address: base + offset + byte });
      }
  return reads.every((read) => read.length) ? reads : undefined;
}

/** Same root type and the same field/index path, so a different root names the same member. */
function samePlaceShape(left: SemanticPlace, right: SemanticPlace): boolean {
  return (
    left.rootType !== undefined &&
    right.rootType !== undefined &&
    semanticTypesEqual(left.rootType, right.rootType) &&
    left.path.length === right.path.length &&
    left.path.every((part, index) => {
      const other = right.path[index]!;
      return part.kind === "field"
        ? other.kind === "field" && other.name === part.name
        : other.kind === "index" && other.value === part.value;
    })
  );
}

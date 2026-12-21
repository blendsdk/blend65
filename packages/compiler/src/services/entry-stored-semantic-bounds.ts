import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { storedOrdinalMinimumResolver } from "../machine/typed-store-range.js";
import {
  literalResolver,
  ordinalBoundResolver,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import { guardedOrdinalBounds } from "../semantic/guarded-place-proof.js";
import type { SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { StoredByteBounds } from "./entry-stored-byte-state.js";
import { storedOriginReads, storedPlaceMaximum } from "./entry-stored-read-ranges.js";
import { joinStoredBytes } from "./entry-stored-byte-state.js";

/** Facts the source walk borrows from the emitted-code closure that owns its caches. */
export interface StoredSemanticInputs {
  /** Final placed program and its closed source. */
  readonly program: MachineProgram;
  /** Authenticated incoming slots of every body. */
  readonly borrows: ReadonlyMap<string, ReadonlyMap<number, LoopBorrow>>;
  /** Shared finite proof-work budget. */
  readonly charge: (amount: number) => boolean;
  /** Value of one byte at a load's own emitted reads. */
  readonly readAt: (
    fn: MachineFunction,
    operation: SemanticOperation,
    byte: number,
  ) => StoredByteBounds | undefined;
  /** Value of one byte just before one emitted instruction. */
  readonly byteAt: (
    fn: MachineFunction,
    block: MachineBlock,
    index: number,
    address: number,
  ) => StoredByteBounds | undefined;
  /** Joined actual A/X result of one emitted body. */
  readonly returnValue: (
    fn: MachineFunction,
  ) => { readonly a?: StoredByteBounds; readonly x?: StoredByteBounds } | undefined;
}

/**
 * Bound a load that the emitted code performs as a direct global read, using the
 * value at each actual read. The emitted address proof still checks the result.
 */
function originMaximum(
  inputs: StoredSemanticInputs,
  fn: MachineFunction,
  operation: SemanticOperation,
  bytes: number,
  literal: (value: string) => bigint | undefined,
): bigint | undefined {
  const reads = storedOriginReads(inputs.program, fn, operation, bytes, literal);
  if (!reads || !inputs.charge(reads.reduce((sum, read) => sum + read.length, 1))) return undefined;
  let maximum = 0n;
  for (const [byte, occurrences] of reads.entries()) {
    const value = joinStoredBytes(
      occurrences.map(({ block, index, address }) => inputs.byteAt(fn, block, index, address)),
    );
    if (!value) return undefined;
    maximum += BigInt(value.maximum) << BigInt(byte * 8);
  }
  return maximum;
}

/**
 * Propose source-level index bounds for one body from stored and returned facts.
 *
 * This reuses the semantic ordinal walk; storage supplies inputs, not a second
 * arithmetic solver. The result only proposes a range: the caller must still show
 * that the actual emitted loads, arithmetic and addresses fit it.
 *
 * @param inputs Emitted-code facts and caches of the current joint closure.
 * @param owner Source function of the body.
 * @param fn Emitted body.
 * @param loops Source loops whose guards enclose the destination.
 * @param minimums Receives proved positive index floors per store.
 * @returns Proposed upper bounds per store operation and index value.
 * @example const bounds = storedSemanticBounds(inputs, owner, fn, loops, minimums).get(store);
 */
export function storedSemanticBounds(
  inputs: StoredSemanticInputs,
  owner: SemanticFunction,
  fn: MachineFunction,
  loops: NonNullable<MachineProgram["cycleLoops"]>,
  minimums: Map<SemanticOperation, ReadonlyMap<string, bigint>>,
): ReturnType<typeof guardedOrdinalBounds> {
  const { program, borrows, charge, readAt, returnValue } = inputs;
  const definitions = valueDefinitions(owner.blocks);
  const literal = literalResolver(definitions);
  const ordinary = ordinalBoundResolver(definitions, literal);
  const bounds = new Map(loops.flatMap((loop) => [...loop.valueBounds]));
  for (const block of owner.blocks)
    for (const operation of block.operations) {
      if (!charge(1)) return new Map();
      if (!("result" in operation) || operation.result === null) continue;
      let maximum: bigint | undefined;
      if (
        operation.kind === "load" &&
        (operation.type.kind === "enum" ||
          (operation.type.kind === "scalar" &&
            ["byte", "word", "boolean"].includes(operation.type.name)))
      )
        maximum =
          storedPlaceMaximum(
            program,
            fn,
            borrows.get(fn.id) ?? new Map(),
            operation.place,
            literal,
            semanticTypeSize(operation.type),
            (byte) => readAt(fn, operation, byte),
          ) ?? originMaximum(inputs, fn, operation, semanticTypeSize(operation.type), literal);
      else if (operation.kind === "call") {
        const actual = program.functions.filter((body) => body.sourceFunction === operation.callee);
        const values = actual.map((body) => {
          const returned = returnValue(body);
          const callee = program.cycleSource!.semantic.functions.find(
            (owner) => owner.id === body.sourceFunction,
          );
          const bytes = callee === undefined ? 0 : semanticTypeSize(callee.result);
          if (!returned?.a || (bytes !== 1 && bytes !== 2)) return undefined;
          if (bytes === 2 && !returned.x) return undefined;
          return BigInt(returned.a.maximum + (bytes === 2 ? returned.x!.maximum * 256 : 0));
        });
        if (values.length && values.every((value) => value !== undefined))
          maximum = values.reduce<bigint>((a, b) => (a > b! ? a : b!), 0n);
      }
      if (maximum !== undefined) {
        const previous = bounds.get(operation.result);
        if (previous === undefined || maximum < previous) bounds.set(operation.result, maximum);
      }
    }
  if (!charge(owner.blocks.reduce((sum, block) => sum + 1 + block.operations.length, 0) ** 2))
    return new Map();
  return guardedOrdinalBounds(
    owner.entry,
    owner.blocks,
    definitions,
    new Set(program.cycleSource!.semantic.globals.map((global) => bindingIdentityKey(global.id))),
    literal,
    (value) => bounds.get(value) ?? ordinary(value),
    () => true,
    (operation, upperBound) => {
      if (operation.kind !== "store" || !operation.place.path.some((part) => part.kind === "index"))
        return;
      const minimum = storedOrdinalMinimumResolver(definitions, literal, upperBound, loops, charge);
      const indexes = new Map<string, bigint>();
      for (const part of operation.place.path) {
        if (part.kind !== "index") continue;
        const bound = minimum(part.value);
        if (bound !== undefined && bound > 0n) indexes.set(part.value, bound);
      }
      minimums.set(operation, indexes);
    },
    true,
    new Map(),
    new Set(loops.map((loop) => loop.header.id)),
  );
}

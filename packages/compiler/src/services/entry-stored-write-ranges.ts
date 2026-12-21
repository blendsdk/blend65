import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import type {
  MachineInstruction,
  MachineProgram,
  MachineStoreLabel,
} from "../machine/machine-types.js";
import type { SemanticOperation } from "../semantic/operations.js";
import { storedTypedStoreRange } from "../machine/typed-store-range.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { TypedStoreEnvelope } from "./entry-typed-store-ranges.js";
import { loopRamVisible } from "./entry-loop-state.js";
import { exactStoredByte, joinStoredBytes } from "./entry-stored-byte-state.js";
import type { StoredByteBounds } from "./entry-stored-byte-state.js";
import {
  storedOwnedByte,
  storedWriters,
  storedWriterFootprints,
  storedFunctionEntries,
  storedAlternatives as alternatives,
} from "./entry-stored-writers.js";
import { externalStoredWrites, externalStoredByte } from "./entry-firmware-writes.js";
import { storedBinaryEntry, storedStatusRestores } from "./entry-stored-status.js";
import { storedSourceCovered } from "./entry-stored-coverage.js";
import { borrowContexts } from "./entry-stored-contexts.js";
import { storedQueryScope } from "./entry-stored-cycles.js";
import { storedPrefixEvaluator } from "./entry-stored-prefix.js";
import { storedSemanticBounds } from "./entry-stored-semantic-bounds.js";
import type { StoredSemanticInputs } from "./entry-stored-semantic-bounds.js";

/**
 * Close value bounds over the complete emitted writer inventory, including interrupt
 * bodies and callees. Proposed typed destinations are simultaneous hypotheses only:
 * any destination that fails its actual address proof is withdrawn and the query
 * repeats. Unknown writers and missing value facts never count as zero.
 *
 * This supplies byte facts to the existing typed-store envelope consumer. It changes
 * neither lowering, function storage nor an unbounded-write assumption.
 */
export function storedValueWriteRanges(
  program: MachineProgram,
  borrows: ReadonlyMap<string, ReadonlyMap<number, LoopBorrow>>,
  envelopes: readonly TypedStoreEnvelope[],
  candidates: readonly TypedStoreEnvelope[],
  charge: (amount: number) => boolean,
  mapping?: number,
): ReadonlyMap<MachineInstruction, NonNullable<MachineStoreLabel["range"]>> {
  if (!candidates.length || !program.cycleSource) return new Map();
  const functions = storedFunctionEntries(program);
  const writers = storedWriters(program, charge);
  if (!writers) return new Map();
  const base = new Map(envelopes.map((entry) => [entry.instruction, entry.range]));
  let proposed = new Map(candidates.map((entry) => [entry.instruction, entry.range]));

  while (proposed.size) {
    const footprints = storedWriterFootprints(
      program,
      writers,
      new Map([...base, ...proposed]),
      charge,
    );
    if (!footprints) return new Map();
    const external = externalStoredWrites(program, writers, footprints, charge);
    const restores = storedStatusRestores(program, footprints, charge);
    if (!restores) return new Map();
    const binary = storedBinaryEntry(program, restores, charge);

    // Every recursive fact below goes through one query scope, so a cycle cut is
    // provisional until the query it cut has finished.
    const query = storedQueryScope();
    const memory = new Map<number, StoredByteBounds | undefined>();

    /** Read storage only after every possible overlapping writer supplies a value bound. */
    const byteValue = (byte: number): StoredByteBounds | undefined => {
      if (
        !charge(1) ||
        externalStoredByte(external, byte) ||
        !storedOwnedByte(program, byte) ||
        !loopRamVisible(byte, mapping) ||
        byte < 2 ||
        byte >= 65536
      )
        return undefined;
      return query(memory, byte, () => storedByte(byte));
    };

    const { prefix, prefixByte, addresses, writerValue, returnValue, readAt } =
      storedPrefixEvaluator({
        program,
        borrows,
        writers,
        footprints,
        external,
        restores,
        binary,
        functions,
        ...(mapping === undefined ? {} : { mapping }),
        charge,
        query,
        byteValue,
      });

    /** Join the initial image and every writer that may reach this byte. */
    const storedByte = (byte: number): StoredByteBounds | undefined => {
      const joined: (StoredByteBounds | undefined)[] = [];
      let initialized = false;
      for (const data of program.data) {
        if (!charge(1)) return undefined;
        const start = program.cycleData?.find(([id]) => id === data.id)?.[1];
        if (
          data.kind !== "bss" &&
          start !== undefined &&
          byte >= start &&
          byte < start + data.bytes.length
        ) {
          initialized = true;
          joined.push(exactStoredByte(data.bytes[byte - start]!));
        }
      }
      // Executable global initializers are often backed by BSS. Only the
      // actual straight-line startup prefix before its first call can supply
      // an activation-independent initial value; later mainline stores cannot.
      if (
        !initialized &&
        program.data.some((data) => {
          const start = program.cycleData?.find(([id]) => id === data.id)?.[1];
          return start !== undefined && byte >= start && byte < start + data.bytes.length;
        })
      ) {
        const entry = program.startup.blocks[0];
        if (entry) {
          const firstCall = entry.instructions.findIndex((i) =>
            ["jsr", "jmp", "brk", "rti", "rts"].includes(i.opcode),
          );
          const initial = prefix(
            program.startup,
            entry,
            firstCall < 0 ? entry.instructions.length : firstCall,
          ).memory.get(byte);
          if (initial) {
            initialized = true;
            joined.push(initial);
          }
        }
      }
      if (!initialized) return undefined;
      for (const writer of writers) {
        if (!charge(1)) return undefined;
        const ranges = footprints.get(writer.instruction);
        if (ranges === undefined) {
          joined.push(undefined);
          break;
        }
        if (ranges.some((range) => byte >= range.start && byte < range.start + range.length))
          joined.push(writerValue(writer));
      }
      return storedSourceCovered(program, writers, borrows, base, charge, byte)
        ? joinStoredBytes(joined)
        : undefined;
    };

    const inputs: StoredSemanticInputs = {
      program,
      borrows,
      charge,
      readAt,
      byteAt: (fn, block, index, address) => prefixByte(address, prefix(fn, block, index)),
      returnValue,
    };

    const proved = new Map<MachineInstruction, NonNullable<MachineStoreLabel["range"]>>();
    for (const candidate of candidates) {
      if (!proposed.has(candidate.instruction)) continue;
      const writer = writers.find((writer) => writer.instruction === candidate.instruction);
      if (!writer) continue;
      const owner = program.cycleSource!.semantic.functions.find(
        (owner) => owner.id === writer.fn.sourceFunction,
      );
      const label = writer.instruction.storeLabel;
      const operation = label?.access?.operation;
      if (!owner || !label?.place || operation?.kind !== "store") continue;
      const loops = (program.cycleLoops ?? []).filter(
        (loop) =>
          loop.function === owner &&
          (writer.fn.cycleBlocks ?? writer.fn.observerBlocks)?.some(
            ([source, labels]) =>
              loop.members.has(source.id) && labels.includes(writer.block.label),
          ),
      );
      const minimums = new Map<SemanticOperation, ReadonlyMap<string, bigint>>();
      const bounds = storedSemanticBounds(inputs, owner, writer.fn, loops, minimums).get(operation);
      const proof = storedTypedStoreRange(
        label.place,
        label.byte,
        program.cycleSource!,
        (value) => bounds?.get(value),
        literalResolver(valueDefinitions(owner.blocks)),
        loops,
        1,
        (value) => minimums.get(operation)?.get(value),
      );
      if (proof) {
        // Each activation receives one authenticated object per incoming slot.
        const actual: LoopWriteRange[] = [];
        for (const context of borrowContexts(borrows.get(writer.fn.id), charge) ?? []) {
          const state = prefix(writer.fn, writer.block, writer.index, loops, context);
          const ranges = addresses(writer.instruction, writer.fn, state, context);
          if (!ranges?.length) {
            actual.length = 0;
            break;
          }
          actual.push(...ranges);
        }
        const length = proof.end - proof.start + 1;
        // The source walk only proposes a numeric range. Its actual load,
        // arithmetic and address bytes must independently fit that same range;
        // unchanged source labels cannot hide a changed emitted producer.
        if (
          actual.length &&
          actual.every(
            (range) =>
              candidate.backing !== undefined &&
              alternatives(candidate.backing).some(
                (backing) =>
                  range.start >= backing.start + proof.start &&
                  range.start + range.length <= backing.start + proof.start + length,
              ),
          )
        )
          proved.set(candidate.instruction, proof);
      }
    }
    if (!charge(1)) return new Map();
    if (proved.size === proposed.size) return proved;
    proposed = new Map([...proposed].filter(([instruction]) => proved.has(instruction)));
  }
  return new Map();
}

import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import {
  constantPlaceOffset,
  literalResolver,
  ordinalBoundResolver,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import { bindingLabel } from "../machine/lower-control.js";
import { plainEntryLabel } from "../machine/call-site-facts.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineStoreLabel,
} from "../machine/machine-types.js";
import type { SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import { guardedOrdinalBounds } from "../semantic/guarded-place-proof.js";
import {
  storedCounterMinimum,
  storedOrdinalMinimumResolver,
  storedTypedStoreRange,
} from "../machine/typed-store-range.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { TypedStoreEnvelope } from "./entry-typed-store-ranges.js";
import { loopRamVisible } from "./entry-loop-state.js";
import { storedPlaceMaximum } from "./entry-stored-read-ranges.js";
import { exactStoredByte, joinStoredBytes, stepStoredByte } from "./entry-stored-byte-state.js";
import type { StoredByteBounds, StoredByteState } from "./entry-stored-byte-state.js";
import { bodyStorageRequest, possiblyAsynchronous } from "./entry-storage-requests.js";
import { storedReturnValue } from "./entry-stored-returns.js";
import {
  storedOwnedByte,
  storedWriters,
  storedWriterFootprints,
  storedFunctionEntries,
  storedAlternatives as alternatives,
  storedDirectAddress as directAddress,
} from "./entry-stored-writers.js";
import type { StoredWriter as Writer } from "./entry-stored-writers.js";
import { externalStoredWrites, externalStoredByte } from "./entry-firmware-writes.js";
import { storedBinaryEntry, storedStatusRestores } from "./entry-stored-status.js";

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

    const memory = new Map<number, StoredByteBounds | undefined>();
    const activeBytes = new Set<number>();
    const values = new Map<MachineInstruction, StoredByteBounds | undefined>();
    const activeWriters = new Set<MachineInstruction>();
    const returns = new Map<
      MachineFunction,
      { a?: StoredByteBounds; x?: StoredByteBounds } | undefined
    >();
    const activeCalls = new Set<MachineFunction>();

    /** A removed source writer is not evidence that the binding has no writer. */
    const sourceCovered = (byte: number): boolean => {
      const source = program.cycleSource!;
      for (const owner of source.semantic.functions) {
        const literal = literalResolver(valueDefinitions(owner.blocks));
        for (const block of owner.blocks)
          for (const operation of block.operations) {
            if (!charge(1)) return false;
            if (operation.kind === "memory-write") {
              const recovered = writers.filter(
                ({ instruction }) =>
                  instruction.opcode === "sta" &&
                  (instruction.observerOrigins?.some(
                    (origin) =>
                      origin.kind === "raw" &&
                      origin.operation === operation &&
                      origin.byte !== null,
                  ) ||
                    (instruction.source === operation.span &&
                      (instruction.mode === "indirect-indexed-y" ||
                        instruction.memory.some(
                          (effect) => effect.kind === "write" && effect.volatile,
                        )))),
              );
              if (recovered.length < operation.width) return false;
            }
            if (operation.kind !== "store") continue;
            const offset = constantPlaceOffset(operation.place, literal);
            const root = bindingIdentityKey(operation.place.root);
            const global = source.semantic.globals.find(
              (global) => bindingIdentityKey(global.id) === root,
            );
            const addresses: number[] = [];
            if (global) {
              const start = program.cycleData?.find(
                ([id]) => id === bindingLabel("global", global.id),
              )?.[1];
              if (start !== undefined) addresses.push(start);
            } else
              for (const request of program.certifiedStorage ?? []) {
                if (request.binding === null || bindingIdentityKey(request.binding) !== root)
                  continue;
                const home = program.cycleStorage?.homes.find(
                  (home) => home.requestId === request.id,
                );
                if (!home) return false;
                if (
                  request.storageClass === "parameter" &&
                  (request.type?.kind === "struct" || request.type?.kind === "array")
                ) {
                  const actual = program.functions.filter((fn) => fn.sourceFunction === owner.id);
                  for (const fn of actual) {
                    const borrow = borrows.get(fn.id)?.get(home.address);
                    if (!borrow) return false;
                    addresses.push(...alternatives(borrow.range).map((range) => range.start));
                  }
                } else addresses.push(home.address);
              }
            const size =
              offset === null
                ? semanticTypeSize(operation.place.rootType ?? operation.type)
                : semanticTypeSize(operation.type);
            if (
              !addresses.some(
                (start) => byte >= start + (offset ?? 0) && byte < start + (offset ?? 0) + size,
              )
            )
              continue;
            if (
              !writers.some(
                ({ instruction }) =>
                  instruction.storeLabel?.access?.operation === operation ||
                  instruction.source === operation.span,
              )
            )
              return false;
          }
      }
      return true;
    };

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
      if (memory.has(byte)) return memory.get(byte);
      if (activeBytes.has(byte)) return undefined;
      activeBytes.add(byte);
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
      if (!initialized) {
        activeBytes.delete(byte);
        return undefined;
      }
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
      const result = sourceCovered(byte) ? joinStoredBytes(joined) : undefined;
      activeBytes.delete(byte);
      memory.set(byte, result);
      return result;
    };

    /**
     * An earlier store in this block is not a last-writer guarantee against an
     * interrupt. Include every asynchronous writer even for local prefix facts.
     * Hardware registers never acquire a readback value from a preceding write.
     */
    const prefixByte = (byte: number, state: StoredByteState): StoredByteBounds | undefined => {
      if (
        externalStoredByte(external, byte) ||
        !storedOwnedByte(program, byte) ||
        !loopRamVisible(byte, mapping) ||
        byte < 2 ||
        byte >= 65536
      )
        return undefined;
      const local = state.memory.get(byte);
      if (!local) return byteValue(byte);
      const values: (StoredByteBounds | undefined)[] = [local];
      for (const writer of writers) {
        if (!charge(1)) return undefined;
        if (!possiblyAsynchronous(program, writer.fn)) continue;
        const ranges = footprints.get(writer.instruction);
        if (!ranges) return undefined;
        if (ranges.some((range) => byte >= range.start && byte < range.start + range.length))
          values.push(writerValue(writer));
      }
      return joinStoredBytes(values);
    };

    /** Recover actual effective addresses; an object extent never bounds an unknown index. */
    const addresses = (
      instruction: MachineInstruction,
      fn: MachineFunction,
      state: StoredByteState,
    ): readonly LoopWriteRange[] | undefined => {
      const direct = directAddress(program, instruction);
      const indexed =
        instruction.mode === "absolute-x" || instruction.mode === "zero-page-x"
          ? state.x
          : instruction.mode === "absolute-y" || instruction.mode === "zero-page-y"
            ? state.y
            : undefined;
      if (
        direct !== undefined &&
        (instruction.mode === "absolute" || instruction.mode === "zero-page")
      )
        return [{ start: direct, length: 1 }];
      if (
        direct !== undefined &&
        indexed &&
        instruction.mode.startsWith("absolute-") &&
        direct + indexed.maximum < 65536
      )
        return [
          {
            start: direct + indexed.minimum,
            length: indexed.maximum - indexed.minimum + 1,
          },
        ];
      if (instruction.mode !== "indirect-indexed-y" || direct === undefined || !state.y)
        return undefined;
      const low = state.memory.has(direct) ? prefixByte(direct, state) : undefined;
      const highByte = (direct + 1) & 255;
      const high = state.memory.has(highByte) ? prefixByte(highByte, state) : undefined;
      if (low && high) {
        const minimum = low.minimum + high.minimum * 256 + state.y.minimum;
        const maximum = low.maximum + high.maximum * 256 + state.y.maximum;
        return maximum < 65536 ? [{ start: minimum, length: maximum - minimum + 1 }] : undefined;
      }
      const borrow = borrows.get(fn.id)?.get(direct);
      if (!borrow || state.y.maximum >= borrow.length) return undefined;
      return alternatives(borrow.range).map((range) => ({
        start: range.start + state.y!.minimum,
        length: state.y!.maximum - state.y!.minimum + 1,
      }));
    };

    /** Re-evaluate the exact physical prefix; cached source expressions cannot hide opcode changes. */
    const prefix = (
      fn: MachineFunction,
      block: MachineBlock,
      count: number,
      guards: NonNullable<MachineProgram["cycleLoops"]> = [],
    ): StoredByteState => {
      const state: StoredByteState = {
        a: undefined,
        x: undefined,
        y: undefined,
        carry: undefined,
        binary: binary && !external.hasCalls,
        memory: new Map(),
      };
      // These are conditional inputs, not assumed trip counts. The same loop
      // facts travel on the destination proof and must pass the final placed
      // header/counter/noninterference closure before any envelope is retained.
      for (const guard of guards) {
        if (!charge((program.certifiedStorage?.length ?? 0) + 1)) return state;
        const request = bodyStorageRequest(program, fn, guard.counter);
        const home = program.cycleStorage?.homes.find((home) => home.requestId === request?.id);
        const maximum = guard.bound - 1;
        const minimum = storedCounterMinimum(guard);
        if (
          !home ||
          home.bytes < 1 ||
          home.bytes > 2 ||
          maximum < 0 ||
          maximum >= 2 ** (home.bytes * 8)
        )
          continue;
        const onePage = Math.floor(minimum / 256) === Math.floor(maximum / 256);
        state.memory.set(home.address, {
          minimum: minimum % 256,
          maximum: onePage ? maximum % 256 : 255,
        });
        if (home.bytes === 2)
          state.memory.set(home.address + 1, {
            minimum: Math.floor(minimum / 256),
            maximum: Math.floor(maximum / 256),
          });
      }
      const guardedBytes = new Map(state.memory);
      const savedBinary = new Map<MachineInstruction, boolean>();
      // These entry bytes come from every authenticated caller setup, not from
      // a previous occupant of the physical parameter home. Calls still kill
      // them; only loop-counter premises are reinstated below.
      for (const borrow of borrows.get(fn.id)?.values() ?? []) {
        const ranges = alternatives(borrow.range);
        const low = joinStoredBytes(ranges.map((r) => exactStoredByte(r.start)));
        const high = joinStoredBytes(ranges.map((r) => exactStoredByte(r.start >> 8)));
        if (low && high) {
          state.memory.set(borrow.home, low);
          state.memory.set(borrow.home + 1, high);
        }
      }
      for (const instruction of block.instructions.slice(0, count)) {
        if (!charge(1)) return state;
        if (instruction.opcode === "php") savedBinary.set(instruction, state.binary);
        const destination = addresses(instruction, fn, state);
        const stored =
          instruction.opcode === "sta"
            ? state.a
            : instruction.opcode === "stx"
              ? state.x
              : instruction.opcode === "sty"
                ? state.y
                : undefined;
        const read = () => {
          if (instruction.memory.some((effect) => effect.kind === "read" && effect.volatile))
            return undefined;
          if (instruction.mode === "immediate" && instruction.operand?.kind === "immediate")
            return exactStoredByte(instruction.operand.value);
          if (
            instruction.mode === "immediate" &&
            instruction.operand?.kind === "label" &&
            instruction.operand.addressByte !== undefined
          ) {
            const operand = instruction.operand;
            const base = program.cycleData?.find(([id]) => id === operand.label)?.[1];
            if (base !== undefined) {
              const value = base + (operand.offset ?? 0);
              return exactStoredByte(operand.addressByte === "low" ? value : value >> 8);
            }
          }
          if (!destination) return undefined;
          const bytes: (StoredByteBounds | undefined)[] = [];
          for (const range of destination)
            for (let byte = range.start; byte < range.start + range.length; byte++) {
              if (!charge(1)) return undefined;
              bytes.push(prefixByte(byte, state));
            }
          return joinStoredBytes(bytes);
        };
        const updated = stepStoredByte(instruction, state, read, () => {
          const label = plainEntryLabel(instruction);
          const callee = label === undefined ? undefined : functions.get(label);
          // The whole-program decimal/status check already covers same-body
          // arithmetic blocks. Their private JSR is not an external entry.
          if (!callee && !fn.blocks.some((block) => block.label === label)) state.binary = false;
          return callee ? returnValue(callee) : undefined;
        });
        const restored = restores.get(instruction);
        if (restored) state.binary = savedBinary.get(restored) === true;
        if (["sta", "stx", "sty"].includes(instruction.opcode)) {
          if (destination?.length === 1 && destination[0]!.length === 1 && stored)
            state.memory.set(destination[0]!.start, stored);
          else state.memory.clear();
        } else if (
          instruction.mode !== "accumulator" &&
          ["inc", "dec", "asl", "lsr", "rol", "ror"].includes(instruction.opcode)
        ) {
          if (destination?.length === 1 && destination[0]!.length === 1) {
            const byte = destination[0]!.start;
            if (updated) state.memory.set(byte, updated);
            else state.memory.delete(byte);
          } else state.memory.clear();
        } else if (instruction.memory.some((effect) => effect.kind === "write"))
          state.memory.clear();
        if (instruction.opcode === "jsr")
          for (const [byte, bounds] of guardedBytes) state.memory.set(byte, bounds);
      }
      return state;
    };

    /**
     * Read the value at this exact emitted writer. Cycles through stored bytes
     * start unknown; a later explicit mask can bound them without assuming a
     * previous iteration's result. Unsupported writers remain unknown.
     */
    const writerValue = (writer: Writer): StoredByteBounds | undefined => {
      const instruction = writer.instruction;
      if (values.has(instruction)) return values.get(instruction);
      if (activeWriters.has(instruction)) return undefined;
      activeWriters.add(instruction);
      const state = prefix(writer.fn, writer.block, writer.index);
      const value =
        instruction.opcode === "sta"
          ? state.a
          : instruction.opcode === "stx"
            ? state.x
            : instruction.opcode === "sty"
              ? state.y
              : undefined;
      activeWriters.delete(instruction);
      values.set(instruction, value);
      return value;
    };

    /**
     * Join the actual A/X result at every emitted return. An entry value, a
     * missing predecessor fact or a recursive call cannot manufacture a result.
     */
    const returnValue = (
      fn: MachineFunction,
    ): { a?: StoredByteBounds; x?: StoredByteBounds } | undefined => {
      if (returns.has(fn)) return returns.get(fn);
      if (activeCalls.has(fn)) return undefined;
      activeCalls.add(fn);
      const result = storedReturnValue(program, fn, prefix, returnValue, charge);
      activeCalls.delete(fn);
      returns.set(fn, result);
      return result;
    };

    /** A local initializer is useful only before this exact physical read in this activation. */
    const readAt = (fn: MachineFunction, operation: SemanticOperation, byte: number) => {
      const values: (StoredByteBounds | undefined)[] = [];
      for (const block of fn.blocks)
        for (const [index, instruction] of block.instructions.entries()) {
          if (!charge(1)) return undefined;
          if (
            instruction.source !== operation.span ||
            !["lda", "ldx", "ldy"].includes(instruction.opcode) ||
            directAddress(program, instruction) !== byte
          )
            continue;
          if (instruction.memory.some((e) => e.kind === "read" && e.volatile)) return undefined;
          values.push(prefixByte(byte, prefix(fn, block, index)));
        }
      return values.length ? joinStoredBytes(values) : byteValue(byte);
    };

    /** Reuse the semantic ordinal walk; storage supplies inputs, not a second arithmetic solver. */
    const semanticBounds = (
      owner: SemanticFunction,
      fn: MachineFunction,
      loops: NonNullable<MachineProgram["cycleLoops"]>,
      minimums: Map<SemanticOperation, ReadonlyMap<string, bigint>>,
    ) => {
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
            maximum = storedPlaceMaximum(
              program,
              fn,
              borrows.get(fn.id) ?? new Map(),
              operation.place,
              literal,
              semanticTypeSize(operation.type),
              (byte) => readAt(fn, operation, byte),
            );
          else if (operation.kind === "call") {
            const actual = program.functions.filter(
              (body) => body.sourceFunction === operation.callee,
            );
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
        new Set(
          program.cycleSource!.semantic.globals.map((global) => bindingIdentityKey(global.id)),
        ),
        literal,
        (value) => bounds.get(value) ?? ordinary(value),
        () => true,
        (operation, upperBound) => {
          if (
            operation.kind !== "store" ||
            !operation.place.path.some((part) => part.kind === "index")
          )
            return;
          const minimum = storedOrdinalMinimumResolver(
            definitions,
            literal,
            upperBound,
            loops,
            charge,
          );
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
      const bounds = semanticBounds(owner, writer.fn, loops, minimums).get(operation);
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
        const state = prefix(writer.fn, writer.block, writer.index, loops);
        const actual = addresses(writer.instruction, writer.fn, state);
        const length = proof.end - proof.start + 1;
        // The source walk only proposes a numeric range. Its actual load,
        // arithmetic and address bytes must independently fit that same range;
        // unchanged source labels cannot hide a changed emitted producer.
        if (
          actual?.length &&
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

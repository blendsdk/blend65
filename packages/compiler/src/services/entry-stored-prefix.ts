import { directCallSites, plainEntryLabel } from "../machine/call-site-facts.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { SemanticOperation } from "../semantic/operations.js";
import type { ExternalStoredWrites } from "./entry-firmware-writes.js";
import { externalStoredByte } from "./entry-firmware-writes.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { loopRamVisible } from "./entry-loop-state.js";
import { bodyStorageRequest, possiblyAsynchronous } from "./entry-storage-requests.js";
import { exactStoredByte, joinStoredBytes, stepStoredByte } from "./entry-stored-byte-state.js";
import type { StoredByteBounds, StoredByteState } from "./entry-stored-byte-state.js";
import { storedCallWrites, storedRangesCover } from "./entry-stored-calls.js";
import type { BorrowContext } from "./entry-stored-contexts.js";
import type { StoredQuery } from "./entry-stored-cycles.js";
import {
  storedEnteredOnlyByCalls,
  storedLenderOf,
  storedLendsContext,
} from "./entry-stored-entry.js";
import { storedReturnValue } from "./entry-stored-returns.js";
import type { StoredReturnValue } from "./entry-stored-returns.js";
import {
  storedAlternatives as alternatives,
  storedDirectAddress as directAddress,
  storedOwnedByte,
} from "./entry-stored-writers.js";
import type { StoredWriter } from "./entry-stored-writers.js";

/** Facts fixed for one round of the joint writer closure. */
export interface StoredRound {
  /** Final placed program. */
  readonly program: MachineProgram;
  /** Authenticated incoming slots of every body. */
  readonly borrows: ReadonlyMap<string, ReadonlyMap<number, LoopBorrow>>;
  /** Complete emitted writer inventory. */
  readonly writers: readonly StoredWriter[];
  /** Writer footprints under this round's destination hypotheses; undefined is unknown. */
  readonly footprints: ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined>;
  /** Firmware and other external writes reached by the program. */
  readonly external: ExternalStoredWrites;
  /** Status restores paired with the save they undo. */
  readonly restores: ReadonlyMap<MachineInstruction, MachineInstruction>;
  /** Whether every entry runs with decimal mode clear. */
  readonly binary: boolean;
  /** Callable bodies by entry label. */
  readonly functions: ReadonlyMap<string, MachineFunction>;
  /** Selected memory mapping, when the profile switches banks. */
  readonly mapping?: number;
  /** Shared finite proof-work budget. */
  readonly charge: (amount: number) => boolean;
  /** Memoised query scope shared with the caller, so cycle cuts stay provisional. */
  readonly query: StoredQuery;
  /** Whole-program value of one byte from its initial image and every writer. */
  readonly byteValue: (byte: number) => StoredByteBounds | undefined;
}

/** Instruction-level value evaluation for one round. */
export interface StoredPrefix {
  /** State after the first `count` instructions of a block, from the body's own entry facts. */
  readonly prefix: (
    fn: MachineFunction,
    block: MachineBlock,
    count: number,
    guards?: NonNullable<MachineProgram["cycleLoops"]>,
    context?: BorrowContext,
  ) => StoredByteState;
  /** One byte's value in a prefix state, joined with every asynchronous writer. */
  readonly prefixByte: (byte: number, state: StoredByteState) => StoredByteBounds | undefined;
  /** Actual effective addresses of one instruction in a prefix state. */
  readonly addresses: (
    instruction: MachineInstruction,
    fn: MachineFunction,
    state: StoredByteState,
    context?: BorrowContext,
  ) => readonly LoopWriteRange[] | undefined;
  /** The stored value at one exact emitted writer. */
  readonly writerValue: (writer: StoredWriter) => StoredByteBounds | undefined;
  /** Joined A/X result of one body. */
  readonly returnValue: (fn: MachineFunction) => StoredReturnValue | undefined;
  /** One byte's value at a load's own emitted reads. */
  readonly readAt: (
    fn: MachineFunction,
    operation: SemanticOperation,
    byte: number,
  ) => StoredByteBounds | undefined;
}

/**
 * Build the instruction-level evaluator for one closure round.
 *
 * Every recursive fact goes through the round's query scope. Entry values of lent
 * objects come from the actual state before every call into the body, and end at
 * the first write the walk cannot pin to one byte.
 *
 * @param round Facts fixed for this round.
 * @returns The evaluator; its functions call each other and `round.byteValue`.
 * @example const { prefix, prefixByte } = storedPrefixEvaluator(round);
 */
export function storedPrefixEvaluator(round: StoredRound): StoredPrefix {
  const { program, borrows, writers, footprints, external, restores, functions, charge, query } =
    round;
  const values = new Map<MachineInstruction, StoredByteBounds | undefined>();
  const returns = new Map<MachineFunction, StoredReturnValue | undefined>();
  const incoming = new Map<string, StoredByteBounds | undefined>();
  const calls = new Map<MachineFunction, readonly LoopWriteRange[] | undefined>();

  /**
   * An earlier store in this block is not a last-writer guarantee against an
   * interrupt. Include every asynchronous writer even for local prefix facts.
   * Hardware registers never acquire a readback value from a preceding write.
   */
  const prefixByte = (byte: number, state: StoredByteState): StoredByteBounds | undefined => {
    if (
      externalStoredByte(external, byte) ||
      !storedOwnedByte(program, byte) ||
      !loopRamVisible(byte, round.mapping) ||
      byte < 2 ||
      byte >= 65536
    )
      return undefined;
    const local =
      state.memory.get(byte) ??
      (state.entry && !storedRangesCover(state.entry.killed, byte)
        ? incomingByte(state.entry.fn, byte, state.entry.context)
        : undefined);
    if (!local) return round.byteValue(byte);
    const joined: (StoredByteBounds | undefined)[] = [local];
    for (const writer of writers) {
      if (!charge(1)) return undefined;
      if (!possiblyAsynchronous(program, writer.fn)) continue;
      const ranges = footprints.get(writer.instruction);
      if (!ranges) return undefined;
      if (ranges.some((range) => byte >= range.start && byte < range.start + range.length))
        joined.push(writerValue(writer));
    }
    return joinStoredBytes(joined);
  };

  /**
   * Recover actual effective addresses; an object extent never bounds an unknown index.
   * A borrow context selects one lent object per incoming slot.
   */
  const addresses = (
    instruction: MachineInstruction,
    fn: MachineFunction,
    state: StoredByteState,
    context?: BorrowContext,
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
      return [{ start: direct + indexed.minimum, length: indexed.maximum - indexed.minimum + 1 }];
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
    const selected = context?.get(borrow.home);
    const starts =
      selected === undefined ? alternatives(borrow.range).map((r) => r.start) : [selected];
    return starts.map((start) => ({
      start: start + state.y!.minimum,
      length: state.y!.maximum - state.y!.minimum + 1,
    }));
  };

  /** Loop-counter premises travel as conditional inputs, not as assumed trip counts. */
  const guardBytes = (
    fn: MachineFunction,
    guards: NonNullable<MachineProgram["cycleLoops"]>,
    state: StoredByteState,
  ): boolean => {
    for (const guard of guards) {
      if (guard.bodyDomain === null) continue;
      if (!charge((program.certifiedStorage?.length ?? 0) + 1)) return false;
      const request = bodyStorageRequest(program, fn, guard.counter);
      const home = program.cycleStorage?.homes.find((home) => home.requestId === request?.id);
      const { minimum, maximum } = guard.bodyDomain;
      if (
        !home ||
        home.bytes < 1 ||
        home.bytes > 2 ||
        !Number.isSafeInteger(minimum) ||
        !Number.isSafeInteger(maximum) ||
        minimum < 0 ||
        maximum < minimum ||
        maximum >= 2 ** (home.bytes * 8)
      )
        continue;
      const onePage = Math.floor(minimum / 256) === Math.floor(maximum / 256);
      state.memory.set(home.address, {
        // Independent byte intervals lose low-byte correlation across pages.
        minimum: onePage ? minimum % 256 : 0,
        maximum: onePage ? maximum % 256 : 255,
      });
      if (home.bytes === 2)
        state.memory.set(home.address + 1, {
          minimum: Math.floor(minimum / 256),
          maximum: Math.floor(maximum / 256),
        });
    }
    return true;
  };

  /** Re-evaluate the exact physical prefix; cached source expressions cannot hide opcode changes. */
  const prefix = (
    fn: MachineFunction,
    block: MachineBlock,
    count: number,
    guards: NonNullable<MachineProgram["cycleLoops"]> = [],
    context?: BorrowContext,
  ): StoredByteState => {
    const state: StoredByteState = {
      a: undefined,
      x: undefined,
      y: undefined,
      carry: undefined,
      binary: round.binary && !external.hasCalls,
      memory: new Map(),
    };
    // The same loop facts travel on the destination proof and must pass the final
    // placed header/counter/noninterference closure before any envelope is retained.
    if (!guardBytes(fn, guards, state)) return state;
    const guardedBytes = new Map(state.memory);
    const savedBinary = new Map<MachineInstruction, boolean>();
    // These entry bytes come from every authenticated caller setup, not from
    // a previous occupant of the physical parameter home. Calls still kill
    // them; only loop-counter premises are reinstated below.
    for (const borrow of borrows.get(fn.id)?.values() ?? []) {
      const selected = context?.get(borrow.home);
      const starts =
        selected === undefined ? alternatives(borrow.range).map((r) => r.start) : [selected];
      const low = joinStoredBytes(starts.map((start) => exactStoredByte(start)));
      const high = joinStoredBytes(starts.map((start) => exactStoredByte(start >> 8)));
      if (low && high) {
        state.memory.set(borrow.home, low);
        state.memory.set(borrow.home + 1, high);
      }
    }
    // Lent objects keep the values their callers stored until this entry block
    // performs an unknown write; the callers' joined facts supply them lazily.
    if (block === fn.blocks[0] && storedEnteredOnlyByCalls(program, fn) && borrows.get(fn.id)?.size)
      state.entry = { fn, killed: [], ...(context === undefined ? {} : { context }) };
    for (const instruction of block.instructions.slice(0, count)) {
      if (!charge(1)) return state;
      if (instruction.opcode === "php") savedBinary.set(instruction, state.binary);
      const destination = addresses(instruction, fn, state, context);
      const beforeCall = instruction.opcode === "jsr" ? new Map(state.memory) : undefined;
      const stored =
        instruction.opcode === "sta"
          ? state.a
          : instruction.opcode === "stx"
            ? state.x
            : instruction.opcode === "sty"
              ? state.y
              : undefined;
      const updated = stepStoredByte(
        instruction,
        state,
        () => readValue(instruction, destination, state),
        () => {
          const label = plainEntryLabel(instruction);
          const callee = label === undefined ? undefined : functions.get(label);
          // The whole-program decimal/status check already covers same-body
          // arithmetic blocks. Their private JSR is not an external entry.
          if (!callee && !fn.blocks.some((block) => block.label === label)) state.binary = false;
          return callee ? returnValue(callee) : undefined;
        },
      );
      const restored = restores.get(instruction);
      if (restored) state.binary = savedBinary.get(restored) === true;
      if (beforeCall) {
        // A call keeps every byte its reached writers cannot touch.
        const written = callWrites(instruction);
        if (written) {
          for (const [byte, bounds] of beforeCall)
            if (!storedRangesCover(written, byte)) state.memory.set(byte, bounds);
          state.entry?.killed.push(...written);
        } else state.entry = undefined;
        for (const [byte, bounds] of guardedBytes) state.memory.set(byte, bounds);
      } else if (["sta", "stx", "sty"].includes(instruction.opcode)) {
        if (destination?.length === 1 && destination[0]!.length === 1 && stored)
          state.memory.set(destination[0]!.start, stored);
        else forget(state);
      } else if (
        instruction.mode !== "accumulator" &&
        ["inc", "dec", "asl", "lsr", "rol", "ror"].includes(instruction.opcode)
      ) {
        if (destination?.length === 1 && destination[0]!.length === 1) {
          const byte = destination[0]!.start;
          if (updated) state.memory.set(byte, updated);
          else {
            state.memory.delete(byte);
            state.entry?.killed.push({ start: byte, length: 1 });
          }
        } else forget(state);
      } else if (instruction.memory.some((effect) => effect.kind === "write")) forget(state);
    }
    return state;
  };

  /** The value an instruction reads: an immediate, an address byte or its memory operand. */
  const readValue = (
    instruction: MachineInstruction,
    destination: readonly LoopWriteRange[] | undefined,
    state: StoredByteState,
  ): StoredByteBounds | undefined => {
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

  /** An unknown write may have replaced any byte, including entry values. */
  const forget = (state: StoredByteState): void => {
    state.memory.clear();
    state.entry = undefined;
  };

  /** Summarise one direct call's reached writers, once per callee and round. */
  const callWrites = (instruction: MachineInstruction): readonly LoopWriteRange[] | undefined => {
    const label = plainEntryLabel(instruction);
    const callee = label === undefined ? undefined : functions.get(label);
    if (!callee) return undefined;
    if (!calls.has(callee))
      calls.set(callee, storedCallWrites(program, callee, footprints, charge));
    return calls.get(callee);
  };

  /**
   * The value a lent object's byte holds when this body is entered: the join of
   * the actual value before every direct call or tail transfer into it. Any
   * opaque entry route leaves it unknown. With a borrow context, a call site
   * whose slot cannot hold the selected object cannot start that activation.
   */
  const incomingByte = (
    fn: MachineFunction,
    byte: number,
    context?: BorrowContext,
  ): StoredByteBounds | undefined => {
    const lent = [...(borrows.get(fn.id)?.values() ?? [])].some((borrow) =>
      storedRangesCover(alternatives(borrow.range), byte),
    );
    if (!lent) return undefined;
    const key = `${fn.id}\u0000${byte}\u0000${[...(context ?? [])].join(";")}`;
    return query(incoming, key, () => {
      const sites = directCallSites([program.startup, ...program.functions], fn, () => true);
      if (!sites || !charge(sites.length)) return undefined;
      const joined: (StoredByteBounds | undefined)[] = [];
      for (const site of sites) {
        if (context && !storedLendsContext(borrows, fn, site.block, site.index, context)) continue;
        joined.push(prefixByte(byte, prefix(site.caller, site.block, site.index)));
      }
      return joinStoredBytes(joined);
    });
  };

  /**
   * Read the value at this exact emitted writer. Cycles through stored bytes
   * start unknown; a later explicit mask can bound them without assuming a
   * previous iteration's result. Unsupported writers remain unknown.
   */
  const writerValue = (writer: StoredWriter): StoredByteBounds | undefined => {
    const instruction = writer.instruction;
    return query(values, instruction, () => {
      const state = prefix(writer.fn, writer.block, writer.index);
      return instruction.opcode === "sta"
        ? state.a
        : instruction.opcode === "stx"
          ? state.x
          : instruction.opcode === "sty"
            ? state.y
            : undefined;
    });
  };

  /**
   * Join the actual A/X result at every emitted return. An entry value, a
   * missing predecessor fact or a recursive call cannot manufacture a result.
   */
  const returnValue = (fn: MachineFunction): StoredReturnValue | undefined =>
    query(returns, fn, () => storedReturnValue(program, fn, prefix, returnValue, charge));

  /** A local initializer is useful only before this exact physical read in this activation. */
  const readAt = (
    fn: MachineFunction,
    operation: SemanticOperation,
    byte: number,
  ): StoredByteBounds | undefined => {
    const joined: (StoredByteBounds | undefined)[] = [];
    for (const block of fn.blocks)
      for (const [index, instruction] of block.instructions.entries()) {
        if (!charge(1)) return undefined;
        if (
          instruction.source !== operation.span ||
          !["lda", "ldx", "ldy"].includes(instruction.opcode)
        )
          continue;
        let state: StoredByteState | undefined;
        if (directAddress(program, instruction) !== byte) {
          // A read through a lent pointer counts only where it can reach this byte.
          if (instruction.mode !== "indirect-indexed-y") continue;
          state = prefix(fn, block, index, [], storedLenderOf(borrows, fn, byte));
          const reached = addresses(instruction, fn, state);
          if (!reached || !storedRangesCover(reached, byte)) continue;
        }
        if (instruction.memory.some((e) => e.kind === "read" && e.volatile)) return undefined;
        joined.push(prefixByte(byte, state ?? prefix(fn, block, index)));
      }
    return joined.length ? joinStoredBytes(joined) : round.byteValue(byte);
  };

  return { prefix, prefixByte, addresses, writerValue, returnValue, readAt };
}

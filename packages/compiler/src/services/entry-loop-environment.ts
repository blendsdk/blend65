import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import {
  interruptWriteAddresses,
  interruptWriteTouches,
} from "../semantic/interrupt-address-facts.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { placedWriteDisjoint } from "./entry-loop-memory.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";

/** Firmware and CPU vector bytes whose opaque replacement can introduce a writer. */
export const LOOP_INTERRUPT_VECTORS = Object.freeze([
  { start: 0x0314, length: 2 },
  { start: 0x0318, length: 2 },
  { start: 0xfffa, length: 6 },
]);

/** Only the three processor-port pins that select the stock C64 CPU map matter here. */
interface PortBits {
  /** Values for the bits marked known. */
  readonly value: number;
  /** Bit mask of facts proved by actual instructions. */
  readonly known: number;
}

/** Unknown incoming pins are never replaced with a reset or SYS-entry assumption. */
const UNKNOWN_BITS: PortBits = Object.freeze({ value: 0, known: 0 });

/** Block-local register facts plus the processor port's direction and output latch. */
interface PortState {
  a: PortBits;
  x: PortBits;
  y: PortBits;
  direction: PortBits;
  latch: PortBits;
}

/** Do not infer input-pin levels from the output latch. All three must be driven. */
function mapping(state: PortState): number | undefined {
  return (state.direction.value & state.direction.known & state.latch.known) === 7
    ? state.latch.value & 7
    : undefined;
}

/** Track low-bit constants through the startup's explicit AND/ORA and transfers. */
function portInstruction(i: MachineInstruction, state: PortState): void {
  const operand = i.operand;
  const immediate =
    i.mode === "immediate" &&
    operand?.kind === "immediate" &&
    Number.isInteger(operand.value) &&
    operand.value >= 0 &&
    operand.value <= 255
      ? operand.value & 7
      : undefined;
  const direct =
    (i.mode === "absolute" || i.mode === "zero-page") && operand?.kind === "absolute"
      ? operand.value
      : undefined;
  let result: PortBits | undefined;
  if (["lda", "ldx", "ldy"].includes(i.opcode)) {
    result =
      immediate !== undefined
        ? { value: immediate, known: 7 }
        : direct === 0
          ? state.direction
          : direct === 1 && (state.direction.known & state.direction.value) === 7
            ? state.latch
            : UNKNOWN_BITS;
  } else if (immediate !== undefined) {
    const a = state.a;
    if (i.opcode === "and")
      result = { value: a.value & immediate, known: a.known | (7 ^ immediate) };
    if (i.opcode === "ora") result = { value: a.value | immediate, known: a.known | immediate };
    if (i.opcode === "eor") result = { value: a.value ^ immediate, known: a.known };
  }
  const transfer =
    i.opcode === "tax"
      ? (["a", "x"] as const)
      : i.opcode === "tay"
        ? (["a", "y"] as const)
        : i.opcode === "txa"
          ? (["x", "a"] as const)
          : i.opcode === "tya"
            ? (["y", "a"] as const)
            : undefined;
  const transferred = transfer && state[transfer[0]];
  const stored =
    i.opcode === "sta"
      ? state.a
      : i.opcode === "stx"
        ? state.x
        : i.opcode === "sty"
          ? state.y
          : undefined;
  for (const register of i.defines.registers)
    if (register === "a" || register === "x" || register === "y") state[register] = UNKNOWN_BITS;
  if (result) state[i.opcode === "ldx" ? "x" : i.opcode === "ldy" ? "y" : "a"] = result;
  if (transfer && transferred) state[transfer[1]] = transferred;
  const writes =
    i.memory.some((effect) => effect.kind === "write") ||
    ["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode);
  if (writes && direct === 0) state.direction = stored ?? UNKNOWN_BITS;
  if (writes && direct === 1) state.latch = stored ?? UNKNOWN_BITS;
}

/**
 * Prove one mapping from real startup through every possible application writer.
 * Register facts are block-local, so uncertain joins or pointer writes fail closed.
 * Omitted loop bodies receive their stronger placed-object/port proof separately.
 * Return restoration is excluded only when unreachable from the startup entry
 * without first leaving startup for the application.
 */
export function loopMemoryMapping(
  program: MachineProgram,
  body: ReadonlySet<string>,
  charge: (amount: number) => boolean,
  objectWrites?: ReadonlyMap<MachineInstruction, LoopWriteRange>,
): number | undefined {
  const first = program.startup.blocks[0];
  if (!first) return undefined;
  const initial: PortState = {
    a: UNKNOWN_BITS,
    x: UNKNOWN_BITS,
    y: UNKNOWN_BITS,
    direction: UNKNOWN_BITS,
    latch: UNKNOWN_BITS,
  };
  let established: number | undefined;
  for (const i of first.instructions) {
    if (!charge(1)) return undefined;
    if (i.opcode === "jsr" && mapping(initial) === undefined) return undefined;
    if (
      !placedWriteDisjoint(i, 0, 2, program, objectWrites) &&
      !(
        i.operand?.kind === "absolute" &&
        i.operand.value <= 1 &&
        (i.mode === "absolute" || i.mode === "zero-page")
      )
    )
      return undefined;
    portInstruction(i, initial);
    if (i.opcode === "jsr") initial.a = initial.x = initial.y = UNKNOWN_BITS;
    const pins = mapping(initial);
    if (established !== undefined && pins !== established) return undefined;
    established = pins;
  }
  if (established === undefined) return undefined;
  const byLabel = new Map(program.startup.blocks.map((block) => [block.label, block]));
  const startup = new Set([first.label]);
  const pending = [first.label];
  for (let at = 0; at < pending.length; at++) {
    if (!charge(1)) return undefined;
    const end = byLabel.get(pending[at]!)!.terminator;
    const targets =
      end.kind === "branch"
        ? [end.target, end.fallthrough]
        : end.kind === "long-branch"
          ? [end.fallthrough, end.jump.target]
          : "target" in end
            ? [end.target]
            : [];
    for (const label of targets)
      if (byLabel.has(label) && !startup.has(label)) {
        startup.add(label);
        pending.push(label);
      }
  }
  for (const fn of [program.startup, ...program.functions]) {
    for (const block of fn.blocks) {
      if (!charge(1)) return undefined;
      if (fn === program.startup && !startup.has(block.label)) {
        if (!charge(block.instructions.length)) return undefined;
        const end = block.terminator;
        const targets =
          end.kind === "branch"
            ? [end.target, end.fallthrough]
            : end.kind === "long-branch"
              ? [end.fallthrough, end.jump.target]
              : "target" in end
                ? [end.target]
                : [];
        // A return-only restoration cannot reach another loop invocation.
        // A call or an outgoing application edge would need a new mapping proof.
        if (
          block.instructions.some((i) => i.opcode === "jsr") ||
          targets.some((label) => !byLabel.has(label))
        )
          return undefined;
        continue;
      }
      if (body.has(block.label) || block === first) continue;
      const state: PortState = {
        a: UNKNOWN_BITS,
        x: UNKNOWN_BITS,
        y: UNKNOWN_BITS,
        direction: { known: 7, value: 7 },
        latch: { known: 7, value: established },
      };
      for (const i of block.instructions) {
        if (!charge(1)) return undefined;
        const disjoint = placedWriteDisjoint(i, 0, 2, program, objectWrites);
        if (
          !disjoint &&
          !(
            i.operand?.kind === "absolute" &&
            i.operand.value <= 1 &&
            (i.mode === "absolute" || i.mode === "zero-page")
          )
        )
          return undefined;
        portInstruction(i, state);
        if (!disjoint && mapping(state) !== established) return undefined;
        if (i.opcode === "jsr") state.a = state.x = state.y = UNKNOWN_BITS;
      }
    }
  }
  return established;
}

/** Instruction fetches must observe the placed RAM, not an overlapping ROM or I/O bank. */
export function loopCodeVisible(start: number, length: number, pins: number | undefined): boolean {
  const overlaps = (low: number, high: number) => start < high && start + length > low;
  if (pins === undefined) return !overlaps(0xa000, 0xc000) && !overlaps(0xd000, 0x10000);
  return !(
    ((pins & 3) === 3 && overlaps(0xa000, 0xc000)) ||
    ((pins & 3) !== 0 && overlaps(0xd000, 0xe000)) ||
    ((pins & 2) !== 0 && overlaps(0xe000, 0x10000))
  );
}

/**
 * Reuse closed roots, effects and address ownership, rather than equating
 * "no generated route" with "no interrupt writer". Raw vector publication and
 * calls with unproved external effects cannot authenticate a carried counter.
 */
export function closedLoopInterrupts(
  source: WholeProgram,
  machine: MachineProgram,
  charge: (amount: number) => boolean,
): boolean {
  if (asynchronousWritersPossible(source)) return false;
  const vectors = new Set(
    LOOP_INTERRUPT_VECTORS.flatMap(({ start, length }) =>
      Array.from({ length }, (_, offset) => BigInt(start + offset)),
    ),
  );
  const semantic = source.semanticBeforeProjection ?? source.semantic;
  const clobbers = { irq: new Set<string>(), nmi: new Set<string>() };
  const effects = new Map(
    source.effects.map((effect) => [bindingIdentityKey(effect.function), effect] as const),
  );
  const main = source.roots.find((root) => root.kind === "main");
  const bodies = [
    ...semantic.functions.filter((fn) =>
      source.reachableFunctions.some((id) => bindingIdentityKey(id) === bindingIdentityKey(fn.id)),
    ),
    ...semantic.globals
      .filter((global) => global.blocks.length > 0)
      .map((global) => ({ ...global, entry: global.blocks[0]!.id })),
  ];
  for (const fn of bodies) {
    if (!charge(1 + fn.blocks.reduce((n, block) => n + 1 + block.operations.length, 0)))
      return false;
    if (fn.entry === null) {
      if (effects.get(bindingIdentityKey(fn.id))?.opaque !== false) return false;
      continue;
    }
    const operations = fn.blocks.reduce((n, block) => n + block.operations.length, 0);
    if (!fn.blocks.some((block) => block.operations.some((op) => op.kind === "memory-write")))
      continue;
    // At a join, each value can only lose its fact and each depth can become
    // unknown once. Reserve that finite upper bound before the shared dataflow
    // helper, which has no per-instruction budget interface.
    if (!charge((1 + fn.blocks.length + operations) * (operations + semantic.globals.length + 3)))
      return false;
    const addresses = interruptWriteAddresses(
      semantic,
      fn.entry,
      fn.blocks,
      main?.kind === "main" && bindingIdentityKey(main.function) === bindingIdentityKey(fn.id),
      clobbers,
      machine.storageProfile,
      source.indirectTargets,
    );
    for (const block of fn.blocks)
      for (const op of block.operations) {
        if (
          op.kind === "memory-write" &&
          interruptWriteTouches(op, addresses.get(op), vectors, true)
        )
          return false;
      }
  }
  const entries = new Set(machine.functions.flatMap((fn) => [fn.id, fn.blocks[0]?.label]));
  for (const fn of [machine.startup, ...machine.functions])
    for (const block of fn.blocks) {
      for (const i of block.instructions) {
        if (!charge(1)) return false;
        if (
          i.opcode === "jsr" &&
          !(i.operand?.kind === "label" && !i.operand.offset && entries.has(i.operand.label))
        )
          return false;
        // A machine-level write also needs proof when its source operation was
        // projected or inlined. An indirect body store has its object proof in
        // the body checker; an indirect write elsewhere cannot pass code closure.
        if (
          LOOP_INTERRUPT_VECTORS.some(
            ({ start, length }) =>
              !placedWriteDisjoint(i, start, length, machine) && i.mode !== "indirect-indexed-y",
          )
        )
          return false;
      }
    }
  return true;
}

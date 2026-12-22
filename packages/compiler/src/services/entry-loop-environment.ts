import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { placedWriteDisjoint } from "./entry-loop-memory.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { cycleRawWriteAddress } from "./entry-write-address.js";
import { interruptPublicationWrites } from "../machine/interrupt-publication-proofs.js";
import type { InterruptPublicationWrites } from "../machine/interrupt-publication-proofs.js";
import { selectTargetProfile } from "../target/profile.js";
import { C64_BASIC_FIRMWARE_ENTRY, C64_FIRMWARE_EFFECTS } from "../target/c64-firmware-effects.js";
import type { C64FirmwareEffect } from "../target/c64-firmware-effects.js";
import { firmwareRoutingIntact } from "./entry-firmware-routing.js";
import { storedWriterFootprints, storedWriters } from "./entry-stored-writers.js";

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

/** Every requested pin must be a known driven output, not an assumed input level. */
function mapping(state: PortState, mask: number): number | undefined {
  return (state.direction.value & state.direction.known & state.latch.known & mask) === mask
    ? state.latch.value & mask
    : undefined;
}

/** Track low-bit constants through the startup's explicit AND/ORA and transfers. */
function portInstruction(i: MachineInstruction, state: PortState, mask: number): void {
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
          : direct === 1 && (state.direction.known & state.direction.value & mask) === mask
            ? {
                value: state.latch.value,
                known: state.latch.known & state.direction.known & state.direction.value,
              }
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
 * @param portDisjoint Optional instruction-identity proof used during address closure;
 * the ordinary caller retains complete placed-object checking by default.
 * @param mask Banking pins whose driven values must remain equal; the default proves all three.
 * @param onEstablished Observe the exact startup store first proving the requested pins.
 * This observation is provisional until the complete mapping query succeeds.
 */
export function loopMemoryMapping(
  program: MachineProgram,
  body: ReadonlySet<string>,
  charge: (amount: number) => boolean,
  objectWrites?: ReadonlyMap<MachineInstruction, LoopWriteRange>,
  portDisjoint = (i: MachineInstruction) => placedWriteDisjoint(i, 0, 2, program, objectWrites),
  mask = 7,
  onEstablished?: (instruction: MachineInstruction, index: number) => void,
): number | undefined {
  if (!Number.isInteger(mask) || mask < 1 || mask > 7) return undefined;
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
  for (const [index, i] of first.instructions.entries()) {
    if (!charge(1)) return undefined;
    if (i.opcode === "jsr" && mapping(initial, mask) === undefined) return undefined;
    if (
      !portDisjoint(i) &&
      !(
        i.operand?.kind === "absolute" &&
        i.operand.value <= 1 &&
        (i.mode === "absolute" || i.mode === "zero-page")
      )
    )
      return undefined;
    portInstruction(i, initial, mask);
    if (i.opcode === "jsr") initial.a = initial.x = initial.y = UNKNOWN_BITS;
    const pins = mapping(initial, mask);
    if (established !== undefined && pins !== established) return undefined;
    if (established === undefined && pins !== undefined && onEstablished) {
      if (
        !["sta", "stx", "sty"].includes(i.opcode) ||
        (i.mode !== "absolute" && i.mode !== "zero-page") ||
        i.operand?.kind !== "absolute" ||
        (i.operand.value !== 0 && i.operand.value !== 1)
      )
        return undefined;
      onEstablished(i, index);
    }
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
        direction: { known: mask, value: mask },
        latch: { known: mask, value: established },
      };
      for (const i of block.instructions) {
        if (!charge(1)) return undefined;
        const disjoint = portDisjoint(i);
        if (
          !disjoint &&
          !(
            i.operand?.kind === "absolute" &&
            i.operand.value <= 1 &&
            (i.mode === "absolute" || i.mode === "zero-page")
          )
        )
          return undefined;
        portInstruction(i, state, mask);
        if (!disjoint && mapping(state, mask) !== established) return undefined;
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
 * "no generated route" with "no interrupt writer". Bounded vector publication and
 * calls with unproved external effects cannot authenticate a carried counter.
 */
export function closedLoopInterrupts(
  source: WholeProgram,
  machine: MachineProgram,
  charge: (amount: number) => boolean,
  objectWrites?: ReadonlyMap<MachineInstruction, LoopWriteRange>,
): boolean {
  if (asynchronousWritersPossible(source)) return false;
  const publications = interruptPublicationWrites(machine, charge);
  return (
    interruptEnvironmentClosed(source, machine, charge, objectWrites, publications) &&
    interruptWritersClosed(source, machine, charge, objectWrites, publications)
  );
}

/**
 * Close interrupt routes for encoded-code stability, not arbitrary carried data.
 * Generated handlers are already included in the caller's whole-code write check.
 * Accept only complete producer-authenticated vector transactions and protect
 * their saved links; every other vector replacement or external call refuses.
 * Unchanged firmware remains the selected platform contract, not a reset guess.
 * @returns Whether every newly reachable interrupt route stays within checked code or firmware.
 * @example const safe = codeInterruptsClosed(source, placed, charge, writes, pins);
 */
export function codeInterruptsClosed(
  source: WholeProgram | undefined,
  machine: MachineProgram,
  charge: (amount: number) => boolean,
  objectWrites: ReadonlyMap<MachineInstruction, LoopWriteRange>,
  mapping: number | undefined,
): boolean {
  const publications = interruptPublicationWrites(machine, charge);
  if (!interruptEnvironmentClosed(source, machine, charge, objectWrites, publications))
    return false;
  for (const link of publications.links)
    if (!charge(1) || !loopCodeVisible(link.start, link.length, mapping)) return false;
  return interruptWritersClosed(source, machine, charge, objectWrites, publications);
}

/**
 * Close the selected interrupt environment before either writer proof may succeed.
 * Cooperative firmware needs visible ROM and intact routing state. Takeover instead
 * needs intact stock firmware before activation, both compiler-published RAM
 * vectors and HIRAM remaining clear afterwards. A wholly bare instruction graph
 * selects no platform: only its ordinary code, vector, stack and fetch checks apply.
 * Any platform/source metadata opts into the complete environment obligation.
 */
function interruptEnvironmentClosed(
  source: WholeProgram | undefined,
  machine: MachineProgram,
  charge: (amount: number) => boolean,
  objectWrites: ReadonlyMap<MachineInstruction, LoopWriteRange> | undefined,
  publications: InterruptPublicationWrites,
): boolean {
  if (
    machine.cycleSource === undefined &&
    machine.storageProfileId === undefined &&
    machine.storageProfile === undefined
  )
    return true;
  if (
    machine.cycleSource === undefined ||
    machine.storageProfileId === undefined ||
    machine.storageProfile === undefined
  )
    return false;
  const selected = selectTargetProfile(machine.storageProfileId ?? "");
  if (selected.kind !== "complete") return false;
  const profile = selected.profile;
  let activation: number | undefined;
  const pins = loopMemoryMapping(
    machine,
    new Set(),
    charge,
    objectWrites,
    undefined,
    2,
    (_instruction, index) => {
      activation = index;
    },
  );
  if (profile.machine.ownership === "takeover") {
    if (
      pins !== 0 ||
      !publications.startupVectors.has(profile.machine.rawNmiVector) ||
      !publications.startupVectors.has(profile.machine.rawIrqVector) ||
      activation === undefined
    )
      return false;
    const first = machine.startup.blocks[0];
    if (!first) return false;
    const writers = storedWriters(machine, charge);
    if (!writers) return false;
    const activationIndex = activation;
    const prefix = writers.filter(
      (writer) =>
        writer.fn === machine.startup && writer.block === first && writer.index <= activationIndex,
    );
    const footprints = storedWriterFootprints(machine, prefix, objectWrites ?? new Map(), charge);
    if (!footprints) return false;
    // Both ownership modes enter from stock BASIC. Raw ownership starts only
    // after the proved port store, not when the loaded image first reaches RAM.
    const entry = profile.firmwareEntryState ?? C64_BASIC_FIRMWARE_ENTRY;
    const effects: C64FirmwareEffect[] = [];
    for (const route of [entry.irq, entry.nmi]) {
      const effect = C64_FIRMWARE_EFFECTS.find((effect) => effect.address === route.serviceAddress);
      if (!effect || effect.unrestricted) return false;
      effects.push(effect);
    }
    return firmwareRoutingIntact(
      machine,
      effects,
      prefix,
      footprints,
      charge,
      () => false,
      false,
      true,
    );
  }
  if (pins !== 2) return false;
  const entry = profile.firmwareEntryState;
  const arrivals = source?.interruptContextAnalysis?.stockFirmware;
  if (!entry || !arrivals) return false;
  const writers = storedWriters(machine, charge);
  if (!writers) return false;
  const footprints = storedWriterFootprints(machine, writers, objectWrites ?? new Map(), charge);
  if (!footprints) return false;
  const effects: C64FirmwareEffect[] = [];
  for (const domain of ["irq", "nmi"] as const) {
    if (!arrivals[domain]) continue;
    const effect = profile.firmwareEffects.find(
      (effect) => effect.address === entry[domain].serviceAddress,
    );
    if (!effect || effect.unrestricted) return false;
    effects.push(effect);
  }
  return firmwareRoutingIntact(
    machine,
    effects,
    writers,
    footprints,
    charge,
    (writer) => {
      const i = writer.instruction;
      return (
        publications.instructions.has(i) &&
        i.opcode === "sta" &&
        i.mode === "absolute" &&
        i.operand?.kind === "absolute" &&
        [0x0314, 0x0315, 0x0318, 0x0319].includes(i.operand.value)
      );
    },
    true,
    true,
  );
}

/** Share raw-vector, external-call and saved-predecessor obligations between both closures. */
function interruptWritersClosed(
  source: WholeProgram | undefined,
  machine: MachineProgram,
  charge: (amount: number) => boolean,
  objectWrites?: ReadonlyMap<MachineInstruction, LoopWriteRange>,
  publications?: InterruptPublicationWrites,
): boolean {
  const semantic = source?.semanticBeforeProjection ?? source?.semantic;
  const effects = new Map(
    source?.effects.map((effect) => [bindingIdentityKey(effect.function), effect] as const),
  );
  const bodies = [
    ...(semantic?.functions ?? []).filter((fn) =>
      source?.reachableFunctions.some((id) => bindingIdentityKey(id) === bindingIdentityKey(fn.id)),
    ),
    ...(semantic?.globals ?? [])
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
    for (const block of fn.blocks)
      for (const op of block.operations) {
        if (op.kind !== "memory-write") continue;
        const address = cycleRawWriteAddress(machine, op);
        if (address.kind === "unbounded") continue;
        if (
          address.kind === "unknown" ||
          address.ranges.some((range) =>
            LOOP_INTERRUPT_VECTORS.some(
              ({ start, length }) => range.start < start + length && range.end >= start,
            ),
          )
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
          !publications?.instructions.has(i) &&
          LOOP_INTERRUPT_VECTORS.some(
            ({ start, length }) => !placedWriteDisjoint(i, start, length, machine, objectWrites),
          )
        )
          return false;
        if (!publications?.instructions.has(i))
          for (const { start, length } of publications?.links ?? [])
            if (!charge(1) || !placedWriteDisjoint(i, start, length, machine, objectWrites))
              return false;
      }
    }
  return true;
}

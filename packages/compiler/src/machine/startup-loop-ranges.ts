import { isDeepStrictEqual } from "node:util";
import {
  C64_STARTUP_BPL_MAX_BYTES,
  C64_STARTUP_MAX_BORROWED_BYTES,
} from "../layout/startup-borrow-window.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";

/** Actual destination bytes of one authenticated generated startup writer. */
export interface StartupLoopWriteRange {
  /** First byte reached, excluding a one-based loop's biased operand byte. */
  readonly start: number;
  /** Number of consecutive bytes the producer owns. */
  readonly length: number;
}

/** Private producer facts; a copied public block cannot acquire this authority. */
interface BorrowLoop {
  readonly seed: MachineBlock;
  readonly body: MachineBlock;
  readonly first: number | { readonly label: string; readonly offset: number };
  readonly length: number;
  readonly minimum: 0 | 1;
  readonly direction: -1;
}

const loops = new WeakMap<MachineBlock, BorrowLoop>();

/**
 * Retain the constructor's real contiguous copy facts before placement.
 * The blocks themselves are opaque origin tokens. Final consumers must match
 * the seed, complete body and incoming edges; a name or opcode is not evidence.
 * @param startup Actual constructor output, including any omitted restore.
 * @param first Lowest borrowed address, as established by the constructor.
 * @param length Complete contiguous borrowed extent.
 * @param state Label and first snapshot offset supplied by that same producer.
 * @param minimum Lowest visited X: zero for BPL, one for the larger BNE form.
 * @returns The same emitted code with its original loop tokens retained.
 */
export function recordStartupLoopRanges<Body extends MachineFunction>(
  startup: Body,
  first: number,
  length: number,
  state: { readonly label: string; readonly offset: number },
  minimum: 0 | 1,
): Body {
  const proofs: MachineBlock[] = [];
  for (const [seedLabel, bodyLabel, destination] of [
    ["startup.entry", "startup.capture", state],
    ["startup.restore", "startup.restore.borrow", first],
  ] as const) {
    const seed = startup.blocks.find((block) => block.label === seedLabel);
    const body = startup.blocks.find((block) => block.label === bodyLabel);
    if (!seed || !body) continue;
    loops.set(
      body,
      Object.freeze({ seed, body, first: destination, length, minimum, direction: -1 }),
    );
    proofs.push(body);
  }
  return Object.freeze({ ...startup, startupLoopProofs: Object.freeze(proofs) });
}

/** Compare encoded instructions, not mutable analysis labels attached to them. */
function sameBlock(expected: MachineBlock, actual: MachineBlock): boolean {
  return (
    isDeepStrictEqual(expected.terminator, actual.terminator) &&
    expected.instructions.length === actual.instructions.length &&
    expected.instructions.every((step, index) => {
      const current = actual.instructions[index]!;
      return (
        step.source === current.source &&
        step.opcode === current.opcode &&
        step.mode === current.mode &&
        isDeepStrictEqual(step.operand, current.operand)
      );
    })
  );
}

/** Explicit structured destinations, including a relaxed conditional transfer. */
function targets(block: MachineBlock): readonly string[] {
  const end = block.terminator;
  return end.kind === "branch"
    ? [end.target, end.fallthrough]
    : end.kind === "long-branch"
      ? [end.fallthrough, end.jump.target]
      : "target" in end
        ? [end.target]
        : [];
}

/**
 * Authenticate generated save/restore envelopes on the actual placed startup.
 * The caller still checks these bytes against code, stack, ports and vectors;
 * this query is not an exemption from any of those obligations.
 * Before using this identity-keyed map, the caller also requires one physical
 * occurrence of each writer.
 *
 * @param program Final placed construction.
 * @param charge The existing finite context-analysis allowance.
 * @returns Ranges keyed only by the actual writer instructions that validated.
 * @example const writes = startupLoopRanges(placedProgram, charge);
 */
export function startupLoopRanges(
  program: MachineProgram,
  charge: (amount: number) => boolean,
): ReadonlyMap<MachineInstruction, StartupLoopWriteRange> {
  const writes = new Map<MachineInstruction, StartupLoopWriteRange>();
  const proofs = program.startup.startupLoopProofs ?? [];
  if (!charge(proofs.length)) return writes;
  for (const proof of proofs) {
    const fact = loops.get(proof);
    if (
      !fact ||
      fact.direction !== -1 ||
      !Number.isInteger(fact.length) ||
      fact.length < 1 ||
      fact.length > C64_STARTUP_MAX_BORROWED_BYTES ||
      fact.minimum !== (fact.length <= C64_STARTUP_BPL_MAX_BYTES ? 0 : 1)
    )
      continue;
    const seed = program.startup.blocks.find((block) => block.label === fact.seed.label);
    const body = program.startup.blocks.find((block) => block.label === fact.body.label);
    if (
      !seed ||
      !body ||
      !charge(seed.instructions.length + body.instructions.length) ||
      !sameBlock(fact.seed, seed) ||
      !sameBlock(fact.body, body) ||
      seed.terminator.kind !== "fallthrough" ||
      seed.terminator.target !== body.label ||
      seed.origin === undefined ||
      body.origin === undefined ||
      seed.origin + seed.instructions.reduce((bytes, step) => bytes + step.cost.bytes, 0) !==
        body.origin
    )
      continue;
    const end = body.terminator;
    const load = seed.instructions.findLast((step) => step.defines.registers.includes("x"));
    if (
      load?.opcode !== "ldx" ||
      load.mode !== "immediate" ||
      load.operand?.kind !== "immediate" ||
      load.operand.value !== fact.length - 1 + fact.minimum ||
      end.kind !== "branch" ||
      end.target !== body.label ||
      end.opcode !== (fact.minimum === 0 ? "bpl" : "bne")
    )
      continue;
    let closed = true;
    const bodyEnd =
      body.origin + body.instructions.reduce((bytes, step) => bytes + step.cost.bytes, 2);
    for (const fn of [program.startup, ...program.functions]) {
      if (
        fn.blocks[0] === body ||
        fn.id === body.label ||
        (fn !== program.startup && fn.blocks[0]?.origin === body.origin)
      )
        closed = false;
      for (const block of fn.blocks) {
        if (!charge(1 + block.instructions.length)) return new Map();
        if (block !== seed && block !== body && targets(block).includes(body.label)) closed = false;
        if (block.indirectTargets?.includes(body.label)) closed = false;
        for (const step of block.instructions) {
          const operand = step.operand;
          if (operand?.kind === "label" && operand.label === body.label) closed = false;
          if (
            (step.opcode === "jsr" || step.opcode === "jmp") &&
            operand?.kind === "absolute" &&
            operand.value >= body.origin &&
            operand.value < bodyEnd
          )
            closed = false;
        }
      }
    }
    if (!closed) continue;
    const destination = fact.first;
    const start =
      typeof destination === "number"
        ? destination
        : program.cycleData?.find(([id]) => id === destination.label)?.[1];
    if (start === undefined) continue;
    const first = start + (typeof destination === "number" ? 0 : destination.offset);
    if (!Number.isSafeInteger(first) || first < 0 || first + fact.length > 65536) continue;
    const writer = body.instructions[1];
    const operand = writer?.operand;
    const base =
      operand?.kind === "absolute"
        ? operand.value
        : operand?.kind === "label"
          ? program.cycleData?.find(([id]) => id === operand.label)?.[1]
          : undefined;
    const offset = operand?.kind === "label" ? (operand.offset ?? 0) : 0;
    if (
      writer?.opcode === "sta" &&
      writer.mode === "absolute-x" &&
      base !== undefined &&
      base + offset + fact.minimum === first
    )
      writes.set(writer, { start: first, length: fact.length });
  }
  return writes;
}

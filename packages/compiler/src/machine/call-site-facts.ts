import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineRegister,
} from "./machine-types.js";

/**
 * One plain direct call into a body: the caller, the block holding the call, and
 * the call's own position in it.
 */
export interface DirectCallSite {
  /** Body that performs the call, which may itself be a handler. */
  readonly caller: MachineFunction;
  /** Block holding the call instruction. */
  readonly block: MachineBlock;
  /** Position of the call, or the instruction count for an explicitly admitted tail transfer. */
  readonly index: number;
}

/**
 * The entry label a plain direct call names, or nothing for anything else.
 *
 * Anything other than the whole address of one label leaves the target in doubt:
 * an offset, a single address byte, and a layout-resolved relation all name
 * something the call's own operand does not settle.
 * @param instruction The instruction to read.
 * @returns The named entry label, or `undefined`.
 * @example
 * plainEntryLabel(jsrApply); // "fn.apply"
 */
export function plainEntryLabel(instruction: MachineInstruction): string | undefined {
  const operand = instruction.operand;
  return instruction.opcode === "jsr" &&
    instruction.mode === "absolute" &&
    operand?.kind === "label" &&
    operand.addressByte === undefined &&
    operand.transform === undefined &&
    operand.addressTransform === undefined &&
    (operand.offset ?? 0) === 0
    ? operand.label
    : undefined;
}

/**
 * Whether one instruction names an entry label in any way other than calling it.
 *
 * Taking a body's address is the interesting case: a stored pointer can be called
 * from anywhere, so a label that appears as an address byte is no longer covered
 * by an enumeration of its direct calls. A memory effect carrying the label is
 * treated the same way.
 */
function mentionsEntryOtherwise(
  instruction: MachineInstruction,
  labels: ReadonlySet<string>,
  entries: ReadonlySet<string>,
  called: string | undefined,
): boolean {
  const operand = instruction.operand;
  if (
    operand?.kind === "label" &&
    labels.has(operand.label) &&
    (called === undefined || !entries.has(called))
  )
    return true;
  return instruction.memory.some(
    (effect) => effect.address.kind === "symbolic" && labels.has(effect.address.label),
  );
}

/**
 * Whether one block reaches an entry label other than by calling it directly.
 *
 * A dispatch block records every body its run-time transfer may reach, and such a
 * body returns to whoever called the dispatch block rather than to the transfer
 * itself. A jump naming a body is the same situation reached by a tail transfer.
 */
function blockMentionsEntryOtherwise(
  block: MachineBlock,
  labels: ReadonlySet<string>,
  internal: boolean,
): boolean {
  if (block.indirectTargets?.some((label) => labels.has(label))) return true;
  if (internal) return false;
  const edge = block.terminator;
  const targets =
    edge.kind === "jump" || edge.kind === "fallthrough"
      ? [edge.target]
      : edge.kind === "branch"
        ? [edge.target, edge.fallthrough]
        : edge.kind === "long-branch"
          ? [edge.jump.target, edge.fallthrough]
          : [];
  return targets.some((label) => labels.has(label));
}

/**
 * Enumerate every direct call into one body, or refuse the enumeration outright.
 *
 * A fact about "every caller" is only usable when the callers can actually be
 * counted. That holds when the body's entry label is reached by direct calls and
 * nothing else: an address taken, a dispatch candidate, or a jump into the body
 * all leave callers this scan cannot see, and a body with no call at all means the
 * label does not identify what the scan assumed, which must not read as a
 * vacuously satisfied "every caller".
 * @param bodies Every body in the program, including platform startup.
 * @param target Single entry label, or a full body whose entry aliases and interior
 * targets must all be checked.
 * @param admitTail Optional source proof for a whole-entry tail transfer; opaque jumps still refuse.
 * @returns Every direct call site, or `null` when they cannot be enumerated.
 * @example
 * const sites = directCallSites([startup, main, apply], apply.id);
 * // sites === null when `apply`'s address is taken anywhere.
 */
export function directCallSites(
  bodies: readonly MachineFunction[],
  target: string | MachineFunction,
  admitTail?: (caller: MachineFunction, block: MachineBlock) => boolean,
  admitAddress?: (instruction: MachineInstruction) => boolean,
): readonly DirectCallSite[] | null {
  const entries = new Set([typeof target === "string" ? target : target.id]);
  const first = typeof target === "string" ? undefined : target.blocks[0]?.label;
  if (first !== undefined) entries.add(first);
  const labels =
    typeof target === "string"
      ? entries
      : new Set([...entries, ...target.blocks.map(({ label }) => label)]);
  const sites: DirectCallSite[] = [];
  for (const caller of bodies)
    for (const block of caller.blocks) {
      const end = block.terminator;
      const tail =
        caller !== target &&
        (end.kind === "jump" || end.kind === "fallthrough") &&
        entries.has(end.target) &&
        block.indirectTargets === undefined &&
        admitTail?.(caller, block) === true;
      if (!tail && blockMentionsEntryOtherwise(block, labels, caller === target)) return null;
      for (let index = 0; index < block.instructions.length; index += 1) {
        const instruction = block.instructions[index]!;
        const label = plainEntryLabel(instruction);
        // A body-wide query cannot count opaque raw transfers. Ordinary
        // intra-body jumps use the structured terminator and are safe above.
        if (
          typeof target !== "string" &&
          (instruction.opcode === "jmp" || (instruction.opcode === "jsr" && label === undefined))
        )
          return null;
        if (
          mentionsEntryOtherwise(instruction, labels, entries, label) &&
          admitAddress?.(instruction) !== true
        )
          return null;
        if (label !== undefined && entries.has(label))
          sites.push(Object.freeze({ caller, block, index }));
      }
      if (tail) sites.push(Object.freeze({ caller, block, index: block.instructions.length }));
    }
  return sites.length === 0 ? null : Object.freeze(sites);
}

/**
 * Whether a called body's first instruction rewrites N and Z before reading either.
 *
 * Stepping a flag-death walk over a call needs more than the call's own encoding,
 * which touches no flag: the body behind it runs arbitrary code, and a body that
 * opens by pushing the status register observes exactly the flags being proved
 * dead. One instruction that writes both and reads neither settles it, because
 * whatever follows can no longer see the pair. Anything less refuses, including a
 * call whose target cannot be resolved to a body at all.
 *
 * An opening that is itself a plain call asks the same question one level down. A
 * call encodes no flag of its own, so nothing has been read or written by the
 * time the inner body starts, and that body's own opening settles the pair for
 * both. Following the chain is what lets a one-line wrapper be stepped over
 * rather than refused for having delegated its first instruction.
 *
 * A cycle of bodies refuses. The language rejects recursion, so no accepted
 * program reaches that barrier; it stays because a chain arriving back where it
 * started proves nothing, and because termination should not depend on a
 * diagnostic raised in another subsystem.
 * @param bodies Every body in the program, indexed by the entry label a call names.
 * @param call The call instruction the walk is about to step over.
 * @param walked Entry labels already on the chain, which the cycle refusal uses.
 * @returns Whether N and Z are certainly dead once the call has run.
 * @example
 * // `apply` opens with `lda seed`, which writes N and Z and reads neither.
 * calleeRewritesFlags(bodies, jsrApply); // true
 */
export function calleeRewritesFlags(
  bodies: ReadonlyMap<string, MachineFunction>,
  call: MachineInstruction,
  walked: ReadonlySet<string> = new Set(),
): boolean {
  const label = plainEntryLabel(call);
  if (label === undefined || walked.has(label)) return false;
  const opening = bodies.get(label)?.blocks[0]?.instructions[0];
  if (opening === undefined) return false;
  if (opening.opcode === "jsr")
    return calleeRewritesFlags(bodies, opening, new Set(walked).add(label));
  return (
    opening.defines.flags.includes("n") &&
    opening.defines.flags.includes("z") &&
    !opening.uses.flags.includes("n") &&
    !opening.uses.flags.includes("z")
  );
}

/**
 * Whether a called body's first instruction replaces one register before reading it.
 *
 * A register-death walk that meets a call cannot read the answer off the call,
 * whose encoding names no register: the body behind it decides. One opening
 * instruction that writes the register and does not read it settles it, because
 * nothing the body runs afterwards can see the caller's value. Anything less
 * refuses, including a call whose target is not a known body. An opening that
 * is itself a plain call asks the same question one level down, and a chain that
 * comes back to a body already on it refuses, as in {@link calleeRewritesFlags}.
 * @param bodies Every body in the program, indexed by the entry label a call names.
 * @param call The call instruction the walk is about to step over.
 * @param register The register whose death is being proved.
 * @param walked Entry labels already on the chain, which the cycle refusal uses.
 * @returns Whether the register's value is certainly dead once the call begins.
 * @example
 * // `touch` opens with `lda $c1f0`, which writes A and does not read it.
 * calleeRewritesRegister(bodies, jsrTouch, "a"); // true
 */
export function calleeRewritesRegister(
  bodies: ReadonlyMap<string, MachineFunction>,
  call: MachineInstruction,
  register: MachineRegister,
  walked: ReadonlySet<string> = new Set(),
): boolean {
  const label = plainEntryLabel(call);
  if (label === undefined || walked.has(label)) return false;
  const opening = bodies.get(label)?.blocks[0]?.instructions[0];
  if (opening === undefined) return false;
  if (opening.opcode === "jsr")
    return calleeRewritesRegister(bodies, opening, register, new Set(walked).add(label));
  return opening.defines.registers.includes(register) && !opening.uses.registers.includes(register);
}

import { plainEntryLabel } from "./call-site-facts.js";
import { machineSuccessors as successors } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { RAW_TRANSFERS } from "./raw-transfers.js";

/**
 * Whether the decimal flag is certainly clear just before one instruction.
 *
 * On the NMOS 6510 a decimal `adc` or `sbc` corrects A to BCD but sets N and Z
 * from the uncorrected binary result, so after `$99 + $01` A is `$00` while Z
 * is clear. Such an instruction can only vouch for the byte it leaves in A when
 * it ran with D clear.
 *
 * Read backwards through the block: a `cld` proves D clear, and anything else
 * that writes D (`sed`, `plp`, `rti`) refuses. Reaching the start of the block,
 * D is clear by the code generator's own convention — decimal arithmetic opens
 * with `sed` and closes with `cld` around one operation, and interrupt entries
 * clear D — but only if the body contains nothing at all that could set D, so
 * that no decimal window can be open across a block edge.
 *
 * @param instructions The instructions of the block holding it, in order.
 * @param at Position of the instruction in the block.
 * @param body The body holding the block.
 * @returns Whether D is certainly clear when the instruction runs.
 * @example
 * // sed; clc; adc #$01; cld  -> the adc ran with D set
 * decimalClearBefore(block.instructions, 2, body); // false
 */
export function decimalClearBefore(
  instructions: readonly MachineInstruction[],
  at: number,
  body: MachineFunction,
): boolean {
  for (let before = at - 1; before >= 0; before -= 1) {
    const instruction = instructions[before]!;
    if (instruction.defines.flags.includes("d")) return instruction.opcode === "cld";
  }
  return !body.blocks.some((candidate) =>
    candidate.instructions.some(
      (instruction) => instruction.defines.flags.includes("d") && instruction.opcode !== "cld",
    ),
  );
}

/**
 * Whether one write of A also leaves N and Z describing the byte it wrote.
 *
 * Both flags must come from that same write, and an instruction whose result
 * depends on D must have run with D clear.
 */
function settlesFromA(block: MachineBlock, at: number, body: MachineFunction): boolean {
  const instruction = block.instructions[at]!;
  return (
    instruction.defines.flags.includes("n") &&
    instruction.defines.flags.includes("z") &&
    (!instruction.uses.flags.includes("d") || decimalClearBefore(block.instructions, at, body))
  );
}

/**
 * Whether one exit block leaves N and Z describing the byte in A.
 *
 * Read backwards from the end of the block: the last instruction to write A must
 * also have written both flags from that same write, and nothing after it may
 * write either flag again. A block that ends in a return without writing A at
 * all refuses rather than looking at its predecessors — a merge point reached
 * from a loop and from a zero-count branch carries the flags of a counter in
 * both cases, so following the edges would have to prove agreement across them
 * and is a wider claim than this one.
 *
 * A plain call met on the way back is where A and both flags were last set,
 * because the CPU table records only the call's stack effect: whatever the
 * called code leaves in A and the flags is what this block hands on. The answer
 * is therefore the called code's own answer — another body's, or, for a shared
 * routine placed inside this same body, the answer of the returns that routine
 * reaches. Any other control transfer refuses.
 *
 * A decimal add or subtract refuses, because its flags describe the binary sum
 * rather than the BCD byte in A; see `decimalClearBefore`.
 */
function exitSettlesFlags(
  block: MachineBlock,
  body: MachineFunction,
  bodies: ReadonlyMap<string, MachineFunction>,
  walked: ReadonlySet<string>,
): boolean {
  for (let at = block.instructions.length - 1; at >= 0; at -= 1) {
    const instruction = block.instructions[at]!;
    if (instruction.opcode === "jsr") return callSettlesFlags(body, bodies, instruction, walked);
    if (RAW_TRANSFERS.has(instruction.opcode)) return false;
    if (instruction.defines.registers.includes("a")) return settlesFromA(block, at, body);
    if (instruction.defines.flags.includes("n") || instruction.defines.flags.includes("z"))
      return false;
  }
  return false;
}

/**
 * Whether every way out of a body is one of its own return blocks.
 *
 * A body that continues into another body by a jump or a fall-through returns
 * from that other body, so its own return blocks are not all of its exits and
 * reading only them would miss the one that actually hands the byte back. The
 * same holds for a run-time dispatch, a branch to a foreign label and a raw
 * transfer instruction. Jumps between the body's own blocks are ordinary
 * control flow and stay allowed.
 */
function leavesOnlyByReturn(body: MachineFunction): boolean {
  const own = new Set([body.id, ...body.blocks.map(({ label }) => label)]);
  return body.blocks.every(
    (block) => transfersOnlyByEdges(block) && successors(block).every((label) => own.has(label)),
  );
}

/**
 * Whether one block hands control on only through its structured terminator,
 * with no run-time dispatch and no raw transfer instruction of its own.
 */
function transfersOnlyByEdges(block: MachineBlock): boolean {
  return (
    block.indirectTargets === undefined &&
    !block.instructions.some(({ opcode }) => RAW_TRANSFERS.has(opcode))
  );
}

/**
 * Whether every given exit of one body settles the pair, with at least one exit.
 * The weakest exit governs.
 */
function exitsSettleFlags(
  exits: readonly MachineBlock[],
  body: MachineFunction,
  bodies: ReadonlyMap<string, MachineFunction>,
  walked: ReadonlySet<string>,
): boolean {
  return exits.length > 0 && exits.every((block) => exitSettlesFlags(block, body, bodies, walked));
}

/**
 * Whether the code one call reaches hands back a byte in A with N and Z describing it.
 *
 * A call naming another body's entry asks that body. A call naming a block of the
 * body being read is a shared routine placed inside it — a multiply loop called
 * from the body's own prologue, say — and returns through whichever return blocks
 * that routine reaches, so exactly those are asked. A call naming this body's own
 * entry would be recursion and refuses. Labels already on the chain refuse, so a
 * cycle can never prove itself.
 */
function callSettlesFlags(
  body: MachineFunction,
  bodies: ReadonlyMap<string, MachineFunction>,
  call: MachineInstruction,
  walked: ReadonlySet<string>,
): boolean {
  const label = plainEntryLabel(call);
  if (label === undefined || walked.has(label)) return false;
  const nested = new Set(walked).add(label);
  const start = body.blocks.findIndex((block) => block.label === label);
  if (start > 0) {
    const exits = returnsFrom(body, label);
    return exits !== null && exitsSettleFlags(exits, body, bodies, nested);
  }
  if (start === 0) return false;
  const callee = bodies.get(label);
  if (callee === undefined || !leavesOnlyByReturn(callee)) return false;
  return exitsSettleFlags(outerExits(callee, bodies), callee, bodies, nested);
}

/**
 * The return blocks through which a called body can hand control back to its caller.
 *
 * Every return block counts, except one that only a shared routine inside the
 * body can reach: such a routine is entered by the body's own `jsr`, so its
 * `rts` lands on the instruction after that call — which the scan already reads
 * through — and never in the caller. A divide routine called from the body's
 * prologue ends in a bare `rts` of exactly this kind.
 *
 * Dropping a return needs all of this to hold, and otherwise it stays an exit:
 * the block is reachable from a routine the body calls internally, it is not
 * reachable from the body's entry along structured edges, and no instruction or
 * edge anywhere in the program names any block only those routines reach, other
 * than the body's own plain calls. A return whose reachability cannot be
 * established at all stays an exit too.
 */
function outerExits(
  callee: MachineFunction,
  bodies: ReadonlyMap<string, MachineFunction>,
): readonly MachineBlock[] {
  const returns = callee.blocks.filter((block) => block.terminator.kind === "return");
  const first = callee.blocks[0];
  const fromEntry = first === undefined ? null : reachFrom(callee, first.label);
  if (fromEntry === null) return returns;
  const own = new Set(callee.blocks.slice(1).map(({ label }) => label));
  const routines = new Set(
    callee.blocks.flatMap((block) =>
      block.instructions.flatMap((instruction) => {
        const label = plainEntryLabel(instruction);
        return label !== undefined && own.has(label) ? [label] : [];
      }),
    ),
  );
  const fromRoutines = new Set<MachineBlock>();
  for (const label of routines) {
    const reached = reachFrom(callee, label);
    if (reached === null) return returns;
    for (const block of reached) fromRoutines.add(block);
  }
  const routineOnly = new Set(
    [...fromRoutines].filter((block) => !fromEntry.has(block)).map(({ label }) => label),
  );
  if (routineOnly.size === 0 || namedOtherwise(callee, bodies, routineOnly, fromRoutines))
    return returns;
  return returns.filter((block) => !routineOnly.has(block.label));
}

/**
 * Whether anything in the program names one of the given labels other than a
 * plain call inside the body that owns them, or an edge between blocks only
 * its internal routines run.
 *
 * Such a name is another way in — a jump from elsewhere, a taken address, a
 * dispatch candidate — and a block entered that way may return to whoever got
 * there, so its return has to stay an exit.
 */
function namedOtherwise(
  owner: MachineFunction,
  bodies: ReadonlyMap<string, MachineFunction>,
  labels: ReadonlySet<string>,
  routineBlocks: ReadonlySet<MachineBlock>,
): boolean {
  for (const body of new Set([owner, ...bodies.values()]))
    for (const block of body.blocks) {
      if (block.indirectTargets?.some((label) => labels.has(label))) return true;
      const internalEdge = body === owner && routineBlocks.has(block);
      if (!internalEdge && successors(block).some((label) => labels.has(label))) return true;
      for (const instruction of block.instructions) {
        const operand = instruction.operand;
        const internalCall = body === owner && plainEntryLabel(instruction) !== undefined;
        if (operand?.kind === "label" && labels.has(operand.label) && !internalCall) return true;
        if (
          instruction.memory.some(
            (effect) => effect.address.kind === "symbolic" && labels.has(effect.address.label),
          )
        )
          return true;
      }
    }
  return false;
}

/**
 * Every block reachable from one block of a body along its structured edges, or
 * nothing when the walk meets a way out that is not one of them.
 *
 * The walk checks each block it visits rather than trusting an earlier check of
 * the whole body, because the body making the original call is never checked
 * as a whole: only the part a shared routine actually runs matters here.
 */
function reachFrom(body: MachineFunction, label: string): ReadonlySet<MachineBlock> | null {
  const byLabel = new Map(body.blocks.map((block) => [block.label, block] as const));
  const first = body.blocks[0];
  if (first !== undefined) byLabel.set(body.id, first);
  const seen = new Set<MachineBlock>();
  const queue = [label];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const block = byLabel.get(next);
    if (block === undefined || !transfersOnlyByEdges(block)) return null;
    if (seen.has(block)) continue;
    seen.add(block);
    queue.push(...successors(block));
  }
  return seen;
}

/** Every return block reachable from one block of a body, or nothing as `reachFrom` refuses. */
function returnsFrom(body: MachineFunction, label: string): readonly MachineBlock[] | null {
  const reached = reachFrom(body, label);
  return reached === null
    ? null
    : [...reached].filter((block) => block.terminator.kind === "return");
}

/**
 * Whether a called body hands its caller a byte in A with N and Z describing it.
 *
 * The call convention promises no flags, and the call itself encodes none, so a
 * caller that wants to branch on a returned byte has to store and reload it. That
 * reload is only removable when the callee actually settles the pair, which is a
 * fact about the callee's exits rather than about the convention.
 *
 * Every reachable return has to agree, and the weakest one governs: a body whose
 * value falls out of a shift loop leaves the flags of the loop counter at that
 * exit, which describes X and says nothing about the returned byte, so such a
 * body refuses even when another of its exits would have qualified.
 *
 * A body that returns another call's result unchanged — `jsr g; rts` — is asked
 * about `g` in turn, so a wrapper keeps the answer of the body it forwards. A body
 * that continues into another body by a jump or fall-through refuses: its own
 * returns are not where its value comes from. A call to a shared routine placed
 * inside a body is asked about the returns that routine reaches.
 *
 * The caller may also name a routine inside its own body; that call is read the
 * same way, against the caller's blocks.
 *
 * A body cannot be asked about itself. Recursion is rejected by the language, so
 * no accepted program reaches that barrier; it stays because a certificate that
 * can rest on its own conclusion is not a certificate.
 *
 * @param bodies Every body in the program, looked up by the entry label a call names.
 * @param call The call whose returned byte a caller wants to branch on.
 * @param caller The body making the call.
 * @returns Whether N and Z certainly describe the byte in A after the call.
 *
 * @example
 * // `masked` is `lda seed; and #$07; rts`, so the `and` settles both flags.
 * returnSettlesFlags(bodies, jsrMasked, main); // true
 * // `wrapper` is `lda seed; sta arg; jsr shift; rts`, and `shift` exits from a
 * // counted loop whose Z describes X, so the wrapper refuses too.
 * returnSettlesFlags(bodies, jsrWrapper, main); // false
 */
export function returnSettlesFlags(
  bodies: ReadonlyMap<string, MachineFunction>,
  call: MachineInstruction,
  caller: MachineFunction,
): boolean {
  return callSettlesFlags(caller, bodies, call, new Set([caller.id]));
}

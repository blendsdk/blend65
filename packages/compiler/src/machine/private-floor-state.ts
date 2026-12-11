import { plainImmediate } from "./block-tightening.js";
import { directCallSites } from "./call-site-facts.js";
import { machineSuccessors } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";
import { reachablePredecessors } from "./register-carries.js";

/** Match one plain, whole resident byte operand. */
export function residentOperation(
  instruction: MachineInstruction | undefined,
  opcode: string,
  label: string,
): boolean {
  return (
    residentOperand(instruction, opcode, label) &&
    instruction?.memory.length === 0 &&
    instruction.observerOrigins === undefined
  );
}

/** Match the operand independently of the captured source effect. */
function residentOperand(
  instruction: MachineInstruction | undefined,
  opcode: string,
  label: string,
): boolean {
  const operand = instruction?.operand;
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "zero-page" &&
    operand?.kind === "label" &&
    operand.label === label &&
    (operand.offset ?? 0) === 0 &&
    operand.addressByte === undefined &&
    operand.addressTransform === undefined &&
    operand.transform === undefined
  );
}

/** Return the destination of an instruction-free, unconditional transfer. */
export function emptyTransfer(block: MachineBlock | undefined): string | undefined {
  if (block?.instructions.length !== 0) return;
  const edge = block.terminator;
  if (edge.kind === "jump" || edge.kind === "fallthrough") return edge.target;
}

/** Checked pieces of the original motion and floor graph. */
interface FloorStateInput {
  /** Existing support call before horizontal movement. */
  readonly support: MachineBlock;
  /** Existing gravity call after horizontal movement. */
  readonly gravity: MachineBlock;
  /** Resident current row. */
  readonly feet: string;
  /** Resident remaining rise count. */
  readonly steps: string;
  /** Higher of the two returned floors (lower row number). */
  readonly ledge: number;
  /** Lower of the two returned floors (higher row number). */
  readonly ground: number;
  /** Maximum number of unit decrements awarded by a launch. */
  readonly launchCount: number;
  /** Test requiring zero remaining rise before support. */
  readonly stepGuard: string;
  /** Block awarding the count after support. */
  readonly launch: string;
  /** Post-movement choice between rise and gravity. */
  readonly remember: string;
}

/** All paths reach the vertical decision; no cycle, extra call or side exit is allowed. */
function reachesDecision(
  blocks: ReadonlyMap<string, MachineBlock>,
  start: string,
  end: string,
  support: MachineBlock,
): boolean {
  const active = new Set<string>();
  const proved = new Set<string>();
  const visit = (label: string): boolean => {
    if (label === end || proved.has(label)) return true;
    const block = blocks.get(label);
    if (block === undefined || active.has(label) || active.size >= 64) return false;
    const successors = machineSuccessors(block);
    if (
      successors.length === 0 ||
      block.indirectTargets !== undefined ||
      (block !== support &&
        block.instructions.some(({ opcode }) => opcode === "jsr" || opcode === "jmp"))
    )
      return false;
    active.add(label);
    if (!successors.every(visit)) return false;
    active.delete(label);
    proved.add(label);
    return true;
  };
  return visit(start);
}

/** An empty, finite continuation to RTS performs no further update. */
function returnsWithoutWork(blocks: ReadonlyMap<string, MachineBlock>, start: string): boolean {
  const visited = new Set<string>();
  let label = start;
  while (!visited.has(label)) {
    visited.add(label);
    const block = blocks.get(label);
    if (block?.instructions.length !== 0) return false;
    if (block.terminator.kind === "return") return block.terminator.opcode === "rts";
    const next = emptyTransfer(block);
    if (next === undefined) return false;
    label = next;
  }
  return false;
}

/** Find the instruction that last supplied A at a direct store. */
function accumulatorDefinition(block: MachineBlock, index: number) {
  return block.instructions
    .slice(0, index)
    .findLast((op) => op.defines.registers.includes("a") || op.opcode === "jsr");
}

/** Another body may clear the rise count; it cannot start a jump. */
function clearsSteps(
  bodies: readonly MachineFunction[],
  fn: MachineFunction,
  block: MachineBlock,
  index: number,
  steps: string,
): boolean {
  if (!residentOperation(block.instructions[index], "sta", steps)) return false;
  const definition = accumulatorDefinition(block, index);
  if (definition !== undefined) return plainImmediate(definition, "lda", 0);
  const parents = reachablePredecessors(fn).get(block.label);
  const producer = fn.blocks.find(({ label }) => label === parents?.[0]);
  const edge = producer?.terminator;
  // The collision path has just compared the two columns using EOR. On the
  // equality edge A is zero, and the intervening X store preserves it.
  return (
    block !== fn.blocks[0] &&
    directCallSites(bodies, fn) !== null &&
    parents?.length === 1 &&
    edge?.kind === "branch" &&
    ((edge.opcode === "beq" && edge.target === block.label && edge.fallthrough !== block.label) ||
      (edge.opcode === "bne" && edge.fallthrough === block.label && edge.target !== block.label)) &&
    producer?.instructions.at(-1)?.opcode === "eor"
  );
}

/** The NMOS instructions that can write their direct memory operand. */
const MEMORY_WRITES = new Set(["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"]);

/**
 * Check every symbolic write to the two resident bytes. Binding and the placed
 * raw observer separately rule out aliases and unknown bus addresses.
 */
function writersClose(
  machine: Pick<MachineProgram, "functions" | "startup">,
  owner: MachineFunction,
  facts: FloorStateInput,
  ownerWrites: ReadonlySet<MachineInstruction>,
): boolean {
  let feetSeeds = 0;
  let stepSeeds = 0;
  const { feet, steps, ground } = facts;
  const bodies = [machine.startup, ...machine.functions];
  for (const fn of bodies) {
    for (const block of fn.blocks) {
      for (const [index, op] of block.instructions.entries()) {
        const label = op.operand?.kind === "label" ? op.operand.label : undefined;
        if ((label !== feet && label !== steps) || !MEMORY_WRITES.has(op.opcode)) continue;
        if (fn === owner) {
          if (!ownerWrites.has(op)) return false;
        } else if (fn === machine.startup) {
          const [write] = op.memory;
          if (
            block !== fn.blocks[0] ||
            !residentOperand(op, "sta", label) ||
            op.memory.length !== 1 ||
            write?.kind !== "write" ||
            write.volatile ||
            write.width !== 1 ||
            write.address.kind !== "symbolic" ||
            write.address.label !== label ||
            write.address.offset !== 0 ||
            block.instructions
              .slice(0, index)
              .some(({ opcode }) => opcode === "jsr" || opcode === "jmp") ||
            !plainImmediate(accumulatorDefinition(block, index), "lda", label === feet ? ground : 0)
          )
            return false;
          if (label === feet) feetSeeds += 1;
          else stepSeeds += 1;
        } else if (label !== steps || !clearsSteps(bodies, fn, block, index, steps)) return false;
      }
    }
  }
  return feetSeeds === 1 && stepSeeds === 1;
}

/**
 * Close the no-wrap induction for the resident row and count. Start at
 * ground with count zero. A supported launch starts at ledge or ground.
 * The rising path decreases both bytes once, so at each step boundary
 * `feet >= ledge - launchCount + steps`. The gravity path has zero count
 * and only increases feet strictly below a floor at most as deep as ground.
 * Clearing the count weakens the lower bound without changing the row.
 */
export function floorStateStaysBounded(
  machine: Pick<MachineProgram, "functions" | "startup">,
  owner: MachineFunction,
  facts: FloorStateInput,
): boolean {
  const { support, gravity, feet, steps } = facts;
  const entry = owner.blocks[0];
  const blocks = new Map(owner.blocks.map((block) => [block.label, block]));
  const guard = blocks.get(facts.stepGuard);
  const launch = blocks.get(facts.launch);
  const vertical = blocks.get(facts.remember);
  const falling = gravity.terminator;
  if (
    entry === undefined ||
    facts.launchCount < 1 ||
    facts.launchCount >= facts.ledge ||
    guard?.instructions.length !== 1 ||
    !residentOperation(guard.instructions[0], "lda", steps) ||
    guard.terminator.kind !== "branch" ||
    guard.terminator.opcode !== "bne" ||
    guard.terminator.fallthrough !== support.label ||
    launch?.instructions.length !== 2 ||
    !plainImmediate(launch.instructions[0], "lda", facts.launchCount) ||
    !residentOperation(launch.instructions[1], "sta", steps) ||
    vertical?.instructions.length !== 2 ||
    !residentOperation(vertical.instructions[1], "lda", steps) ||
    vertical.terminator.kind !== "branch" ||
    vertical.terminator.opcode !== "bne" ||
    vertical.terminator.fallthrough !== gravity.label ||
    falling.kind !== "branch"
  )
    return false;

  const rise = blocks.get(vertical.terminator.target);
  const fall = blocks.get(falling.target);
  if (
    rise?.instructions.length !== 2 ||
    !residentOperation(rise.instructions[0], "dec", feet) ||
    !residentOperation(rise.instructions[1], "dec", steps) ||
    rise.terminator.kind !== "return" ||
    rise.terminator.opcode !== "rts" ||
    fall?.instructions.length !== 1 ||
    !residentOperation(fall.instructions[0], "inc", feet) ||
    fall.terminator.kind !== "jump" ||
    !returnsWithoutWork(blocks, fall.terminator.target) ||
    !returnsWithoutWork(blocks, falling.fallthrough) ||
    !reachesDecision(blocks, entry.label, vertical.label, support)
  )
    return false;

  const parents = reachablePredecessors(owner);
  for (const [site, from] of [
    [support, guard],
    [launch, support],
    [gravity, vertical],
    [rise, vertical],
    [fall, gravity],
  ] as const) {
    const incoming = parents.get(site.label);
    if (site === entry || incoming?.length !== 1 || incoming[0] !== from.label) return false;
  }
  return writersClose(
    machine,
    owner,
    facts,
    new Set([launch.instructions[1]!, ...rise.instructions, fall.instructions[0]!]),
  );
}

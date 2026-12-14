import type { SourceSpan } from "../project/types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { machineCost, machineInstruction } from "./lower-control.js";
import type { MachineBlock } from "./machine-types.js";

/** Keep bounds stops distinct from other terminal code. */
const ENTRY_SUFFIX = ".bounds.stop";
/** Find the adjacent entry when a consumer starts at the jump instead. */
const LOOP_SUFFIX = ".loop";

/** Labels for the two adjacent blocks reached by a failed runtime bounds check. */
interface BoundsStopLabels {
  /** Source-labelled entry that disables maskable interrupts. */
  readonly entry: string;
  /** The absolute jump, kept separate so the back edge never repeats SEI. */
  readonly loop: string;
}

/** Identify both blocks of the shared bounds stop for one function. */
export function boundsStopLabels(functionEntry: string): BoundsStopLabels {
  const entry = `${functionEntry}${ENTRY_SUFFIX}`;
  return { entry, loop: `${entry}${LOOP_SUFFIX}` };
}

/** Disable IRQs once, then stop in a three-cycle self-jump with no writable state. */
export function lowerBoundsStop(
  cpu: CpuFacts,
  { entry, loop }: BoundsStopLabels,
  source: SourceSpan,
): readonly MachineBlock[] {
  return Object.freeze([
    Object.freeze({
      label: entry,
      instructions: Object.freeze([machineInstruction(cpu, "sei", "implied", null, [], source)]),
      terminator: Object.freeze({ kind: "fallthrough" as const, target: loop }),
    }),
    Object.freeze({
      label: loop,
      instructions: Object.freeze([]),
      terminator: Object.freeze({
        kind: "jump" as const,
        opcode: "jmp" as const,
        target: loop,
        cost: machineCost(cpu, "jmp", "absolute"),
      }),
    }),
  ]);
}

/** Match the sole instruction of a safety stop entry. */
function masksInterrupts(block: MachineBlock | undefined): block is MachineBlock {
  const first = block?.instructions[0];
  return (
    block?.instructions.length === 1 &&
    first?.opcode === "sei" &&
    first.mode === "implied" &&
    first.operand === null &&
    first.memory.length === 0 &&
    first.cost.bytes === 1
  );
}

/** Authenticate the fixed-width absolute jump by its local back edge. */
function jumpsToSelf(block: MachineBlock): boolean {
  const jump = block.terminator;
  return (
    jump.kind === "jump" &&
    jump.opcode === "jmp" &&
    jump.target === block.label &&
    jump.cost.bytes === 3 &&
    jump.cost.minCycles === 3 &&
    jump.cost.maxCycles === 3
  );
}

/** Resolve the JMP-only block of the bounds stop in symbolic or placed code. */
export function boundsStopLoop(
  blocks: ReadonlyMap<string, MachineBlock>,
  entry: MachineBlock | undefined,
): MachineBlock | undefined {
  if (
    !masksInterrupts(entry) ||
    !entry.label.endsWith(ENTRY_SUFFIX) ||
    entry.terminator.kind !== "fallthrough" ||
    entry.terminator.target !== `${entry.label}${LOOP_SUFFIX}`
  )
    return;
  const loop = blocks.get(entry.terminator.target);
  if (loop === undefined || loop.instructions.length !== 0 || !jumpsToSelf(loop)) return;
  if (entry.origin === undefined ? loop.origin !== undefined : loop.origin !== entry.origin + 1)
    return;
  return loop;
}

/** Recognize the executing back edge without treating other cyclic edges as aliases. */
export function isBoundsStopBackEdge(
  blocks: ReadonlyMap<string, MachineBlock>,
  loop: MachineBlock,
): boolean {
  if (!loop.label.endsWith(LOOP_SUFFIX)) return false;
  const entry = blocks.get(loop.label.slice(0, -LOOP_SUFFIX.length));
  return boundsStopLoop(blocks, entry) === loop;
}

/** Match a non-returning IRQ-masking stop, including the separate checked-division form. */
export function isTerminalSafetyStop(
  blocks: ReadonlyMap<string, MachineBlock>,
  entry: MachineBlock | undefined,
): boolean {
  return entry?.terminator.kind === "fallthrough"
    ? boundsStopLoop(blocks, entry) !== undefined
    : masksInterrupts(entry) && jumpsToSelf(entry);
}

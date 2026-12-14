import type { SourceSpan } from "../project/types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { machineCost, machineInstruction } from "./lower-control.js";
import type { MachineBlock } from "./machine-types.js";

/** Keep bounds stops distinct from other terminal code. */
const BOUNDS_ENTRY_SUFFIX = ".bounds.stop";
/** Keep the division check's existing source-labelled entry. */
const DIVISION_SEGMENT = ".divide.";
const DIVISION_STOP_SUFFIX = ".zero-stop";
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
  const entry = `${functionEntry}${BOUNDS_ENTRY_SUFFIX}`;
  return { entry, loop: `${entry}${LOOP_SUFFIX}` };
}

/** Identify the source-labelled zero stop for a particular checked operation. */
export function divisionStopLabel(block: string, ordinal: number): string {
  return `${block}${DIVISION_SEGMENT}${ordinal}${DIVISION_STOP_SUFFIX}`;
}

/** Identify compiler-owned stop entries even when their instructions are malformed. */
export function isSafetyStopEntryLabel(label: string): boolean {
  if (label.endsWith(BOUNDS_ENTRY_SUFFIX)) return true;
  if (!label.endsWith(DIVISION_STOP_SUFFIX)) return false;
  const start = label.lastIndexOf(DIVISION_SEGMENT);
  return (
    start !== -1 &&
    /^\d+$/u.test(label.slice(start + DIVISION_SEGMENT.length, -DIVISION_STOP_SUFFIX.length))
  );
}

/** Disable IRQs once, then stop in a three-cycle self-jump with no writable state. */
export function lowerSafetyStop(
  cpu: CpuFacts,
  entry: string,
  source: SourceSpan,
): readonly MachineBlock[] {
  const loop = `${entry}${LOOP_SUFFIX}`;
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

/** Resolve the JMP-only block of either safety stop in symbolic or placed code. */
export function safetyStopLoop(
  blocks: ReadonlyMap<string, MachineBlock>,
  entry: MachineBlock | undefined,
): MachineBlock | undefined {
  if (
    !masksInterrupts(entry) ||
    !isSafetyStopEntryLabel(entry.label) ||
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

/** Authenticate the stop for a bounds guard, excluding division failure edges. */
export function boundsStopLoop(
  blocks: ReadonlyMap<string, MachineBlock>,
  entry: MachineBlock | undefined,
): MachineBlock | undefined {
  return entry?.label.endsWith(BOUNDS_ENTRY_SUFFIX) ? safetyStopLoop(blocks, entry) : undefined;
}

/** Recognize the executing back edge without treating other cyclic edges as aliases. */
export function isSafetyStopBackEdge(
  blocks: ReadonlyMap<string, MachineBlock>,
  loop: MachineBlock,
): boolean {
  if (!loop.label.endsWith(LOOP_SUFFIX)) return false;
  const entry = blocks.get(loop.label.slice(0, -LOOP_SUFFIX.length));
  return safetyStopLoop(blocks, entry) === loop;
}

/** Match a non-returning IRQ-masking stop before comparing ordinary continuations. */
export function isTerminalSafetyStop(
  blocks: ReadonlyMap<string, MachineBlock>,
  entry: MachineBlock | undefined,
): boolean {
  return safetyStopLoop(blocks, entry) !== undefined;
}

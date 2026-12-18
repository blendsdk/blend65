import type {
  MachineBlock,
  MachineFlag,
  MachineInstruction,
  MachineProgram,
  MachineRegister,
} from "../machine/machine-types.js";
import { NMOS_6510, nmosInstructionState } from "../target/nmos6510.js";
import type { PlacedCycleEdge } from "./entry-cycle-edges.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { loopCodeVisible } from "./entry-loop-environment.js";

/** The actual opcode's taken sense, including the inverse opcode of a relaxed branch. */
const BRANCH_TESTS: Readonly<Record<string, { flag: MachineFlag; set: boolean }>> = {
  beq: { flag: "z", set: true },
  bne: { flag: "z", set: false },
  bmi: { flag: "n", set: true },
  bpl: { flag: "n", set: false },
  bcs: { flag: "c", set: true },
  bcc: { flag: "c", set: false },
  bvs: { flag: "v", set: true },
  bvc: { flag: "v", set: false },
};

/** Only immediate byte loads establish register constants in this local proof. */
const LOAD_REGISTERS: Readonly<Record<string, MachineRegister>> = {
  lda: "a",
  ldx: "x",
  ldy: "y",
};

/** Compare reads its register before producing N/Z/C and does not produce V. */
const COMPARE_REGISTERS: Readonly<Record<string, MachineRegister>> = {
  cmp: "a",
  cpx: "x",
  cpy: "y",
};

/** A symbolic, malformed or non-immediate operand is not a proved byte. */
function immediateByte(instruction: MachineInstruction): number | undefined {
  if (instruction.mode !== "immediate" || instruction.operand?.kind !== "immediate")
    return undefined;
  const value = instruction.operand.value;
  return Number.isInteger(value) && value >= 0 && value <= 255 ? value : undefined;
}

/**
 * Start every block with unknown registers and flags. Forget each actual CPU
 * write, plus any conservative declared clobber, before establishing a supported
 * new fact. Calls forget everything: JSR's own architectural effects do not
 * describe its callee. Unsupported forms cannot carry facts through themselves.
 */
function localFlags(
  instructions: readonly MachineInstruction[],
): ReadonlyMap<MachineFlag, boolean> {
  const registers = new Map<MachineRegister, number>();
  const flags = new Map<MachineFlag, boolean>();
  for (const instruction of instructions) {
    const state = nmosInstructionState(NMOS_6510, instruction.opcode, instruction.mode);
    if (!state || ["jsr", "jmp", "rts", "rti", "brk"].includes(instruction.opcode)) {
      registers.clear();
      flags.clear();
      continue;
    }
    const comparedRegister = COMPARE_REGISTERS[instruction.opcode];
    const compared = comparedRegister === undefined ? undefined : registers.get(comparedRegister);
    for (const register of [...state.definesRegisters, ...instruction.defines.registers])
      registers.delete(register);
    for (const flag of [...state.definesFlags, ...instruction.defines.flags]) flags.delete(flag);

    const value = immediateByte(instruction);
    const loadedRegister = LOAD_REGISTERS[instruction.opcode];
    if (loadedRegister !== undefined && value !== undefined) {
      registers.set(loadedRegister, value);
      flags.set("n", (value & 0x80) !== 0);
      flags.set("z", value === 0);
    } else if (compared !== undefined && value !== undefined) {
      const difference = (compared - value) & 0xff;
      flags.set("n", (difference & 0x80) !== 0);
      flags.set("z", difference === 0);
      flags.set("c", compared >= value);
    } else if (instruction.mode === "implied" && instruction.operand === null) {
      if (instruction.opcode === "clc") flags.set("c", false);
      if (instruction.opcode === "sec") flags.set("c", true);
      if (instruction.opcode === "clv") flags.set("v", false);
    }
  }
  return flags;
}

/**
 * Price only a possible conditional edge when this block proves its tested flag.
 *
 * Physical encoding and page costs must already be validated by `placedEdges`.
 * Its first edge is the actual branch-taken edge, even for an inverse branch
 * over JMP. Unproved outcomes retain both original edges and their costs.
 * Pruning also requires a closed placed-code write proof; a represented immediate
 * is not a constant if execution can patch its bytes or fetches different banked
 * bytes. Unrepresented interrupt writers also leave both edges possible.
 * This query does not rewrite instructions or import facts from a predecessor.
 *
 * @param block Actual placed instruction sequence and conditional terminator.
 * @param edges Validated physical edges in taken, then untaken order.
 * @param program Complete placed program whose writers must leave encoded code unchanged.
 * @returns One proved possible edge, or the unchanged edges when proof is absent.
 * @example const possible = constantBranchEdges(block, placedEdges(block, blocks) ?? [], program);
 */
export function constantBranchEdges(
  block: MachineBlock,
  edges: readonly PlacedCycleEdge[],
  program: MachineProgram,
): readonly PlacedCycleEdge[] {
  const end = block.terminator;
  if ((end.kind !== "branch" && end.kind !== "long-branch") || edges.length !== 2) return edges;
  const test = BRANCH_TESTS[end.opcode];
  if (test === undefined) return edges;
  const value = localFlags(block.instructions).get(test.flag);
  if (value === undefined) return edges;
  const context = closedExecutionContext(program);
  const bytes =
    block.instructions.reduce((sum, i) => sum + i.cost.bytes, 0) +
    (end.kind === "long-branch" ? 5 : 2);
  if (
    !context?.interruptsClosed ||
    !context.codeStable ||
    block.origin === undefined ||
    !loopCodeVisible(block.origin, bytes, context.mapping)
  )
    return edges;
  return [edges[value === test.set ? 0 : 1]!];
}

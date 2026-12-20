import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { closedDecimal } from "./entry-loop-memory.js";

/**
 * Match status saves and restores only inside a single straight-line block.
 * Calls, stack-pointer changes and possible stack-page stores discard the
 * relation. A saved status byte is not inferred from a source annotation.
 */
export function storedStatusRestores(
  program: MachineProgram,
  footprints: ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined>,
  charge: (amount: number) => boolean,
): ReadonlyMap<MachineInstruction, MachineInstruction> | undefined {
  const result = new Map<MachineInstruction, MachineInstruction>();
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      const stack: (MachineInstruction | undefined)[] = [];
      for (const instruction of block.instructions) {
        if (!charge(1)) return undefined;
        const opcode = instruction.opcode;
        if (opcode === "php" || opcode === "pha") {
          // A complete wrap could overwrite an older saved byte.
          if (stack.length >= 255) stack.length = 0;
          stack.push(opcode === "php" ? instruction : undefined);
        } else if (opcode === "plp" || opcode === "pla") {
          const saved = stack.pop();
          if (opcode === "plp" && saved) result.set(instruction, saved);
        } else if (["jsr", "jmp", "brk", "rti", "rts", "txs"].includes(opcode)) {
          stack.length = 0;
        } else if (footprints.has(instruction)) {
          const ranges = footprints.get(instruction);
          if (
            !ranges ||
            ranges.some((range) => range.start < 0x200 && range.start + range.length > 0x100)
          )
            stack.length = 0;
        }
      }
    }
  return result;
}

/**
 * Prove binary entry from startup and all emitted decimal/status regions.
 * An interrupt's terminal restores the interrupted status, not a callee result.
 * Its PLP is harmless only when no instruction after it can use that status
 * before the indirect or firmware-tail transfer.
 */
export function storedBinaryEntry(
  program: MachineProgram,
  restores: ReadonlyMap<MachineInstruction, MachineInstruction>,
  charge: (amount: number) => boolean,
): boolean {
  if (
    !charge(
      [program.startup, ...program.functions].reduce(
        (sum, fn) =>
          sum + fn.blocks.reduce((sum, block) => sum + (block.instructions.length + 1) ** 2, 0),
        0,
      ),
    )
  )
    return false;
  const startup = program.startup.blocks[0]?.instructions ?? [];
  const clear = startup.findIndex((instruction) => instruction.opcode === "cld");
  if (
    clear < 0 ||
    startup
      .slice(0, clear)
      .some((instruction) => ["jsr", "plp", "rti", "brk", "sed"].includes(instruction.opcode))
  )
    return false;
  return [program.startup, ...program.functions].every((fn) =>
    fn.blocks.every((block) =>
      block.instructions.every((instruction, index) => {
        if (instruction.opcode === "sed") return closedDecimal(block.instructions, index);
        if (instruction.opcode !== "plp") return true;
        if (restores.has(instruction) || block.instructions[index + 1]?.opcode === "cld")
          return true;
        if (fn === program.startup && block.terminator.kind === "return") return true;
        const tail = block.instructions.slice(index + 1);
        return (
          fn.executionContext?.domain !== undefined &&
          fn.executionContext.domain !== "main" &&
          block.terminator.kind === "unreachable" &&
          tail.length === 1 &&
          tail[0]?.opcode === "jmp"
        );
      }),
    ),
  );
}

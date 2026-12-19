import { stepY } from "../machine/known-y-index.js";
import type { MachineInstruction } from "../machine/machine-types.js";

/** Match the recorded instruction form and source, not a nearby opcode lookalike. */
function sameStep(actual: MachineInstruction | undefined, expected: MachineInstruction): boolean {
  return (
    actual !== undefined &&
    actual.source === expected.source &&
    actual.opcode === expected.opcode &&
    actual.mode === expected.mode &&
    JSON.stringify(actual.operand) === JSON.stringify(expected.operand)
  );
}

/** Only this plain setup can be removed or stepped by the existing Y reuse rule. */
function ySetup(instruction: MachineInstruction): number | undefined {
  const operand = instruction.operand;
  return instruction.opcode === "ldy" &&
    instruction.mode === "immediate" &&
    instruction.observerOrigins === undefined &&
    operand?.kind === "immediate" &&
    Number.isInteger(operand.value) &&
    operand.value >= 0 &&
    operand.value <= 255
    ? operand.value
    : undefined;
}

/**
 * Authenticate a lowering's pointer or direct-index recipe against final instructions. Only a
 * redundant Y setup or its equivalent INY/DEY may differ. The existing Y transfer
 * query must prove that byte from this block's actual prefix; an unknown incoming
 * Y is never assumed, and changing its earlier producer invalidates the proof.
 *
 * @param instructions Actual containing block, including the store.
 * @param index Actual store position.
 * @param formation Lowering's complete fresh address formation through that store.
 * @param charge Shared finite structural-work budget.
 * @returns Whether every address-forming step and the final Y value agree.
 * @example storeFormationMatches(block.instructions, index, label.formation, charge)
 */
export function storeFormationMatches(
  instructions: readonly MachineInstruction[],
  index: number,
  formation: readonly MachineInstruction[] | undefined,
  charge: (amount: number) => boolean,
): boolean {
  if (!formation?.length) return false;
  const yBefore: (number | null)[] = [null];
  for (const instruction of instructions.slice(0, index + 1)) {
    if (!charge(1)) return false;
    yBefore.push(stepY(instruction, yBefore.at(-1)!));
  }
  const optional = formation.filter((instruction) => ySetup(instruction) !== undefined).length;
  const lastStart = index + 1 - (formation.length - optional);
  for (let start = Math.max(0, index + 1 - formation.length); start <= lastStart; start += 1) {
    let at = start;
    let matches = true;
    for (const expected of formation) {
      if (!charge(1)) return false;
      const actual = instructions[at];
      if (sameStep(actual, expected)) {
        at += 1;
        continue;
      }
      const value = ySetup(expected);
      if (value !== undefined) {
        const incoming = yBefore[at] ?? null;
        if (incoming === value) continue;
        if (
          actual !== undefined &&
          actual.source === expected.source &&
          actual.mode === "implied" &&
          actual.operand === null &&
          (actual.opcode === "iny" || actual.opcode === "dey") &&
          stepY(actual, incoming) === value
        ) {
          at += 1;
          continue;
        }
      }
      matches = false;
      break;
    }
    if (matches && at === index + 1) return true;
  }
  return false;
}

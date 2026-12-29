import { followFarBranches } from "../src/machine/branch-order-cost.js";
import { repairMachineBranches } from "../src/machine/block-layout.js";
import { machineCost, machineInstruction } from "../src/machine/lower-control.js";
import { selectedProfile } from "../src/machine/lowering-test-support.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineTerminator,
} from "../src/machine/machine-types.js";

const { cpu } = selectedProfile();

/** One instruction such as `lda #1`, `sta $d020`, `sta $10`, `lda $3000,x` or `jsr help`. */
export function instruction(text: string): MachineInstruction {
  const [opcode, operand = ""] = text.trim().split(/\s+/u);
  if (operand === "") return machineInstruction(cpu, opcode!, "implied", null);
  if (operand.startsWith("#"))
    return machineInstruction(cpu, opcode!, "immediate", {
      kind: "immediate",
      value: Number(operand.slice(1)),
    });
  if (!operand.startsWith("$"))
    return machineInstruction(cpu, opcode!, "absolute", { kind: "label", label: operand });
  const [digits, index] = operand.slice(1).split(",");
  const value = Number.parseInt(digits!, 16);
  const mode = `${value < 0x100 ? "zero-page" : "absolute"}${index === undefined ? "" : `-${index}`}`;
  return machineInstruction(cpu, opcode!, mode, { kind: "absolute", value }, [
    {
      kind: opcode!.startsWith("st") ? "write" : "read",
      address: { kind: "absolute", value },
      width: 1,
      volatile: value >= 0xd000 && value < 0xe000,
      order: 0,
    },
  ]);
}

/** `rts`, `jmp next`, `-> next` for falling through, or `bne target else next`. */
function terminator(text: string): MachineTerminator {
  const [kind, target = "", , next = ""] = text.trim().split(/\s+/u);
  if (kind === "rts")
    return { kind: "return", opcode: "rts", cost: machineCost(cpu, "rts", "implied") };
  if (kind === "->") return { kind: "fallthrough", target };
  if (kind === "jmp")
    return { kind: "jump", opcode: "jmp", target, cost: machineCost(cpu, "jmp", "absolute") };
  const flag = { e: "z", n: "z", c: "c", m: "n", p: "n" }[kind![1]!]!;
  return {
    kind: "branch",
    opcode: kind!,
    target,
    fallthrough: next,
    uses: { registers: [], flags: [flag === "z" || flag === "n" || flag === "c" ? flag : "v"] },
    cost: machineCost(cpu, kind!, "relative"),
  };
}

/** Blocks written as `label: instruction; instruction; terminator`, one per line. */
export function body(id: string, text: string): MachineFunction {
  const blocks = text
    .trim()
    .split("\n")
    .map((line): MachineBlock => {
      const [, label, code] = /^\s*(\S+):\s*(.*)$/u.exec(line)!;
      const parts = code!.split(";").filter((part) => part.trim() !== "");
      const instructions = parts.slice(0, -1).flatMap((part) => {
        const [, times, one] = /^\s*(?:(\d+) x )?(.*)$/u.exec(part)!;
        return Array.from({ length: Number(times ?? 1) }, () => instruction(one!));
      });
      return { label: label!, instructions, terminator: terminator(parts.at(-1)!) };
    });
  return { id, blocks };
}

/** Bodies behind each other in memory, started by a start-up that never returns. */
export function placedProgram(
  functions: readonly MachineFunction[],
  { origin = 0x2000, follow = true } = {},
): MachineProgram {
  let next = origin;
  const placed = functions.map((fn) => {
    const repaired = repairMachineBranches(fn, next);
    if (repaired.kind === "error") throw new Error(`Cannot place ${fn.id}: ${repaired.reason}`);
    const result = follow ? followFarBranches(repaired) : repaired;
    next += result.byteLength;
    return result.function;
  });
  const [main] = placed;
  const startup: MachineFunction = {
    id: "startup",
    origin: 0x0900,
    blocks: [
      {
        label: "startup",
        origin: 0x0900,
        instructions: [],
        terminator: terminator(`jmp ${main!.blocks[0]!.label}`),
      },
    ],
  };
  return { functions: placed, data: [], startup, requiredStorage: [] };
}

/** Bytes of all bodies together. */
export const codeBytes = (program: MachineProgram) =>
  Math.max(
    ...program.functions.flatMap(({ blocks }) =>
      blocks.map(({ origin, instructions, terminator: end }) => {
        const bytes = { jump: 3, return: 1, branch: 2, "long-branch": 5 }[end.kind as string] ?? 0;
        return instructions.reduce((sum, { cost }) => sum + cost.bytes, origin! + bytes);
      }),
    ),
  ) - Math.min(...program.functions.map(({ origin }) => origin!));

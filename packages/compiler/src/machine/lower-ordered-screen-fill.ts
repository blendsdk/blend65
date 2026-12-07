import type { CpuFacts } from "../target/nmos6510.js";
import type { SemanticBlock } from "../semantic/operations.js";
import type { OrderedScreenFill } from "../semantic/ordered-raw-writes.js";
import { machineCost, machineInstruction, machineState } from "./lower-control.js";
import { absoluteEffect } from "./lower-memory.js";
import type { MachineBlock } from "./machine-types.js";

/**
 * Emit one indexed loop per used page. On a full page INX wraps to zero;
 * the following page therefore needs no new setup. The partial page uses a
 * byte comparison and exits before issuing the first out-of-range pair.
 */
export function lowerOrderedScreenFillBlock(
  fill: OrderedScreenFill,
  block: SemanticBlock,
  cpu: CpuFacts,
): readonly MachineBlock[] | undefined {
  const { loop, writes, cells } = fill;
  const source = loop.comparison.span;
  const immediate = (opcode: string, value: number) =>
    machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value }, [], source);
  if (block === loop.header)
    return [
      {
        label: block.id,
        instructions: [immediate("ldx", 0)],
        terminator: {
          kind: "jump",
          opcode: "jmp",
          target: loop.body.id,
          cost: machineCost(cpu, "jmp", "absolute"),
        },
      },
    ];
  if (block !== loop.body) return undefined;
  const pages = Math.ceil(cells / 256);
  const labelAt = (page: number) => (page === 0 ? block.id : `${block.id}.fill.page.${page}`);
  return Array.from({ length: pages }, (_, page) => {
    const remaining = Math.min(256, cells - page * 256);
    const instructions = writes.flatMap((write) => {
      const base = write.base + page * 256;
      return [
        immediate("lda", write.value),
        machineInstruction(
          cpu,
          "sta",
          "absolute-x",
          { kind: "absolute", value: base },
          [absoluteEffect("write", base, 0)],
          write.operation.span,
        ),
      ];
    });
    instructions.push(machineInstruction(cpu, "inx", "implied", null, [], loop.increment.span));
    if (remaining < 256) instructions.push(immediate("cpx", remaining));
    const label = labelAt(page);
    return {
      label,
      instructions,
      terminator: {
        kind: "branch",
        opcode: "bne",
        target: label,
        fallthrough: page + 1 < pages ? labelAt(page + 1) : loop.exit.id,
        uses: machineState([], ["z"]),
        cost: machineCost(cpu, "bne", "relative"),
      },
    };
  });
}

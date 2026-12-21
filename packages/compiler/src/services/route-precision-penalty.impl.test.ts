import { expect, it } from "vitest";
import { routeProgram } from "../../test-support/route-input-fixture.js";
import { proveRouteAdmission } from "./route-admission.js";

it.each([
  [0x100, true],
  [0x101, false],
] as const)(
  "should price only the proof's page envelope at base %i (admitted=%s)",
  (address, admitted) => {
    const original = routeProgram(`module Game;
let count: byte = 0; let answer: byte = 0;
function main(): void { answer = count; }`);
    const reads = original.startup.blocks
      .flatMap((block) => block.instructions)
      .filter((instruction) => instruction.opcode === "lda" && instruction.mode === "absolute-x");
    expect(reads).toHaveLength(2);
    const program = {
      ...original,
      startup: {
        ...original.startup,
        blocks: original.startup.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((instruction) =>
            reads.includes(instruction)
              ? { ...instruction, operand: { kind: "absolute" as const, value: address } }
              : instruction,
          ),
        })),
      },
    };
    const costs = JSON.stringify(program.startup.blocks);
    expect(proveRouteAdmission(program, program) !== undefined).toBe(admitted);
    expect(JSON.stringify(program.startup.blocks)).toBe(costs);
    expect(
      reads.every(
        (instruction) => instruction.cost.minCycles === 4 && instruction.cost.maxCycles === 5,
      ),
    ).toBe(true);
  },
);

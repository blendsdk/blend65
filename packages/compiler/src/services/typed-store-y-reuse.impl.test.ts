import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { knownYIndex } from "../machine/known-y-index.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { closedExecutionContext } from "./entry-execution-context.js";

/** Re-place only changed blocks; the other routines keep their actual addresses. */
function replaceFunctions(
  program: MachineProgram,
  functions: readonly MachineFunction[],
): MachineProgram {
  return {
    ...program,
    functions: functions.map((fn) => {
      let pc = fn.blocks[0]!.origin!;
      return {
        ...fn,
        blocks: fn.blocks.map((block) => {
          const origin = pc;
          pc +=
            block.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
            (block.terminator.kind === "return"
              ? 1
              : "cost" in block.terminator
                ? block.terminator.cost.bytes
                : 0);
          return { ...block, origin };
        }),
      };
    }),
  };
}

it("should keep a typed store envelope after a proved redundant Y setup is removed", () => {
  const input = effectFixture(
    `module Game;
place(at: $4000) let cells: byte[601];
function fill(target: byte[601]): void {
  for (let i: word = 0; i < 600; i += 1) {
    target[i] = 7;
    target[i + 1] = 8;
  }
}
function main(): void { asm_sei(); fill(cells); asm_nop(); }`,
    "none",
    false,
  );
  const original = input.reference.shared.layout.program;
  const reused = knownYIndex(
    input.checked.profile.cpu,
    [original.startup, ...original.functions],
    original.functions,
    (fn) =>
      original.cycleSource?.semantic.functions.find((source) => source.id === fn.sourceFunction),
  );
  expect(reused.applied).toHaveLength(1);
  const program = replaceFunctions(original, reused.functions);
  expect(closedExecutionContext(program)?.codeStable).toBe(true);

  // The omitted setup depends on the earlier producer still delivering zero.
  const changed = replaceFunctions(
    program,
    program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((i) =>
          i.opcode === "ldy" && i.mode === "immediate" && i.operand?.kind === "immediate"
            ? { ...i, operand: { kind: "immediate" as const, value: 1 } }
            : i,
        ),
      })),
    })),
  );
  expect(closedExecutionContext(changed)?.codeStable).not.toBe(true);
});

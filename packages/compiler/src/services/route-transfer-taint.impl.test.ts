import { expect, it } from "vitest";
import {
  routeProgram,
  routeLayout,
  routeInstructions,
  routePair,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";

it("should carry a tainted register through a terminator transfer into another function", () => {
  const program = routeProgram(`module Game;
function h(): byte { if (peek($C100) != 0) { return 1; } else { return 2; } }
function main(): void { h(); }`);
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing transfer fixture target");
  const helper = program.functions.find((fn) => fn.sourceName === "Game.h")!;
  const main = program.functions.find((fn) => fn.sourceName === "Game.main")!;
  const branch = helper.blocks.find((block) => block.terminator.kind === "branch")!;
  const source = main.blocks[0]!.instructions.find(
    (instruction) => instruction.opcode === "jsr",
  )!.source;
  const seed = {
    ...machineInstruction(selected.profile.cpu, "lda", "immediate", {
      kind: "immediate",
      value: 0,
    }),
    source,
  };
  const direct = routeLayout({
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block, index) => {
        if (fn === main && index === 0)
          return {
            ...block,
            instructions: [seed],
            terminator: {
              kind: "jump",
              opcode: "jmp",
              target: helper.id,
              continuation: true,
              cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
            },
          };
        if (block === branch)
          return {
            ...block,
            instructions: [
              machineInstruction(selected.profile.cpu, "cmp", "immediate", {
                kind: "immediate",
                value: 0,
              }),
            ],
          };
        if (fn === helper && block.terminator.kind === "return")
          return {
            ...block,
            terminator: main.blocks[0]!.terminator,
          };
        return block;
      }),
    })),
  });
  const actualSeed = direct.functions.find((fn) => fn.id === main.id)!.blocks[0]!.instructions[0]!;
  const candidate = routeInstructions(direct, (instruction) =>
    instruction !== actualSeed
      ? [instruction]
      : [
          {
            ...machineInstruction(selected.profile.cpu, "lda", "zero-page", {
              kind: "absolute",
              value: 2,
            }),
            source,
          },
        ],
  );
  const paired = routePair(direct, candidate);
  const decision = paired.pairs?.find((pair) =>
    pair.baseline.blocks.some((block) => block.label === branch.label),
  );
  expect(decision).toBeDefined();
  expect(decision?.uncorrelated).toBe(true);
  expect(paired.right.inputs.before.get(decision!.candidate.blocks.at(-1)!)?.has("r:a")).toBe(true);
});

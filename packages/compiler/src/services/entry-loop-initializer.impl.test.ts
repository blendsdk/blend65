import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import {
  placedLoopFixture,
  changeLoopBlock,
} from "../../test-support/entry-loop-control-fixture.js";

it.each(["initializer operand", "transfer operand"] as const)(
  "should reject a prefix overwriting a later %s",
  (part) => {
    const f = placedLoopFixture(254, 257);
    const seed = f.program.functions
      .flatMap((fn) => fn.blocks)
      .find((block) => block.label === f.region.seed)!;
    const at = seed.instructions.findIndex(
      (i) => i.opcode === "lda" && i.operand?.kind === "immediate" && i.operand.value === 254,
    );
    if (at < 0) throw new Error("Expected the real constant initializer");
    const offset =
      part === "initializer operand"
        ? seed.instructions.slice(0, at).reduce((n, i) => n + i.cost.bytes, 0) + 1
        : seed.instructions.reduce((n, i) => n + i.cost.bytes, 0) + 1;
    const prefix = (address: number) => [
      machineInstruction(f.cpu, "lda", "immediate", { kind: "immediate", value: 0xff }),
      machineInstruction(f.cpu, "sta", "absolute", { kind: "absolute", value: address }),
    ];
    const bytes = prefix(0xc100).reduce((n, i) => n + i.cost.bytes, 0);
    const write = (address: number) =>
      changeLoopBlock(f.program, seed.label, (block) => ({
        ...block,
        instructions: [...prefix(address), ...block.instructions],
        terminator: {
          kind: "jump",
          opcode: "jmp",
          target: f.region.header,
          cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
        },
      }));
    // Patching FE to FF changes three trips to two: 44 test + 26 update clocks = 70,
    // not the original 94. Transfer operands are equally part of the proof.
    expect(f.evaluate(write(seed.origin! + bytes + offset)).result).toBeNull();
    expect(f.evaluate(write(0xc100)).result).toEqual({ normal: 94, first: 15, last: 71 });
  },
);

it("should protect initializer bytes from a body write as well as a preceding write", () => {
  const f = placedLoopFixture(254, 257);
  const seed = f.program.functions
    .flatMap((fn) => fn.blocks)
    .find((block) => block.label === f.region.seed)!;
  const changed = changeLoopBlock(f.program, f.region.body, (block) => ({
    ...block,
    instructions: [
      ...block.instructions,
      machineInstruction(f.cpu, "sta", "absolute", { kind: "absolute", value: seed.origin! + 1 }),
    ],
  }));
  expect(f.evaluate(changed).result).toBeNull();
  expect(f.evaluate().result).not.toBeNull();
});

it.each(["initializer", "transfer byte"] as const)(
  "should include the %s in banked-code visibility",
  (part) => {
    const f = placedLoopFixture(254, 257);
    const move = (port: number) => ({
      ...f.program,
      functions: f.program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => {
          if (block.label !== f.region.seed) return block;
          const instructions = [
            machineInstruction(f.cpu, "lda", "immediate", { kind: "immediate", value: port }),
            machineInstruction(f.cpu, "sta", "zero-page", { kind: "absolute", value: 1 }),
            ...block.instructions,
          ];
          return {
            ...block,
            instructions,
            origin:
              part === "initializer"
                ? 0xa000
                : 0xa000 - instructions.reduce((n, i) => n + i.cost.bytes, 0) - 2,
            terminator: {
              kind: "jump" as const,
              opcode: "jmp" as const,
              target: f.region.header,
              cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
            },
          };
        }),
      })),
    });
    expect(f.evaluate(move(0x37)).result).toBeNull();
    expect(f.evaluate(move(0x36)).result).not.toBeNull();
  },
);

it("should allow a real call into a worker's protected initializer entry", () => {
  const input = effectFixture(
    `module Game;
function fill():void { for(let i:word=254;i<257;i+=1) { poke($C100,1); } }
function main():void { fill(); }`,
    "none",
    false,
  );
  expect(deriveEntryPathCycles(input.reference.shared.layout.program).kind).toBe("exact");
});

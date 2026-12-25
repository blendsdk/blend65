import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { sameSpan } from "./debug-machine-ranges.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";

const SOURCE = `module Game;let data:byte[8];function main():void{
for(let i:word=0;i<8;i+=1){data[i]=byte(i);}}`;

describe("Original counter initialization identity", () => {
  it("should name a counter initialization selected at another source position", () => {
    const input = effectFixture(SOURCE, "size", false, "original");
    expect(validateResidualEffects(input).kind).toBe("complete");
    const facts = input.candidate.lowered.program.storageSelection!.sourceFacts;
    const loop = [...facts.functions.values()].flatMap((packet) => packet.loops)[0]!;
    const initialization = loop.initialization.span;
    // Keep the store's logical identity but select it under the loop test's
    // position, as a rewrite that computes a value straight into the counter does.
    let moved = 0;
    const move = (fn: MachineFunction): MachineFunction => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) => {
          if (
            instruction.storeLabel === undefined ||
            !sameSpan(instruction.storeLabel.span, initialization) ||
            !sameSpan(instruction.source, initialization)
          )
            return instruction;
          moved += 1;
          return { ...instruction, source: loop.comparison.span };
        }),
      })),
    });
    const { shared } = input.candidate;
    const result = validateResidualEffects({
      ...input,
      candidate: {
        ...input.candidate,
        shared: {
          ...shared,
          layout: {
            ...shared.layout,
            program: {
              ...shared.layout.program,
              functions: shared.layout.program.functions.map(move),
            },
          },
        },
      },
    });
    expect(moved).toBeGreaterThan(0);
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "The counter's initialization was moved",
    });
  });
});

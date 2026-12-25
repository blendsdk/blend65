import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { sidMutation } from "../../test-support/sid-observer-mutation.js";
import {
  RAW_CONTROL_REFUSAL,
  RAW_PRODUCER_REFUSAL,
} from "../../test-support/unchanged-raw-fixture.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { validateSizeObservers } from "./size-observers.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";

const SOURCE = `module Game;
place(at:$2000) let sprite:byte[64];
function fill():void{
  let i:byte=0;
  while(i<63){sprite[i]=1;i=i+1;}
  poke($D015,1);
}
function main():void{fill();}`;

describe("sprite construction before hardware publication", () => {
  it("should accept the complete fill before the single sprite-enable write", () => {
    const input = effectFixture(SOURCE, "size", false, "original");
    const result = validateSizeObservers(input);
    expect(result.kind, result.kind === "complete" ? "" : result.reason).toBe("complete");
  });

  it("should refuse moving the single enable before the loop's last fill store", () => {
    let moved = false;
    const control = effectFixture(SOURCE, "size", false, "original");
    const literal = literalResolver(
      valueDefinitions(control.checked.program.semantic.functions.flatMap(({ blocks }) => blocks)),
    );
    const input = sidMutation(SOURCE, "candidate", (program) => ({
      ...program,
      functions: program.functions.map((fn) => {
        const tail = fn.blocks.find((block) =>
          block.instructions.some((instruction) =>
            instruction.observerOrigins?.some((origin) => {
              if (origin.kind !== "raw") return false;
              return (
                origin.operation.kind === "memory-write" &&
                literal(origin.operation.address) === 0xd015n
              );
            }),
          ),
        );
        if (!tail || tail === fn.blocks[0]) return fn;
        moved = true;
        // Move the existing single enable, without adding another write.
        // The loop still performs all 63 stores; publication now precedes them.
        return {
          ...fn,
          blocks: fn.blocks.map((block, index) =>
            block === tail
              ? { ...block, instructions: [] }
              : index === 0
                ? { ...block, instructions: [...block.instructions, ...tail.instructions] }
                : block,
          ),
        };
      }),
    }));
    expect(moved).toBe(true);
    expect(validateSizeObservers(input)).toMatchObject({
      kind: "error",
      reason: RAW_PRODUCER_REFUSAL,
    });
    expect(validateResidualEffects(input)).toMatchObject({
      kind: "rejected",
      reason: RAW_CONTROL_REFUSAL,
    });
  });
});

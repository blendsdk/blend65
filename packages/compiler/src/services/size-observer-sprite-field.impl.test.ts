import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { validateSizeObservers } from "./size-observers.js";
import { closeSizeCandidate, sizeSelectionPlans } from "./size-selection.js";

describe("final sprite selector evidence", () => {
  it("does not use a later sprite publication to authorize an earlier enable", () => {
    const { checked, reference } = effectFixture(`module Game;
const SPRITES: byte[2][64] = [[; $11], [; $A5]];
function main(): void {
  poke($D015, 1);
  c64.video.waitNextFrame();
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&SPRITES) + 1);
}
`);
    const plan = [...sizeSelectionPlans({ checked })].find(
      (recipe) => recipe.nonLoopBundle === "closed" && recipe.startupPolicy === "full",
    );
    if (plan === undefined) throw new Error("Expected an Original/full Closed recipe");
    const candidate = closeSizeCandidate({ checked, reference, plan });
    expect(candidate.kind).toBe("rejected");
  });

  it("refuses a stale selector in an otherwise unchanged published layout", () => {
    const { checked, reference } = effectFixture(`module Game;
place(at: $0C00) const SPRITES: byte[2][64] = [[; $11], [; $A5]];
function main(): void {
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&SPRITES) + 1);
}
`);
    const plan = [...sizeSelectionPlans({ checked })].find(
      (recipe) => recipe.nonLoopBundle === "closed" && recipe.startupPolicy === "full",
    );
    if (plan === undefined) throw new Error("Expected an Original/full Closed recipe");
    const candidate = closeSizeCandidate({ checked, reference, plan });
    expect(candidate.kind).toBe("complete");
    if (candidate.kind !== "complete") return;
    const { pipeline, shared } = candidate.value;
    let replaced = 0;
    const functions = shared.layout.program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) => {
          if (!instruction.foldedVicField || instruction.operand?.kind !== "immediate")
            return instruction;
          expect(instruction.operand.value).toBe(0x31);
          replaced += 1;
          // Leave every other layout and storage fact intact while substituting
          // the disjoint selector that would belong to a sheet at $0F00.
          return {
            ...instruction,
            operand: { kind: "immediate" as const, value: 0x3d },
          };
        }),
      })),
    }));
    expect(replaced).toBe(1);
    const stale = {
      ...shared,
      layout: { ...shared.layout, program: { ...shared.layout.program, functions } },
    };
    expect(
      validateSizeObservers({
        checked,
        reference,
        candidate: { lowered: pipeline.lowered, shared: stale },
      }),
    ).toMatchObject({
      kind: "error",
      reason: "Final output no longer belongs to the actual lowering/shared producers",
    });
  });
});

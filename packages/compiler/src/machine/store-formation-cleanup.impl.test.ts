import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { storeFormationMatches } from "../services/entry-store-formation.js";
import { refreshStoreFormations } from "./store-formation-cleanup.js";
import type { MachineFunction } from "./machine-types.js";

/** Use a genuine lowering recipe, not a fabricated trusted label. */
function functions(): readonly MachineFunction[] {
  return effectFixture(
    `module Game;
place(at:$4000) let cells:byte[200];
function main():void {
  asm_sei(); asm_nop();
  let index:word=peekw($C100);
  cells[index]=9;
}`,
    "none",
    false,
  ).reference.shared.layout.program.functions;
}

/** The actual block containing the unchecked typed store. */
function blockOf(items: readonly MachineFunction[]) {
  const block = items
    .flatMap((fn) => fn.blocks)
    .find((block) => block.instructions.some((i) => i.storeLabel?.unboundedIndex !== undefined));
  if (!block) throw new Error("Missing actual unchecked store");
  return block;
}

/** Check the stored recipe against this exact instruction prefix. */
function matches(items: readonly MachineFunction[]): boolean {
  const block = blockOf(items);
  const index = block.instructions.findIndex((i) => i.storeLabel?.unboundedIndex !== undefined);
  return storeFormationMatches(
    block.instructions,
    index,
    block.instructions[index]!.storeLabel!.formation,
    () => true,
  );
}

it("should refresh an authentic full prefix after producer-owned instruction removal", () => {
  const before = functions();
  expect(matches(before)).toBe(true);
  const after = before.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instructions: block.instructions.filter((i) => i.opcode !== "nop"),
    })),
  }));
  expect(matches(after)).toBe(false);
  const result = refreshStoreFormations(before, after);
  expect(matches(result)).toBe(true);
  expect(blockOf(result).instructions.map((i) => i.opcode)).toEqual(
    blockOf(after).instructions.map((i) => i.opcode),
  );
});

it.each(["copied label", "moved block", "stale original"] as const)(
  "should not authenticate a %s during refresh",
  (change) => {
    let before = functions();
    if (change === "stale original")
      before = before.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((i) =>
            i.opcode === "nop" ? { ...i, opcode: "brk" } : i,
          ),
        })),
      }));
    const after = before.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        label: change === "moved block" ? `${block.label}.moved` : block.label,
        instructions: block.instructions
          .filter((i) => !["nop", "brk"].includes(i.opcode))
          .map((i) =>
            change === "copied label" && i.storeLabel
              ? { ...i, storeLabel: { ...i.storeLabel } }
              : i,
          ),
      })),
    }));
    expect(matches(refreshStoreFormations(before, after))).toBe(false);
  },
);

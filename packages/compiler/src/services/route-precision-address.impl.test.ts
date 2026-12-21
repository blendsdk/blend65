import { expect, it } from "vitest";
import {
  routeBranchSource,
  routeInstructions,
  routeMoveData,
  routePair,
  routeProgram,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";

it.each([
  [0x4000, false],
  [0x4001, true],
] as const)(
  "should distinguish an unmaterialized address at %i by its resolved number",
  (address, opaque) => {
    const raw = routeProgram(
      routeBranchSource("place(at: $4000) let grid: byte[8];", "lo(&grid) != 0"),
    );
    const profile = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (profile.kind !== "complete") throw new Error("Missing address fixture target");
    const cpu = profile.profile.cpu;
    const grid = raw.data.find((item) => item.sourceName === "Game.grid")!;
    const original = raw.functions[0]!.blocks.flatMap((block) => block.instructions).find(
      (instruction) =>
        instruction.operand?.kind === "label" &&
        instruction.operand.label === grid.id &&
        instruction.operand.addressByte === "low",
    )!;
    expect(original).toBeDefined();
    const direct = routeInstructions(raw, (instruction) =>
      instruction !== original
        ? [instruction]
        : [
            {
              ...machineInstruction(cpu, "lda", "immediate", {
                kind: "label",
                label: grid.id,
                addressByte: "low",
              }),
              source: original.source,
            },
          ],
    );
    const folded = routeInstructions(direct, (instruction) =>
      instruction.operand?.kind === "label" &&
      instruction.operand.label === grid.id &&
      instruction.operand.addressByte === "low"
        ? [machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: address & 255 })]
        : [instruction],
    );
    const pair = routePair(direct, routeMoveData(folded, "Game.grid", address));
    expect(pair.pairs).toBeDefined();
    expect(pair.pairs?.some((part) => part.edges.length === 2 && part.uncorrelated)).toBe(opaque);
  },
);

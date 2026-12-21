import { expect, it } from "vitest";
import { routeLayout, routeProgram } from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { resetRouteLocalWrites } from "./route-local-reset.js";
import { createRouteValueFacts, deriveRouteValueFacts } from "./route-value-flow.js";

it("should forget local write ownership before the second invocation reads before writing", () => {
  const raw = routeProgram(`module Game;
place(at: $5000) const high: byte[1] = [7];
function touch(): void { let value: byte = peek($D011); poke($C210, value); }
function main(): void { touch(); touch(); poke($C211, peek(word(&high))); }`);
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing reset target");
  const fn = raw.functions.find((item) => item.sourceName === "Game.touch")!;
  const main = raw.functions.find((item) => item.sourceName === "Game.main")!;
  const request = raw.certifiedStorage!.find(
    (item) =>
      item.storageClass === "local" &&
      bindingIdentityKey(item.owner) === bindingIdentityKey(fn.sourceFunction!),
  )!;
  const home = raw.cycleStorage!.homes.find((item) => item.requestId === request.id)!;
  const entryProgram = {
    ...raw,
    cycleStorage: {
      ...raw.cycleStorage!,
      homes: raw.cycleStorage!.homes.map((item) =>
        item === home ? { ...item, address: 0x3000 } : item,
      ),
    },
  };
  // Check lifetime state directly too: exclusion from loaded bytes must not
  // conceal retained ownership that another future initialization rule might use.
  const before = {
    written: 1n,
    ownedWrites: new Map([
      [0x3000, request.id],
      [0xc100, "unrelated"],
    ]),
    constants: new Map([
      ["m:12288", 7],
      ["r:a", 3],
    ]),
  };
  const reset = resetRouteLocalWrites(entryProgram, fn, before, () => 1n);
  expect(reset.written).toBe(0n);
  expect(reset.ownedWrites.has(0x3000)).toBe(false);
  expect(reset.ownedWrites.get(0xc100)).toBe("unrelated");
  expect(reset.constants.has("m:12288")).toBe(false);
  expect(reset.constants.get("r:a")).toBe(3);
  expect(before.ownedWrites.has(0x3000)).toBe(true);
  const moved = {
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instructions: block.instructions.map((instruction) =>
        instruction.operand?.kind === "absolute" && instruction.operand.value === home.address
          ? machineInstruction(
              selected.profile.cpu,
              instruction.opcode,
              "absolute",
              { kind: "absolute", value: 0x3000 },
              [],
              instruction.source,
            )
          : instruction,
      ),
    })),
  };
  expect(moved.blocks).toHaveLength(1);
  const store = moved.blocks[0]!.instructions.find((item) => item.opcode === "sta")!;
  const insertedRead = machineInstruction(
    selected.profile.cpu,
    "lda",
    "absolute",
    { kind: "absolute", value: 0x3000 },
    [],
    store.source,
  );
  const again = {
    ...moved,
    id: fn.id + ".again",
    blocks: moved.blocks.map((block) => ({
      ...block,
      label: block.label + ".again",
      instructions: [insertedRead, ...block.instructions],
    })),
    cycleBlocks: moved.cycleBlocks!.map(
      ([source, labels]) => [source, labels.map((label) => label + ".again")] as const,
    ),
    ...(moved.observerBlocks === undefined
      ? {}
      : {
          observerBlocks: moved.observerBlocks.map(
            ([source, labels]) => [source, labels.map((label) => label + ".again")] as const,
          ),
        }),
  };
  let calls = 0;
  const laidOut = routeLayout({
    ...raw,
    functions: [
      ...raw.functions.map((item) =>
        item === fn
          ? moved
          : item !== main
            ? item
            : {
                ...main,
                blocks: main.blocks.map((block) => ({
                  ...block,
                  instructions: block.instructions.map((instruction) => {
                    if (
                      instruction.opcode !== "jsr" ||
                      instruction.operand?.kind !== "label" ||
                      instruction.operand.label !== moved.id
                    )
                      return instruction;
                    calls++;
                    return calls !== 2
                      ? instruction
                      : { ...instruction, operand: { ...instruction.operand, label: again.id } };
                  }),
                })),
              },
      ),
      again,
    ],
  });
  expect(calls).toBe(2);
  // Keep the normal code layout; only the analysis view puts the local in fill.
  const program = { ...laidOut, cycleStorage: entryProgram.cycleStorage };
  const read = program.functions
    .find((item) => item.id === again.id)!
    .blocks.flatMap((block) => block.instructions)
    .find(
      (instruction) =>
        instruction.opcode === "lda" &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === 0x3000 &&
        JSON.stringify(instruction.source) === JSON.stringify(insertedRead.source),
    )!;
  expect(read).toBeDefined();
  const facts = createRouteValueFacts();
  expect(deriveRouteValueFacts(program, facts, new Set(), { remaining: 200_000 })).toBe(true);
  expect(facts.image![0]).toBeLessThanOrEqual(0x3000);
  expect(facts.image![1]).toBeGreaterThanOrEqual(0x3000);
  expect(facts.reads.get(read)).toMatchObject({ entry: true, earlierWrite: true });
  expect(facts.initialized.has(read)).toBe(false);
});

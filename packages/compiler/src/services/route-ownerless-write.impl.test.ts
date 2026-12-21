import { expect, it } from "vitest";
import {
  routeBranchSource,
  routeLayout,
  routePair,
  routeProgram,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { routeStorageOwners } from "./route-storage-owners.js";
import { createRouteValueFacts, deriveRouteValueFacts } from "./route-value-flow.js";

it.each([false, true])(
  "should taint a fixed home write without its source owner (volatile=%s)",
  (volatile) => {
    const raw = routeProgram(routeBranchSource("", "value != 0", "let value: byte = peek($D011);"));
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing owner-less target");
    const request = raw.certifiedStorage!.find((item) => item.storageClass === "local")!;
    const home = raw.cycleStorage!.homes.find((item) => item.requestId === request.id)!;
    const block = raw.functions[0]!.blocks.find((item) => item.terminator.kind === "branch")!;
    const original = block.instructions.find(
      (instruction) =>
        instruction.opcode === "sta" &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === home.address,
    )!;
    expect(original).toBeDefined();
    const insertedStore = machineInstruction(
      selected.profile.cpu,
      "sta",
      "absolute",
      { kind: "absolute", value: home.address },
      volatile
        ? [
            {
              kind: "write",
              address: { kind: "absolute", value: home.address },
              width: 1,
              volatile: true,
              order: 0,
            },
          ]
        : [],
      volatile ? original.source : null,
    );
    const insertedRead = machineInstruction(
      selected.profile.cpu,
      "lda",
      "absolute",
      { kind: "absolute", value: home.address },
      [],
      original.source,
    );
    const program = routeLayout({
      ...raw,
      functions: raw.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((item) =>
          item !== block
            ? item
            : {
                ...item,
                instructions: [
                  ...item.instructions,
                  machineInstruction(selected.profile.cpu, "lda", "immediate", {
                    kind: "immediate",
                    value: 1,
                  }),
                  insertedStore,
                  insertedRead,
                ],
              },
        ),
      })),
    });
    // The returned layout owns the instruction identities used by flow facts.
    const instructions = program.functions.flatMap((fn) =>
      fn.blocks.flatMap((block) => block.instructions),
    );
    const store = instructions.findLast(
      (instruction) =>
        instruction.opcode === "sta" &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === home.address &&
        JSON.stringify(instruction.source) === JSON.stringify(insertedStore.source) &&
        instruction.memory.some((effect) => effect.kind === "write" && effect.volatile) ===
          volatile,
    )!;
    const read = instructions.findLast(
      (instruction) =>
        instruction.opcode === "lda" &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === home.address &&
        JSON.stringify(instruction.source) === JSON.stringify(insertedRead.source),
    )!;
    expect(store).toBeDefined();
    expect(read).toBeDefined();
    expect(routeStorageOwners(program, { remaining: 200_000 })!.has(store)).toBe(false);
    const facts = createRouteValueFacts();
    expect(deriveRouteValueFacts(program, facts, new Set(), { remaining: 200_000 })).toBe(true);
    expect(facts.produced.has(read)).toBe(true);
    const paired = routePair(program, program);
    expect(paired.pairs).toBeDefined();
    expect(paired.left.inputs.produced.has(read)).toBe(true);
    expect(
      paired.pairs?.some((pair) => pair.baseline.instructions.includes(read) && pair.uncorrelated),
    ).toBe(true);
  },
);

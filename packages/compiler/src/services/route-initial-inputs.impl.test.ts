import { describe, expect, it } from "vitest";
import {
  routeProgram,
  routeLayout,
  routeMoveData,
  routePair,
  routeBranchSource,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { routeCertifiedRead } from "./route-memory.js";

describe("entry storage and placement inputs", () => {
  it("should make a moved uninitialized local opaque", () => {
    const direct = routeProgram(routeBranchSource("", "choice != 0", "let choice: byte;"));
    const request = direct.certifiedStorage!.find((item) => item.storageClass === "local")!;
    expect(request).toBeDefined();
    const home = direct.cycleStorage!.homes.find((item) => item.requestId === request.id)!;
    const certificate = {
      ...direct.cycleStorage!,
      homes: direct.cycleStorage!.homes.map((item) =>
        item === home ? { ...item, address: 0xc300, region: "ram" as const } : item,
      ),
    };
    const candidate = routeLayout({
      ...direct,
      cycleStorage: certificate,
      functions: direct.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((instruction) =>
            instruction.operand?.kind === "absolute" && instruction.operand.value === home.address
              ? {
                  ...instruction,
                  mode: "absolute",
                  operand: { kind: "absolute" as const, value: 0xc300 },
                  memory: instruction.memory.map((effect) => ({
                    ...effect,
                    address:
                      effect.address.kind === "absolute" && effect.address.value === home.address
                        ? { kind: "absolute" as const, value: 0xc300 }
                        : effect.address,
                  })),
                }
              : instruction,
          ),
        })),
      })),
    });
    const paired = routePair(direct, candidate);
    expect(paired.pairs?.some((pair) => pair.edges.length === 2 && pair.uncorrelated)).toBe(true);
    const read = [...paired.right.inputs.reads].find(
      ([instruction, input]) => input.address === 0xc300 && instruction.opcode === "lda",
    )!;
    expect(read?.[1].entry).toBe(true);
    expect(
      routeCertifiedRead(read[0], candidate, paired.right.inputs.initialized.has(read[0])),
    ).toBe(false);
  });

  it("should make a shifted uninitialized global opaque instead of following a later writer", () => {
    const source = routeBranchSource(
      "let choice: byte;",
      "choice != 0",
      "",
      "function later(): void { choice = 7; }",
    ).replace(/\n\}$/u, "\n  later();\n}");
    const program = routeProgram(source);
    const direct = routeMoveData(program, "Game.choice", 0xc100);
    const candidate = routeMoveData(program, "Game.choice", 0xc101);
    const paired = routePair(direct, candidate);
    expect(paired.pairs?.some((pair) => pair.edges.length === 2 && pair.uncorrelated)).toBe(true);
    expect(
      [...paired.right.inputs.reads.values()].some(
        (input) => input.address === 0xc101 && input.entry,
      ),
    ).toBe(true);
    const read = [...paired.right.inputs.reads].find(
      ([instruction, input]) => instruction.opcode === "lda" && input.address === 0xc101,
    )![0];
    expect(routeCertifiedRead(read, candidate, paired.right.inputs.initialized.has(read))).toBe(
      false,
    );
  });

  it("should retain correlation after an initialization dominates the decision", () => {
    const program = routeProgram(
      routeBranchSource("let choice: byte = 0;", "choice != 0", "choice = peek($D012);"),
    );
    const paired = routePair(
      routeMoveData(program, "Game.choice", 0xc100),
      routeMoveData(program, "Game.choice", 0xc101),
    );
    expect(paired.pairs).toBeDefined();
    expect(
      paired.pairs?.filter((pair) => pair.edges.length === 2).every((pair) => !pair.uncorrelated),
    ).toBe(true);
  });

  it("should pair fixed-address uninitialized storage outside both load images", () => {
    const direct = routeProgram(
      routeBranchSource("place(at: $C100) let choice: byte;", "choice != 0"),
    );
    const paired = routePair(direct, direct);
    const decision = paired.pairs?.find((pair) => pair.edges.length === 2);
    expect(decision).toBeDefined();
    expect(decision?.uncorrelated).toBe(false);
    expect(
      [...decision!.inputPairs.keys()].some(
        (instruction) => paired.left.inputs.reads.get(instruction)?.address === 0xc100,
      ),
    ).toBe(true);
  });

  it("should refuse an uninitialized index even when an abs,X load keeps its base", () => {
    const program = routeProgram(
      routeBranchSource("let index: byte; let table: byte[8] = [1,2,3,4,5,6,7,8];", "index != 0"),
    );
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing target");
    const table = program.data.find((item) => item.sourceName === "Game.table")!;
    const readIndex = program.functions[0]!.blocks[0]!.instructions.find(
      (i) =>
        i.opcode === "lda" &&
        i.operand?.kind === "label" &&
        program.data.find(
          (item) => item.id === (i.operand?.kind === "label" ? i.operand.label : ""),
        )?.sourceName === "Game.index",
    )!;
    expect(readIndex).toBeDefined();
    const index = program.data.find((item) => item.sourceName === "Game.index")!;
    const indexed = routeLayout({
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block, position) =>
          position !== 0
            ? block
            : {
                ...block,
                instructions: [
                  {
                    ...machineInstruction(selected.profile.cpu, "ldx", "absolute", {
                      kind: "label",
                      label: index.id,
                    }),
                    source: readIndex.source,
                  },
                  machineInstruction(selected.profile.cpu, "lda", "absolute-x", {
                    kind: "label",
                    label: table.id,
                  }),
                ],
              },
        ),
      })),
    });
    const paired = routePair(
      routeMoveData(indexed, "Game.index", 0xc100),
      routeMoveData(indexed, "Game.index", 0xc101),
    );
    const load = paired.right.program.functions[0]!.blocks[0]!.instructions[1]!;
    expect(paired.right.inputs.before.get(load)?.has("r:x")).toBe(true);
    expect(paired.pairs?.some((pair) => pair.uncorrelated)).toBe(true);
  });
});

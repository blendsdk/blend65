import { describe, expect, it } from "vitest";
import {
  routeProgram,
  routeLayout,
  routeInstructions,
  routePair,
  routeBranchSource,
  routeIRQShared,
  routeDuplicateInput as duplicate,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { routeReadsMemory } from "./route-memory.js";

describe("forward input taint across physical boundaries", () => {
  it("should carry a tainted live entry register into a callee decision", () => {
    const program = routeProgram(
      routeBranchSource(
        "",
        "h(1) != 0",
        "",
        "function h(x: byte): byte { if (x != 0) { return 1; } return 2; }",
      ),
    );
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing target");
    const helper = program.functions.find((fn) => fn.sourceName === "Game.h")!;
    const branch = helper.blocks.find((block) => block.terminator.kind === "branch")!;
    const direct = routeLayout({
      ...program,
      functions: program.functions.map((fn) =>
        fn !== helper
          ? fn
          : {
              ...fn,
              blocks: fn.blocks.map((block) =>
                block !== branch
                  ? block
                  : {
                      ...block,
                      instructions: [
                        machineInstruction(selected.profile.cpu, "cmp", "immediate", {
                          kind: "immediate",
                          value: 0,
                        }),
                      ],
                    },
              ),
            },
      ),
    });
    const candidate = routeInstructions(direct, (instruction) =>
      instruction.opcode === "jsr" &&
      instruction.operand?.kind === "label" &&
      instruction.operand.label === helper.id
        ? [
            {
              ...machineInstruction(selected.profile.cpu, "lda", "absolute", {
                kind: "absolute",
                value: 0xd012,
              }),
              source: instruction.source,
            },
            instruction,
          ]
        : [instruction],
    );
    const paired = routePair(direct, candidate);
    const decision = paired.pairs?.find((pair) =>
      pair.baseline.blocks.some((block) => block.label === branch.label),
    );
    expect(decision).toBeDefined();
    expect(decision?.uncorrelated).toBe(true);
    expect(paired.right.inputs.before.get(decision!.candidate.blocks.at(-1)!)?.has("r:a")).toBe(
      true,
    );
  });

  it("should taint possible RAM after an unresolved store before a later decision", () => {
    const direct = routeProgram(
      routeBranchSource(
        "let choice: byte = 0;",
        "choice != 0",
        "write(); poke($C201, 7);",
        "function write(): void { poke(peekw($C110), peek($D012)); }",
      ),
    );
    const paired = routePair(direct, duplicate(direct, 0xd012));
    expect(paired.pairs?.some((pair) => pair.edges.length === 2 && pair.uncorrelated)).toBe(true);
    const data = direct.data.find((item) => item.sourceName === "Game.choice")!;
    const read = paired.right.program.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .find(
        (instruction) =>
          instruction.opcode === "lda" &&
          instruction.operand?.kind === "label" &&
          instruction.operand.label === data.id,
      )!;
    expect(read).toBeDefined();
    expect(paired.right.inputs.produced.has(read)).toBe(true);
  });

  it("should follow a merged IRQ-shared sample through a global and a callee return", () => {
    const raw = routeProgram(
      routeBranchSource(
        "place(at: $C100) let choice: byte = 0; let payload: byte = 0;",
        "h() != 0",
        "sample(); if (peek($DC00) != 0) { asm_nop(); } poke($C201, 7);",
        `function sample(): void { payload = choice + choice; }
function h(): byte { return payload; }`,
      ),
    );
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing target");
    const choice = raw.data.find((item) => item.sourceName === "Game.choice")!;
    const payload = raw.data.find((item) => item.sourceName === "Game.payload")!;
    const h = raw.functions.find((fn) => fn.sourceName === "Game.h")!;
    const sample = raw.functions.find((fn) => fn.sourceName === "Game.sample")!;
    const span = sample.blocks
      .flatMap((block) => block.instructions)
      .find(
        (instruction) =>
          routeReadsMemory(instruction) &&
          instruction.operand?.kind === "label" &&
          instruction.operand.label === choice.id,
      )!.source;
    // Keep the actual source blocks but use the direct expert byte-add form and
    // returned flags. Anonymous, overlaid staging bytes would independently
    // make this a storage-input test instead of the call-return taint control.
    const shaped = routeLayout({
      ...raw,
      functions: raw.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block, index) => {
          if (fn === sample && index === 0)
            return {
              ...block,
              instructions: [
                {
                  ...machineInstruction(selected.profile.cpu, "lda", "absolute", {
                    kind: "label",
                    label: choice.id,
                  }),
                  source: span,
                },
                machineInstruction(selected.profile.cpu, "clc", "implied", null),
                {
                  ...machineInstruction(selected.profile.cpu, "adc", "absolute", {
                    kind: "label",
                    label: choice.id,
                  }),
                  source: span,
                },
                machineInstruction(selected.profile.cpu, "sta", "absolute", {
                  kind: "label",
                  label: payload.id,
                }),
              ],
            };
          const call = block.instructions.findIndex(
            (instruction) =>
              instruction.opcode === "jsr" &&
              instruction.operand?.kind === "label" &&
              instruction.operand.label === h.id,
          );
          if (call < 0) return block;
          return {
            ...block,
            instructions: block.instructions.filter(
              (instruction, at) =>
                at <= call ||
                !["sta", "lda"].includes(instruction.opcode) ||
                instruction.operand?.kind !== "absolute" ||
                !raw.cycleStorage!.homes.some(
                  (home) =>
                    instruction.operand?.kind === "absolute" &&
                    instruction.operand.value >= home.address &&
                    instruction.operand.value < home.address + home.bytes,
                ),
            ),
          };
        }),
      })),
    });
    const direct = routeIRQShared(shaped, "Game.choice");
    const reads = direct.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .filter(
        (instruction) =>
          routeReadsMemory(instruction) &&
          instruction.operand?.kind === "label" &&
          instruction.operand.label === choice.id,
      );
    expect(reads.length).toBeGreaterThanOrEqual(2);
    const candidate = routeInstructions(direct, (instruction) =>
      instruction === reads[1]
        ? [
            {
              ...machineInstruction(selected.profile.cpu, "asl", "accumulator", null),
              source: instruction.source,
            },
          ]
        : [instruction],
    );
    const paired = routePair(direct, candidate);
    const helper = direct.functions.find((fn) => fn.sourceName === "Game.h")!;
    const decision = paired.pairs?.find(
      (pair) =>
        pair.edges.length === 2 &&
        pair.candidate.instructions.some(
          (instruction) =>
            instruction.opcode === "jsr" &&
            instruction.operand?.kind === "label" &&
            instruction.operand.label === helper.id,
        ),
    );
    expect(decision).toBeDefined();
    expect(decision?.pairedBlocks[1].has(decision.candidate.blocks.at(-1)!)).toBe(true);
    expect(decision?.uncorrelated).toBe(true);
    const returned = helper.blocks
      .flatMap((block) => block.instructions)
      .find(
        (instruction) => instruction.opcode === "lda" && instruction.operand?.kind === "label",
      )!;
    const candidateReturn = candidate.functions
      .find((fn) => fn.id === helper.id)!
      .blocks.flatMap((block) => block.instructions)
      .find(
        (instruction) => instruction.source === returned.source && instruction.opcode === "lda",
      )!;
    expect(paired.right.inputs.produced.has(candidateReturn)).toBe(true);
  });
});

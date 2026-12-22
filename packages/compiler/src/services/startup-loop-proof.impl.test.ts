import { describe, expect, it } from "vitest";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { startupLoopRanges } from "../machine/startup-loop-ranges.js";
import { selectTargetProfile } from "../target/profile.js";
import {
  C64_STARTUP_STATE_ID,
  createC64Startup,
  createC64StartupStateData,
} from "../layout/startup.js";
import { placedWriteDisjoint } from "./entry-loop-memory.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";

/** Place the actual producer blocks with a real main between entry and restore. */
function placed(length = 7, state = 0xc0f0): MachineProgram {
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Expected C64 profile");
  const configuration = {
    displayIndependent: true,
    startupPolicy: "compact-looped" as const,
    borrowedZeroPage: Array.from({ length }, (_, index) => 3 + index),
    initializerLabels: [],
    mainLabel: "main",
  };
  const generated = createC64Startup({ ...configuration, profile: selected.profile });
  if (generated.kind !== "complete") throw new Error(generated.reason);
  let cursor = 0x080d;
  let main: MachineFunction | undefined;
  const blocks = generated.startup.blocks.map((block): MachineBlock => {
    if (block.label === "startup.restore") {
      main = {
        id: "main",
        blocks: [
          {
            label: "main.entry",
            origin: cursor,
            instructions: [],
            terminator: {
              kind: "jump",
              opcode: "jmp",
              target: block.label,
              cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
            },
          },
        ],
      };
      cursor += 3;
    }
    const result = { ...block, origin: cursor };
    cursor +=
      block.instructions.reduce((bytes, step) => bytes + step.cost.bytes, 0) +
      (block.terminator.kind === "branch" ? 2 : block.terminator.kind === "return" ? 1 : 0);
    return result;
  });
  if (!main) throw new Error("Expected returning startup");
  return {
    startup: { ...generated.startup, blocks },
    functions: [main],
    requiredStorage: [],
    c64Startup: configuration,
    data: [createC64StartupStateData(configuration)],
    cycleData: [[C64_STARTUP_STATE_ID, state]],
  };
}

/** Preserve original producer tokens while changing only one final loop body. */
function changeBody(
  program: MachineProgram,
  label: string,
  change: (step: MachineInstruction) => MachineInstruction,
): MachineProgram {
  return {
    ...program,
    startup: {
      ...program.startup,
      blocks: program.startup.blocks.map((block) =>
        block.label !== label ? block : { ...block, instructions: block.instructions.map(change) },
      ),
    },
  };
}

describe("producer-authenticated startup loop ranges", () => {
  it.each([1, 7, 128, 129, 130, 141])("should close both real %i-byte writers", (length) => {
    const program = placed(length);
    const ranges = startupLoopRanges(program, () => true);
    expect([...ranges.values()]).toEqual([
      { start: 0xc0f3, length },
      { start: 3, length },
    ]);
    expect(closedExecutionContext(program)?.stackSafe).toBe(true);
  });

  it.each([0x0103, 0x2003])("should not exempt a real capture range at $%i", (start) => {
    const program = placed(7, start - 3);
    const ranges = startupLoopRanges(program, () => true);
    const writer = program.startup.blocks.find((block) => block.label === "startup.capture")!
      .instructions[1]!;
    expect(ranges.get(writer)).toEqual({ start, length: 7 });
    expect(placedWriteDisjoint(writer, start, 7, program, ranges)).toBe(false);
  });

  it("should refuse a changed seed rather than retaining the original envelope", () => {
    const original = placed();
    const program: MachineProgram = {
      ...original,
      startup: {
        ...original.startup,
        blocks: original.startup.blocks.map((block) => ({
          ...block,
          instructions:
            block.label === "startup.entry"
              ? block.instructions.map((step) =>
                  step.opcode === "ldx" && step.mode === "immediate"
                    ? { ...step, operand: { kind: "immediate" as const, value: 8 } }
                    : step,
                )
              : block.instructions,
        })),
      },
    };
    const writer = program.startup.blocks.find((block) => block.label === "startup.capture")!
      .instructions[1]!;
    const ranges = startupLoopRanges(program, () => true);
    expect(ranges.has(writer)).toBe(false);
    expect(placedWriteDisjoint(writer, 0xc0fa, 1, program, ranges)).toBe(false);
  });

  it.each([7, 130])("should refuse a replaced DEX in either %i-byte loop body", (length) => {
    const original = placed(length);
    for (const label of ["startup.capture", "startup.restore.borrow"]) {
      const program = changeBody(original, label, (step) =>
        step.opcode === "dex" ? { ...step, opcode: "inx" } : step,
      );
      const writer = program.startup.blocks.find((block) => block.label === label)!
        .instructions[1]!;
      expect(startupLoopRanges(program, () => true).has(writer)).toBe(false);
    }
  });

  it.each([7, 130])("should refuse moved STA bases in the %i-byte loop body", (length) => {
    const original = placed(length);
    const label = "startup.capture";
    const writer = original.startup.blocks.find((block) => block.label === label)!.instructions[1]!;
    const operand = writer.operand;
    if (operand?.kind !== "label") throw new Error("Expected actual snapshot operand");
    const base = original.cycleData!.find(([id]) => id === operand.label)![1];
    // A numeric shift is also rejected by the independent destination check.
    // Rebasing to the same final address isolates the original-body obligation:
    // an equal first byte does not authenticate a changed producer recipe.
    for (const replacement of [
      { ...operand, offset: (operand.offset ?? 0) + 1 },
      { kind: "absolute" as const, value: base + (operand.offset ?? 0) },
    ]) {
      const program = changeBody(original, label, (step) =>
        step === writer ? { ...step, operand: replacement } : step,
      );
      const moved = program.startup.blocks.find((block) => block.label === label)!.instructions[1]!;
      expect(startupLoopRanges(program, () => true).has(moved)).toBe(false);
    }
  });

  it.each([7, 130])("should give no range to a duplicated %i-byte startup writer", (length) => {
    const original = placed(length);
    const writer = original.startup.blocks.find(
      (block) => block.label === "startup.restore.borrow",
    )!.instructions[1]!;
    const seed = original.startup.blocks[0]!.instructions.findLast(
      (step) => step.opcode === "ldx",
    )!;
    const program: MachineProgram = {
      ...original,
      functions: [
        ...original.functions.map((fn) => ({
          ...fn,
          blocks: fn.blocks.map((block) => ({
            ...block,
            terminator: {
              kind: "jump" as const,
              opcode: "jmp" as const,
              target: "duplicate-writer",
              cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
            },
          })),
        })),
        {
          id: "duplicate-writer",
          blocks: [
            {
              label: "duplicate-writer.entry",
              origin: 0x3000,
              instructions: [{ ...seed, operand: { kind: "immediate", value: 255 } }, writer],
              terminator: {
                kind: "jump" as const,
                opcode: "jmp" as const,
                target: "startup.restore",
                cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
              },
            },
          ],
        },
      ],
    };
    const blocks = new Map(
      [program.startup, ...program.functions].flatMap((fn) =>
        fn.blocks.map((block) => [block.label, block] as const),
      ),
    );
    expect(guardedLoopWrites(program, blocks, () => true)?.writes.has(writer)).toBe(false);
  });

  it("should not authenticate copied tokens or an outside entry bypassing the seed", () => {
    const original = placed();
    const copied: MachineProgram = {
      ...original,
      startup: {
        ...original.startup,
        startupLoopProofs: original.startup.startupLoopProofs!.map((block) => ({ ...block })),
      },
    };
    expect(startupLoopRanges(copied, () => true).size).toBe(0);
    const entered: MachineProgram = {
      ...original,
      functions: [
        {
          id: "main",
          blocks: [
            {
              label: "main.entry",
              origin: original.functions[0]!.blocks[0]!.origin!,
              instructions: [],
              terminator: {
                kind: "jump",
                opcode: "jmp",
                target: "startup.capture",
                cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
              },
            },
          ],
        },
      ],
    };
    const writer = original.startup.blocks.find((block) => block.label === "startup.capture")!
      .instructions[1]!;
    expect(startupLoopRanges(entered, () => true).has(writer)).toBe(false);
  });
});

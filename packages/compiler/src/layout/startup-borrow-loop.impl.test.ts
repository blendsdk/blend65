import { describe, expect, it } from "vitest";
import type { MachineBlock, MachineInstruction } from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { C64_STARTUP_STATE_ID, createC64Startup } from "./startup.js";

/** Resolve only the two operand forms the real borrowed-byte loop emits. */
function address(instruction: MachineInstruction, state: number): number {
  const operand = instruction.operand;
  if (operand?.kind === "absolute") return operand.value;
  if (operand?.kind === "label" && operand.label === C64_STARTUP_STATE_ID)
    return state + (operand.offset ?? 0);
  throw new Error("Unexpected borrowed-loop address");
}

/**
 * Execute the real emitted LDX/LDA/STA/DEX and branch semantics, independently
 * of any compiler loop-count or range proof. Memory effects are logical byte
 * accesses; indexed read and taken-branch page penalties are counted separately.
 */
function runLoop(
  seed: MachineBlock,
  body: MachineBlock,
  memory: Uint8Array,
  state: number,
  origin: number,
) {
  const load = seed.instructions.findLast((instruction) => instruction.opcode === "ldx");
  if (load?.mode !== "immediate" || load.operand?.kind !== "immediate")
    throw new Error("Expected actual immediate X seed");
  let x = load.operand.value;
  let a = 0;
  let clocks = 2;
  const reads: number[] = [];
  const writes: number[] = [];
  const end = body.terminator;
  if (end.kind !== "branch" || (end.opcode !== "bpl" && end.opcode !== "bne"))
    throw new Error("Expected actual countdown branch");
  const after = origin + body.instructions.reduce((bytes, step) => bytes + step.cost.bytes, 2);
  let iterations = 0;
  for (;;) {
    if (++iterations > 256) throw new Error("Generated countdown did not terminate");
    for (const step of body.instructions) {
      if (step.opcode === "dex" && step.mode === "implied") {
        x = (x - 1) & 255;
        clocks += 2;
      } else if (step.opcode === "lda" && step.mode === "absolute-x") {
        const base = address(step, state);
        const target = (base + x) & 65535;
        reads.push(target);
        a = memory[target]!;
        clocks += 4 + Number(base >> 8 !== target >> 8);
      } else if (step.opcode === "sta" && step.mode === "absolute-x") {
        const target = (address(step, state) + x) & 65535;
        writes.push(target);
        memory[target] = a;
        clocks += 5;
      } else {
        throw new Error(`Unexpected loop instruction ${step.opcode}/${step.mode}`);
      }
    }
    const taken = end.opcode === "bne" ? x !== 0 : (x & 128) === 0;
    clocks += taken ? 3 + Number(origin >> 8 !== after >> 8) : 2;
    if (!taken) break;
  }
  const minimum =
    2 +
    iterations * body.instructions.reduce((sum, step) => sum + step.cost.minCycles, 0) +
    3 * (iterations - 1) +
    2;
  const maximum =
    2 +
    iterations * body.instructions.reduce((sum, step) => sum + step.cost.maxCycles, 0) +
    4 * (iterations - 1) +
    2;
  expect(clocks).toBeGreaterThanOrEqual(minimum);
  expect(clocks).toBeLessThanOrEqual(maximum);
  return { reads, writes, iterations, clocks };
}

describe("generated borrowed-byte countdown coverage", () => {
  it("should refuse a gapped looped capture while retaining the straight-line construction", () => {
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Expected C64 profile");
    const input = {
      profile: selected.profile,
      displayIndependent: true,
      borrowedZeroPage: [3, 5],
      initializerLabels: [],
      mainLabel: "main",
    };
    expect(createC64Startup({ ...input, startupPolicy: "compact-looped" })).toEqual({
      kind: "error",
      reason: "Compact looped startup requires one contiguous borrowed range",
    });
    expect(createC64Startup({ ...input, startupPolicy: "compact-unrolled" }).kind).toBe("complete");
  });

  it.each([1, 7, 128, 129, 130, 141])(
    "should save and restore each of %i bytes exactly once, without touching either preceding byte",
    (length) => {
      const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
      if (selected.kind !== "complete") throw new Error("Expected C64 profile");
      const startup = createC64Startup({
        profile: selected.profile,
        displayIndependent: true,
        startupPolicy: "compact-looped",
        borrowedZeroPage: Array.from({ length }, (_, index) => 3 + index),
        initializerLabels: [],
        mainLabel: "main",
      });
      if (startup.kind !== "complete") throw new Error(startup.reason);
      const block = (label: string) => {
        const found = startup.startup.blocks.find((block) => block.label === label);
        if (!found) throw new Error(`Missing generated ${label}`);
        return found;
      };
      const capture = block("startup.capture");
      const restore = block("startup.restore.borrow");
      const expectedBranch = length <= 129 ? "bpl" : "bne";
      for (const origin of [0x2050, 0x20fb]) {
        const memory = new Uint8Array(65536).fill(0xa5);
        const state = 0xc0f0;
        const expected = Array.from({ length }, (_, index) => (index * 37 + 19) & 255);
        memory.set(expected, 3);
        const saved = runLoop(block("startup.entry"), capture, memory, state, origin);
        expect(saved.iterations).toBe(length);
        expect([...saved.reads].sort((a, b) => a - b)).toEqual(
          Array.from({ length }, (_, index) => 3 + index),
        );
        expect([...saved.writes].sort((a, b) => a - b)).toEqual(
          Array.from({ length }, (_, index) => state + 3 + index),
        );
        expect([...memory.slice(state + 3, state + 3 + length)]).toEqual(expected);
        memory.fill(0, 3, 3 + length);
        const restored = runLoop(block("startup.restore"), restore, memory, state, origin);
        expect(restored.iterations).toBe(length);
        expect([...restored.reads].sort((a, b) => a - b)).toEqual(
          Array.from({ length }, (_, index) => state + 3 + index),
        );
        expect([...restored.writes].sort((a, b) => a - b)).toEqual(
          Array.from({ length }, (_, index) => 3 + index),
        );
        expect([...memory.slice(3, 3 + length)]).toEqual(expected);
        expect(memory[2]).toBe(0xa5);
        expect(memory[state + 2]).toBe(0xa5);
        expect(memory[3 + length]).toBe(0xa5);
        expect(memory[state + 3 + length]).toBe(0xa5);
      }
      expect(capture.terminator).toMatchObject({ opcode: expectedBranch });
      expect(restore.terminator).toMatchObject({ opcode: expectedBranch });
    },
  );
});

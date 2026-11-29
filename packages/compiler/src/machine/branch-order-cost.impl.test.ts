import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { repairMachineBranches } from "./block-layout.js";
import { tryDeferredTargetOrder } from "./branch-order-cost.js";
import { machineInstruction } from "./lower-control.js";
import { hasOnlyPalRasterWait } from "./lower-startup.js";
import { selectedProfile } from "./lowering-test-support.js";
import type { MachineFunction, MachineTerminator } from "./machine-types.js";

const origin = 0x2000;
const residentEnd = 0x9fff;

/** A long first deferred arm makes the second decision need a JMP in oldest-first order. */
function rasterBody(work: number): MachineFunction {
  const cpu = selectedProfile().cpu;
  const nop = machineInstruction(cpu, "nop", "implied", null);
  const repeat = (count: number) => Array.from({ length: count }, () => nop);
  const jumpBack: MachineTerminator = {
    kind: "jump",
    opcode: "jmp",
    target: "poll",
    cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
  };
  const branch = (
    opcode: "bne" | "bcs",
    target: string,
    fallthrough: string,
  ): MachineTerminator => ({
    kind: "branch",
    opcode,
    target,
    fallthrough,
    uses: { flags: [opcode === "bne" ? "z" : "c"], registers: [] },
    cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
  });
  return {
    id: "main",
    blocks: [
      {
        label: "poll",
        instructions: [
          machineInstruction(cpu, "lda", "absolute", { kind: "absolute", value: 0xd012 }),
          machineInstruction(cpu, "eor", "immediate", { kind: "immediate", value: 251 }),
        ],
        terminator: branch("bne", "poll", "tick"),
      },
      {
        label: "tick",
        instructions: repeat(work),
        terminator: branch("bcs", "long", "second"),
      },
      {
        label: "second",
        instructions: [nop],
        terminator: branch("bcs", "short", "back"),
      },
      { label: "back", instructions: [nop], terminator: jumpBack },
      { label: "long", instructions: repeat(130), terminator: jumpBack },
      { label: "short", instructions: [nop], terminator: jumpBack },
    ],
  };
}

describe("fixed-envelope raster branches", () => {
  it.each([
    { work: 24, allowed: false },
    { work: 25, allowed: true },
  ])("admits the smaller order at the exact line boundary: $allowed", ({ work, allowed }) => {
    // The shortest path costs 13 clocks plus two for each work instruction:
    // 61 is too early, 63 cannot re-enter the same PAL line.
    const original = rasterBody(work);
    const oldest = repairMachineBranches(original, origin);
    const newest = repairMachineBranches(original, origin, "newest");
    if (oldest.kind !== "complete" || newest.kind !== "complete")
      throw new Error("Expected both ordinary branch layouts");
    expect(newest.byteLength).toBe(oldest.byteLength - 3);
    const result = tryDeferredTargetOrder(
      original,
      oldest.function,
      oldest.byteLength,
      residentEnd,
    );
    if (allowed) expect(result).toEqual(newest.function);
    else expect(result).toBe(oldest.function);
  });

  it("keeps original order when the old poll retry crosses a page", () => {
    const { blocks } = rasterBody(25);
    const [poll, tick, second, back, long] = blocks;
    if (
      !poll ||
      !tick ||
      !second ||
      !back ||
      !long ||
      poll.terminator.kind !== "branch" ||
      second.terminator.kind !== "branch" ||
      back.terminator.kind !== "jump"
    )
      throw new Error("Expected the branch test graph");
    const repeat = { ...back.terminator, target: tick.label };
    const original: MachineFunction = {
      id: "main",
      blocks: [
        { ...tick, instructions: tick.instructions.slice(0, 1) },
        { ...second, terminator: { ...second.terminator, target: poll.label } },
        { ...back, terminator: repeat },
        { ...long, terminator: repeat },
        { ...poll, terminator: { ...poll.terminator, fallthrough: "work" } },
        { label: "work", instructions: tick.instructions, terminator: repeat },
      ],
    };
    const estimate = repairMachineBranches(original, origin);
    if (estimate.kind !== "complete") throw new Error("Expected a valid original layout");
    const oldPoll = estimate.function.blocks.find(({ label }) => label === poll.label)?.origin;
    if (oldPoll === undefined) throw new Error("Expected a bound poll block");
    const shifted = origin + ((0xf9 - oldPoll + 256) & 0xff);
    const fifo = repairMachineBranches(original, shifted);
    const lifo = repairMachineBranches(original, shifted, "newest");
    if (fifo.kind !== "complete" || lifo.kind !== "complete")
      throw new Error("Expected both placements to fit");
    expect(lifo.byteLength).toBe(fifo.byteLength - 3);
    const pc = (fn: MachineFunction) =>
      fn.blocks.find(({ label }) => label === poll.label)!.origin!;
    expect(pc(fifo.function) & 0xff).toBe(0xf9);
    expect(pc(lifo.function) >>> 8).toBe((pc(lifo.function) + 7) >>> 8);
    expect(tryDeferredTargetOrder(original, fifo.function, fifo.byteLength, residentEnd)).toBe(
      fifo.function,
    );
  });

  it.each([
    { label: "sprite-only", update: "poke($D020, 0);", eligible: true },
    { label: "page-one read", update: "poke($D020, peek($01F0));", eligible: false },
    { label: "VIC interrupt acknowledgement", update: "poke($D019, 1);", eligible: false },
    { label: "VIC interrupt mask", update: "poke($D01A, 1);", eligible: false },
    { label: "VIC interrupt mirror", update: "poke($D059, 1);", eligible: false },
    { label: "multi-byte VIC write", update: "pokew($D01C, 1);", eligible: false },
  ])("checks raw effects in a raster loop: $label", ({ update, eligible }) => {
    const source = `module Game;
function main(): void {
  while (true) {
    while (peek($D012) != 251) {}
    ${update}
  }
}`;
    const { checked } = effectFixture(source, "size", false);
    const main = checked.program.semantic.functions.find(
      ({ id }) => id === checked.program.semantic.main,
    );
    if (main === undefined) throw new Error("Expected a checked main");
    expect(hasOnlyPalRasterWait(checked, main)).toBe(eligible);
  });
});

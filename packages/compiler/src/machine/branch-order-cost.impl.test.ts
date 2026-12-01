import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { placeMachineBlockOrder, repairMachineBranches } from "./block-layout.js";
import { tryDeferredTargetOrder, tryRasterDispatchFallthrough } from "./branch-order-cost.js";
import { machineInstruction } from "./lower-control.js";
import { hasOnlyPalRasterWait } from "./lower-startup.js";
import { selectedProfile } from "./lowering-test-support.js";
import type { MachineBlock, MachineFunction, MachineTerminator } from "./machine-types.js";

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

/** A post-poll long branch with an out-of-line two-block arm and a common join. */
function dispatchLayout(start: number, separateAlias = false) {
  const cpu = selectedProfile().cpu;
  const nop = machineInstruction(cpu, "nop", "implied", null);
  const [poll] = rasterBody(25).blocks;
  if (poll?.terminator.kind !== "branch") throw new Error("Missing test raster poll");
  const jump = (target: string) => ({
    opcode: "jmp" as const,
    target,
    cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
  });
  const long = (opcode: "beq" | "bcs", next: string, target: string): MachineTerminator => ({
    kind: "long-branch",
    opcode,
    fallthrough: next,
    jump: jump(target),
    uses: { registers: [], flags: [opcode === "beq" ? "z" : "c"] },
    cost: { bytes: 5, minCycles: 3, maxCycles: 5 },
  });
  const alias: MachineBlock = {
    label: "arm-alias",
    instructions: [],
    terminator: { kind: "fallthrough", target: "arm" },
  };
  const placed = placeMachineBlockOrder({
    id: "main",
    origin: start,
    blocks: [
      { ...poll, terminator: { ...poll.terminator, fallthrough: "dispatch" } },
      {
        label: "dispatch",
        instructions: [nop],
        terminator: long("beq", "other", "arm"),
      },
      {
        label: "other",
        instructions: Array.from({ length: 130 }, () => nop),
        terminator: { kind: "fallthrough", target: "join" },
      },
      { label: "join", instructions: [nop], terminator: { kind: "jump", ...jump("poll") } },
      ...(separateAlias ? [alias] : []),
      {
        label: "arm",
        instructions: Array.from({ length: 35 }, () => nop),
        terminator: long("bcs", "increment", "join"),
      },
      {
        label: "increment",
        instructions: [nop],
        terminator: { kind: "jump", ...jump("join") },
      },
    ],
  });
  if (placed.kind !== "complete") throw new Error("Expected a complete placed fixture");
  return placed;
}

describe("fixed-envelope raster branches", () => {
  it("shortens only the post-poll dispatch when the isolated arm fits", () => {
    const { function: before, byteLength } = dispatchLayout(origin);
    const after = tryRasterDispatchFallthrough(before, byteLength, residentEnd);
    expect(after).not.toBe(before);
    expect(after.blocks.map(({ label }) => label)).toEqual([
      "poll",
      "dispatch",
      "arm",
      "increment",
      "other",
      "join",
    ]);
    expect(after.blocks[1]?.terminator).toMatchObject({
      kind: "branch",
      opcode: "beq",
      target: "other",
      fallthrough: "arm",
    });
    expect(after.blocks[2]?.instructions).toBe(before.blocks[4]?.instructions);
    expect(after.blocks[2]?.terminator).toBe(before.blocks[4]?.terminator);
  });

  it("keeps the previous body when moving the arm gives the other path a page penalty", () => {
    const { function: before, byteLength } = dispatchLayout(0x20d0);
    expect(tryRasterDispatchFallthrough(before, byteLength, residentEnd)).toBe(before);
  });

  it("keeps the previous body when an alias would be stranded by the move", () => {
    const { function: before, byteLength } = dispatchLayout(origin, true);
    expect(tryRasterDispatchFallthrough(before, byteLength, residentEnd)).toBe(before);
  });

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

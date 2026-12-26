import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { placeMachineBlockOrder, repairMachineBranches } from "./block-layout.js";
import {
  tryDeferredTargetOrder,
  tryRasterDispatchFallthrough,
  trySharedPaletteJoin,
} from "./branch-order-cost.js";
import { machineInstruction } from "./lower-control.js";
import { hasOnlyPalRasterWait } from "./lower-startup.js";
import { selectedProfile } from "./lowering-test-support.js";
import { deriveOptimizationFacts } from "./optimization-facts.js";
import { closeCanonicalReference, closeCanonicalStorage } from "../services/size-selection.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineTerminator,
} from "./machine-types.js";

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

/** Clocks from the end of the raster wait to the end of the last instruction of a route. */
function clocksAlong(fn: MachineFunction, route: readonly string[]): number {
  const byLabel = new Map(fn.blocks.map((block) => [block.label, block]));
  return route.reduce((clocks, label, index) => {
    const { instructions, terminator, origin: start } = byLabel.get(label)!;
    const work = instructions.reduce((sum, { cost }) => sum + cost.minCycles, clocks);
    const next = route[index + 1];
    if (next === undefined || terminator.kind === "fallthrough") return work;
    if (terminator.kind === "jump") return work + 3;
    if (terminator.kind !== "branch" && terminator.kind !== "long-branch")
      throw new Error("Expected a jump or a branch on the route");
    const after = instructions.reduce((sum, { cost }) => sum + cost.bytes, start! + 2);
    const taken = 3 + Number(after >>> 8 !== byLabel.get(next)!.origin! >>> 8);
    // A long branch hops over its own jump, so there the next block is the taken way.
    if (terminator.kind === "long-branch")
      return work + (next === terminator.fallthrough ? taken : 5);
    return work + (next === terminator.target ? taken : 2);
  }, 2);
}

/** One instruction of the selected processor, with an address when its mode takes one. */
function cpuInstruction(opcode: string, mode: string, address?: number): MachineInstruction {
  const operand = address === undefined ? null : ({ kind: "absolute", value: address } as const);
  return machineInstruction(selectedProfile().cpu, opcode, mode, operand);
}

/** The instruction with one recorded byte access. */
function marked(
  instruction: MachineInstruction,
  kind: "read" | "write",
  value: number,
  volatile: boolean,
): MachineInstruction {
  const address = { kind: "absolute", value } as const;
  return { ...instruction, memory: [{ kind, address, width: 1, volatile, order: 0 }] };
}

/**
 * Both placements of a body in which the smaller one makes one branch slower.
 *
 * The block after "late" starts on the last byte of a page in the old order and on the next page
 * in the new one, so the taken branch of "late" costs 4 instead of 3 clocks. "saving" loses a
 * JMP: its two ways cost 2 instead of 3 and 3 instead of 5. `between` lies on the way from the
 * delay to the saving; `writes` names the blocks that end with a store of the border colour. With
 * `before` all of this runs once, on the way to the first wait, and the wait only repeats some
 * work without a write.
 */
function delayedArm(
  writes: readonly string[],
  between: "nothing" | "loop" | "exit" | "endless" | "unreachable" | MachineInstruction,
  before = false,
) {
  const [poll, , second, back, long, short] = rasterBody(30).blocks;
  if (!poll || !second || !back || !long || !short) throw new Error("Expected the test graph");
  if (second.terminator.kind !== "branch" || back.terminator.kind !== "jump")
    throw new Error("Expected the branch test graph");
  const nop = short.instructions[0]!;
  const store = marked(cpuInstruction("sta", "absolute", 0xd020), "write", 0xd020, true);
  const branch = (target: string, fallthrough: string) => ({
    ...second.terminator,
    target,
    fallthrough,
  });
  const jump = (target: string) => ({ ...back.terminator, target });
  // "endless" and "unreachable" do not lie on the way to the saving.
  const aside = between === "endless" || between === "unreachable";
  const to = between === "nothing" || aside ? "saving" : "between";
  const block = (
    label: string,
    instructions: readonly MachineInstruction[],
    terminator: MachineTerminator,
  ): MachineBlock => ({ label, instructions, terminator });
  const middle = (): readonly MachineBlock[] => {
    if (typeof between === "object") return [block("between", [between], jump("saving"))];
    switch (between) {
      case "nothing":
      case "endless":
        return [];
      case "loop":
        // One pass or many: how often it repeats is not known.
        return [
          block("between", [nop], branch("between", "write")),
          block("write", [nop], jump("saving")),
        ];
      case "exit":
        // One way leaves at once, the other one writes first.
        return [
          block("between", [nop], branch("saving", "write")),
          block("write", [nop], jump("saving")),
        ];
      case "unreachable":
        // Three bytes less in front of it move only the end of this branch to the page before.
        return [
          block("nobody", Array(118).fill(nop), branch("write", "between")),
          block("between", [nop], jump("saving")),
          block("write", [nop], jump("saving")),
        ];
    }
  };
  const blocks = [
    // The loop has to lie close to "late", so the function starts with it.
    ...(between === "endless"
      ? [block("start", [nop], branch("poll", "between")), block("between", [nop], jump("between"))]
      : []),
    ...(before ? [] : [poll]),
    { label: "tick", instructions: Array(30).fill(nop), terminator: branch("late", "first") },
    { label: "first", instructions: [nop], terminator: jump(to) },
    ...middle(),
    { label: "saving", instructions: [nop], terminator: branch("short", "back") },
    back,
    {
      label: "late",
      instructions: [nop],
      terminator: branch(between === "endless" ? "between" : to, "rest"),
    },
    { label: "rest", instructions: long.instructions, terminator: jump(to) },
    short,
    ...(before
      ? [
          { ...poll, terminator: { ...poll.terminator, fallthrough: "frame" } },
          { label: "frame", instructions: Array(35).fill(nop), terminator: jump("poll") },
        ]
      : []),
  ].map(
    (block): MachineBlock =>
      writes.includes(block.label)
        ? { ...block, instructions: [...block.instructions, store] }
        : block,
  );
  const original: MachineFunction = { id: "main", blocks };
  const place = (start: number, order?: "newest") => {
    const placed = repairMachineBranches(original, start, order);
    if (placed.kind !== "complete") throw new Error("Expected a placement that fits");
    return placed;
  };
  const rest = (fn: MachineFunction) => fn.blocks.find(({ label }) => label === "rest")!.origin!;
  const start = origin + ((0xff - rest(place(origin).function)) & 0xff);
  const old = place(start);
  const next = place(start, "newest");
  expect(rest(old.function) & 0xff).toBe(0xff);
  expect(rest(next.function) >>> 8).toBe((rest(old.function) >>> 8) + 1);
  expect(next.byteLength).toBe(old.byteLength - 3);
  const result = tryDeferredTargetOrder(original, old.function, old.byteLength, residentEnd);
  return { old: old.function, next: next.function, result };
}

/**
 * Two arms that write the same sprite colours with the two values exchanged. The write
 * behind them makes the first arm run on into it instead of closing with a jump.
 */
const COLOUR_ARMS = `module Game;
function main(): void {
  let swapped: boolean = false;
  while (true) {
    while (peek($D012) != 251) {}
    swapped = !swapped;
    if (swapped) {
      poke($D025, 2); poke($D027, 1); poke($D028, 1); poke($D029, 1); poke($D02A, 1);
    } else {
      poke($D025, 1); poke($D027, 2); poke($D028, 2); poke($D029, 2); poke($D02A, 2);
    }
    poke($D015, 15);
  }
}`;

/**
 * The two compiled colour arms behind three jumps that every frame takes.
 *
 * Sharing the writes moves the 3 clocks of the second arm's closing JMP in front of its writes.
 * It also moves the three landings behind that arm to the page before, so each of the three
 * branches on the way to the colours costs 3 instead of 4 clocks. No colour write comes later.
 */
function colourArms() {
  const { checked } = effectFixture(COLOUR_ARMS, "size", false);
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const storage = closeCanonicalStorage(checked, facts);
  if (storage.kind !== "complete") throw new Error("Expected closed storage");
  const reference = closeCanonicalReference(storage.value);
  if (reference.kind !== "feasible") throw new Error("Expected a feasible build");
  const main = reference.shared.layout.program.functions[0]!;
  const find = (label: string) => main.blocks.find((block) => block.label === label)!;
  const writes = (block: MachineBlock | undefined) =>
    block?.instructions.some(
      ({ opcode, operand }) =>
        opcode === "sta" && operand?.kind === "absolute" && operand.value === 0xd025,
    ) === true;
  const condition = main.blocks.find(
    ({ terminator }) => terminator.kind === "branch" && writes(find(terminator.target)),
  );
  if (condition?.terminator.kind !== "branch") throw new Error("Expected the colour condition");
  const second = find(condition.terminator.target);
  const first = find(condition.terminator.fallthrough);
  if (first.terminator.kind !== "fallthrough") throw new Error("Expected the first arm inline");
  const join = first.terminator.target;

  const [poll, , hop, back] = rasterBody(1).blocks;
  if (poll?.terminator.kind !== "branch" || hop?.terminator.kind !== "branch")
    throw new Error("Expected the test branches");
  if (back?.terminator.kind !== "jump") throw new Error("Expected the test jump");
  const nop = hop.instructions[0]!;
  const branch = hop.terminator;
  const wait: MachineBlock = {
    ...poll,
    terminator: { ...poll.terminator, fallthrough: "leap-1" },
  };
  const jump = (label: string, target: string, work = 0): MachineBlock => ({
    label,
    instructions: Array(work).fill(nop),
    terminator: { ...back.terminator, target } as MachineTerminator,
  });
  /** A branch to a landing behind the arms; its other way leads straight back to the wait. */
  const leap = (index: number, work: number): readonly MachineBlock[] => [
    {
      label: `leap-${index}`,
      instructions: Array(work).fill(nop),
      terminator: { ...branch, target: `land-${index}`, fallthrough: `skip-${index}` },
    },
    jump(`skip-${index}`, "poll"),
  ];
  const place = (start: number) => {
    const placed = placeMachineBlockOrder({
      ...main,
      origin: start,
      blocks: [
        wait,
        ...leap(1, 35),
        ...leap(2, 1),
        ...leap(3, 1),
        condition,
        first,
        jump(join, "poll", 1),
        second,
        jump("land-1", "leap-2"),
        jump("land-2", "leap-3"),
        jump("land-3", condition.label),
      ],
    });
    if (placed.kind !== "complete") throw new Error("Expected a complete placed fixture");
    return placed;
  };
  const landing = (fn: MachineFunction) => fn.blocks.find(({ label }) => label === "land-1")!;
  // The landings start two bytes into a page.
  const start = origin + ((0x102 - (landing(place(origin).function).origin! & 0xff)) & 0xff);
  const { function: before, byteLength } = place(start);
  expect(landing(before).origin! & 0xff).toBe(2);
  const way = ["leap-1", "land-1", "leap-2", "land-2", "leap-3", "land-3", condition.label];
  return { before, byteLength, way, first: first.label, second: second.label };
}

/** Register, value and clock of every sprite colour written along a route. */
function colourWrites(fn: MachineFunction, route: readonly string[]) {
  let value: number | undefined;
  return route.flatMap((label, index) => {
    const block = fn.blocks.find((candidate) => candidate.label === label)!;
    return block.instructions.flatMap(({ opcode, mode, operand }, position) => {
      const number = operand?.kind === "immediate" ? operand.value : undefined;
      if (opcode === "lda") value = mode === "immediate" ? number : undefined;
      if (opcode === "eor")
        value = value === undefined || number === undefined ? undefined : value ^ number;
      if (opcode !== "sta" || operand?.kind !== "absolute" || operand.value < 0xd025) return [];
      const instructions = block.instructions.slice(0, position + 1);
      const upTo = {
        ...fn,
        blocks: fn.blocks.map((other) => (other === block ? { ...block, instructions } : other)),
      };
      return [
        { register: operand.value, value, clock: clocksAlong(upTo, route.slice(0, index + 1)) },
      ];
    });
  });
}

describe("shared sprite colour writes", () => {
  it("replaces the second of two exchanged arms where no colour write comes later", () => {
    const { before, byteLength, way, first, second } = colourArms();
    const after = trySharedPaletteJoin(before, byteLength, residentEnd);
    expect(after).not.toBe(before);
    const placed = placeMachineBlockOrder(after);
    expect(placed.kind === "complete" && placed.byteLength).toBe(byteLength - 18);

    const shared = after.blocks[after.blocks.findIndex(({ label }) => label === first) + 1]!.label;
    const colours = (one: number, others: number) =>
      [0xd025, 0xd027, 0xd028, 0xd029, 0xd02a].map((register, index) => ({
        register,
        value: index === 0 ? one : others,
      }));
    for (const { arm, expected, sooner } of [
      { arm: first, expected: colours(1, 2), sooner: 3 },
      { arm: second, expected: colours(2, 1), sooner: 0 },
    ]) {
      const old = colourWrites(before, [...way, arm]);
      const next = colourWrites(after, [...way, arm, shared]);
      expect(old).toMatchObject(expected);
      expect(next).toEqual(old.map((write) => ({ ...write, clock: write.clock - sooner })));
    }
  });
});

describe("writes behind a raster wait", () => {
  // The clocks are worked out by hand. The wait's own exit costs 2, "tick" 30 NOPs = 60, a NOP 2,
  // the store 4, a taken branch 3 or 4, one that is not taken 2.
  it.each([
    {
      name: "refuses a delay before the write that is won back after it",
      writes: ["saving"],
      between: "nothing",
      route: ["tick", "late", "saving"],
      // 2 + 60+3 + 2+3 + 2+4 = 76, and the branch of "late" costs one more in the new order.
      clocks: [76, 77],
      allowed: false,
    },
    {
      name: "allows the same delay after the last write",
      writes: ["tick"],
      between: "nothing",
      route: ["tick"],
      // 2 + 60+4: the delay only starts after the write.
      clocks: [66, 66],
      allowed: true,
    },
    {
      name: "allows a delay that is won back before the write",
      writes: ["back"],
      between: "nothing",
      route: ["tick", "late", "saving", "back"],
      // 2 + 60+3 + 2+3 + 2+3 + 2+4 = 81 against 2 + 60+3 + 2+4 + 2+2 + 2+4 = 81.
      clocks: [81, 81],
      allowed: true,
    },
    {
      name: "refuses a delayed write behind a nested loop",
      writes: ["write"],
      between: "loop",
      route: ["tick", "late", "between", "between", "write"],
      // Two passes: 2 + 60+3 + 2+3 + 2+3 + 2+2 + 2+4 = 85. Every number of passes adds the same.
      clocks: [85, 86],
      allowed: false,
    },
    {
      name: "allows a write behind that loop once the delay is won back",
      writes: ["back"],
      between: "loop",
      route: ["tick", "late", "between", "write", "saving", "back"],
      // 2 + 60+3 + 2+3 + 2+2 + 2 + 2+3 + 2+4 = 87 against 2 + 60+3 + 2+4 + 2+2 + 2 + 2+2 + 2+4 = 87.
      clocks: [87, 87],
      allowed: true,
    },
    {
      name: "refuses a later wait although the only write is on time",
      writes: ["short"],
      between: "loop",
      route: ["tick", "late", "between", "write", "saving", "back"],
      // Here "late" itself starts on the next page too, so the branch to it also costs one more:
      // 2 + 60+3 + 2+3 + 2+2 + 2 + 2+3 + 2 = 83 against 2 + 60+4 + 2+4 + 2+2 + 2 + 2+2 + 2 = 84.
      // The write in "short" keeps its clock, but this way goes straight to the next wait.
      clocks: [83, 84],
      allowed: false,
    },
    {
      name: "refuses a delayed write that an early exit skips",
      writes: ["write"],
      between: "exit",
      route: ["tick", "late", "between", "write"],
      // 2 + 60+3 + 2+3 + 2+2 + 2+4 = 80; the way that skips the write would be fine.
      clocks: [80, 81],
      allowed: false,
    },
    {
      name: "refuses a delayed write in a loop that never waits again",
      writes: ["between"],
      between: "endless",
      route: ["tick", "late", "between", "between"],
      // Two turns: 2 + 60+3 + 2+3 + 2+4+3 + 2+4 = 85. Every turn comes one later.
      clocks: [85, 86],
      allowed: false,
    },
    {
      name: "allows a delayed loop that never waits again and shows nothing",
      writes: [],
      between: "endless",
      route: ["tick", "late", "between", "between"],
      // 2 + 60+3 + 2+3 + 2+3 + 2 = 77.
      clocks: [77, 78],
      allowed: true,
    },
    {
      name: "allows a delayed write that cannot be reached",
      writes: ["write"],
      between: "unreachable",
      route: ["nobody", "write"],
      // 2 + 236+3 + 2+4 = 247, and one more in the new order; but nothing leads to "nobody".
      clocks: [247, 248],
      allowed: true,
    },
    {
      name: "refuses a delayed write on the way to the first wait",
      writes: ["saving"],
      between: "nothing",
      before: true,
      route: ["tick", "late", "saving"],
      // As in the first case, only without a wait in front of "tick".
      clocks: [76, 77],
      allowed: false,
    },
    {
      name: "allows a delay after the last write on the way to the first wait",
      writes: ["tick"],
      between: "nothing",
      before: true,
      route: ["tick"],
      clocks: [66, 66],
      allowed: true,
    },
  ] as const)("$name", ({ writes, between, route, clocks, allowed, ...way }) => {
    const { old, next, result } = delayedArm(writes, between, "before" in way);
    expect([clocksAlong(old, route), clocksAlong(next, route)]).toEqual(clocks);
    if (allowed) expect(result).toEqual(next);
    else expect(result).toBe(old);
  });
});

describe("work on a delayed way behind a raster wait", () => {
  it.each([
    // A variable placed in screen memory is written without a hardware mark.
    { name: "a write to screen memory", work: ["sta", "absolute-x", 0x0400], clocks: 5 },
    { name: "a write through a pointer", work: ["sta", "indirect-indexed-y", 0x10], clocks: 6 },
    { name: "a write to the processor port", work: ["sta", "zero-page", 0x01], clocks: 3 },
    {
      name: "a zero-page write that can wrap to $01",
      work: ["sta", "zero-page-x", 0x10],
      clocks: 4,
    },
    { name: "a push to the stack", work: ["pha", "implied"], clocks: 3 },
    { name: "a call", work: ["jsr", "absolute", 0x3000], clocks: 6 },
    { name: "switching interrupts off", work: ["sei", "implied"], clocks: 2 },
    { name: "a software interrupt", work: ["brk", "implied"], clocks: 7 },
    { name: "the end of an interrupt", work: ["rti", "implied"], clocks: 6 },
    // The sprite collisions so far; a later read can include one more.
    { name: "a marked read", work: ["lda", "absolute", 0xd01e], clocks: 4, effect: "read" },
    // Nothing in the instruction itself shows this write, only what is recorded with it.
    { name: "a write that is only recorded", work: ["nop", "implied"], clocks: 2, effect: "write" },
    {
      name: "an ordinary zero-page write",
      work: ["sta", "zero-page", 0x10],
      clocks: 3,
      allowed: true,
    },
    { name: "an ordinary read", work: ["lda", "absolute-x", 0x3000], clocks: 4, allowed: true },
  ] as const)("judges $name", ({ work, clocks, ...row }) => {
    const [opcode, mode, address] = work;
    const plain = cpuInstruction(opcode, mode, address);
    const effect = "effect" in row ? row.effect : undefined;
    const instruction =
      effect === undefined
        ? plain
        : marked(plain, effect, effect === "read" ? 0xd01e : 0x0400, effect === "read");
    const { old, next, result } = delayedArm([], instruction);
    // 2 + 60+3 + 2+3 = 70 up to this instruction, and one more in the new order.
    const route = ["tick", "late", "between"];
    expect([clocksAlong(old, route), clocksAlong(next, route)]).toEqual([70 + clocks, 71 + clocks]);
    if ("allowed" in row) expect(result).toEqual(next);
    else expect(result).toBe(old);
  });
});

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
    { target: "second", kind: "a route that still gets shorter", allowed: true },
    { target: "long", kind: "a loop of its own", allowed: false },
  ])("prices a branch that now crosses a page as part of $kind", ({ target, allowed }) => {
    const [poll, tick, second, back, long, short] = rasterBody(30).blocks;
    if (
      !poll ||
      !tick ||
      !second ||
      !back ||
      !long ||
      !short ||
      tick.terminator.kind !== "branch" ||
      second.terminator.kind !== "branch" ||
      back.terminator.kind !== "jump"
    )
      throw new Error("Expected the branch test graph");
    // With "short" in front of it, "long" starts one byte later and its own branch
    // then ends on the next page. "second" saves one or two clocks on every way on.
    const original: MachineFunction = {
      id: "main",
      blocks: [
        poll,
        { ...tick, terminator: { ...tick.terminator, fallthrough: "first" } },
        {
          label: "first",
          instructions: short.instructions,
          terminator: { ...back.terminator, target: "second" },
        },
        second,
        back,
        {
          label: "long",
          instructions: short.instructions,
          terminator: { ...second.terminator, target, fallthrough: "rest" },
        },
        {
          label: "rest",
          instructions: long.instructions,
          terminator: { ...back.terminator, target: "second" },
        },
        short,
      ],
    };
    const branchEnd = (fn: MachineFunction) =>
      fn.blocks.find(({ label }) => label === "long")!.origin! + 3;
    const estimate = repairMachineBranches(original, origin);
    if (estimate.kind !== "complete") throw new Error("Expected a valid original layout");
    const shifted = origin + ((0xff - branchEnd(estimate.function)) & 0xff);
    const oldest = repairMachineBranches(original, shifted);
    const newest = repairMachineBranches(original, shifted, "newest");
    if (oldest.kind !== "complete" || newest.kind !== "complete")
      throw new Error("Expected both placements to fit");
    expect(newest.byteLength).toBe(oldest.byteLength - 3);
    expect(branchEnd(oldest.function) & 0xff).toBe(0xff);
    expect(branchEnd(newest.function) & 0xff).toBe(0x00);
    const result = tryDeferredTargetOrder(
      original,
      oldest.function,
      oldest.byteLength,
      residentEnd,
    );
    if (allowed) expect(result).toEqual(newest.function);
    else expect(result).toBe(oldest.function);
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

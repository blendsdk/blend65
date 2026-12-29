import { describe, expect, it } from "vitest";
import { body, codeBytes, placedProgram } from "../../test-support/placed-program.js";
import { lateFunctions } from "../services/final-shape.js";
import { repairMachineBranches } from "./block-layout.js";
import { followFarBranches } from "./branch-order-cost.js";
import type { MachineFunction, MachineProgram } from "./machine-types.js";

const memory = { bytes: new Set<number>(), privateBytes: new Map() };
const nothing = { edits: [], tails: [] };

/** One body, with branches as the ordinary placement leaves them and as the step makes them. */
function both(text: string, origin = 0x2000) {
  const fn = body("main", text);
  const [before, after] = [false, true].map((follow) => placedProgram([fn], { origin, follow }));
  return { before: before!, after: after!, saved: codeBytes(before!) - codeBytes(after!) };
}
const order = ({ functions }: MachineProgram) => functions[0]!.blocks.map(({ label }) => label);
const ends = ({ functions }: MachineProgram) =>
  new Map(functions[0]!.blocks.map(({ label, terminator }) => [label, terminator.kind]));

describe("far branch targets", () => {
  it("stand behind their branch where nothing falls into them", () => {
    const { before, after, saved } = both(
      `start: lda $10; bne far else near
       near: 130 x nop; jmp start
       far: lda #1; jmp start`,
    );
    expect(ends(before).get("start")).toBe("long-branch");
    expect(order(after)).toEqual(["start", "far", "near"]);
    expect(ends(after).get("start")).toBe("branch");
    expect(saved).toBe(3);
  });

  it("bring along what they fall into", () => {
    const { after, saved } = both(
      `start: lda $10; bne far else near
       near: 130 x nop; jmp start
       far: lda #1; -> more
       more: inx; jmp start`,
    );
    expect(order(after)).toEqual(["start", "far", "more", "near"]);
    expect(saved).toBe(3);
  });

  it("get a short way back as well", () => {
    const { before, after, saved } = both(
      `start: ldx #0; -> head
       head: inx; beq body else out
       out: 130 x nop; rts
       body: lda $11; beq head else rest
       rest: inx; jmp head`,
    );
    expect([...ends(before).values()].filter((kind) => kind === "long-branch")).toHaveLength(2);
    expect([...ends(after).values()]).not.toContain("long-branch");
    expect(saved).toBe(6);
  });

  it("stay when they are too long to jump past", () => {
    // Behind the branch, the target would push the other way out of reach instead. That "far" then
    // gets a short way back does not count: the way to "near" would become the slow one.
    const { before, after } = both(
      `start: lda $10; bne far else near
       near: 130 x nop; jmp start
       far: 100 x nop; lda $11; beq start else rest
       rest: 40 x nop; jmp start`,
    );
    expect([...ends(before).values()].filter((kind) => kind === "long-branch")).toHaveLength(2);
    expect(order(after)).toEqual(order(before));
  });

  it("stay when other code falls into them", () => {
    const { before, after } = both(
      `start: lda $10; bne far else near
       near: 130 x nop; -> before
       before: inx; -> far
       far: lda #1; jmp start`,
    );
    expect(ends(before).get("start")).toBe("long-branch");
    expect(order(after)).toEqual(order(before));
  });

  it("stay when another branch would no longer reach its own target", () => {
    // Behind "start" there is room for "far" only by moving "back" out of reach of "near".
    const { before, after } = both(
      `start: lda $10; bne far else near
       near: lda $11; beq back else rest
       rest: 124 x nop; jmp start
       back: jmp start
       far: 20 x nop; lda $12; beq near else out
       out: jmp start`,
    );
    for (const [program, kinds] of [
      [before, ends(before)],
      [after, ends(after)],
    ] as const) {
      const [fn] = program.functions;
      const at = new Map(fn!.blocks.map(({ label, origin }) => [label, origin!]));
      for (const { label, origin, instructions, terminator } of fn!.blocks) {
        if (kinds.get(label) !== "branch" || terminator.kind !== "branch") continue;
        const next = instructions.reduce((sum, { cost }) => sum + cost.bytes, origin! + 2);
        const distance = at.get(terminator.target)! - next;
        expect(distance).toBeGreaterThanOrEqual(-128);
        expect(distance).toBeLessThanOrEqual(127);
      }
    }
  });

  it("leave the jump into the next function at the end", () => {
    const fn = body(
      "main",
      `start: lda $10; bne far else near
       near: 130 x nop; jmp start
       far: lda #1; jmp other`,
    );
    const closing = (one: MachineFunction): MachineFunction => ({
      ...one,
      blocks: one.blocks.map((block) =>
        block.label === "far" && block.terminator.kind === "jump"
          ? { ...block, terminator: { ...block.terminator, continuation: true } }
          : block,
      ),
    });
    const placed = repairMachineBranches(closing(fn), 0x2000);
    if (placed.kind === "error") throw new Error(placed.reason);
    expect(followFarBranches(placed)).toBe(placed);
  });
});

describe("clocks around a raster wait", () => {
  const FRAME = `poll: lda $d012; eor #251; bne poll else pick
    pick: lda $10; bne right else left
    left: lda #1; 5 x nop; sta $11; -> join
    join: lda $12; beq skip else more
    more: 100 x nop; -> skip
    skip: sta $d020; 30 x nop; jmp poll
    right: lda #2; nop; nop; sta $11; jmp join`;

  /** Clocks from the end of the wait to the border colour and to the next wait, for each way. */
  function arrivals({ functions }: MachineProgram): ReadonlyMap<string, number> {
    const blocks = new Map(functions[0]!.blocks.map((block) => [block.label, block]));
    const found = new Map<string, number>();
    const follow = (label: string, way: string, clocks: number): void => {
      if (label === "poll") {
        found.set(`poll by ${way}`, clocks);
        return;
      }
      const { origin, instructions, terminator } = blocks.get(label)!;
      let [now, pc] = [clocks, origin!];
      for (const { cost, operand } of instructions) {
        now += cost.minCycles;
        pc += cost.bytes;
        if (operand?.kind === "absolute" && operand.value === 0xd020)
          found.set(`colour by ${way}`, now);
      }
      const go = (to: string, price: number) => follow(to, `${way} ${to}`, now + price);
      if (terminator.kind === "return") found.set(`return by ${way}`, now + 6);
      if (terminator.kind === "jump" || terminator.kind === "fallthrough")
        go(terminator.target, terminator.kind === "jump" ? 3 : 0);
      if (terminator.kind !== "branch" && terminator.kind !== "long-branch") return;
      const short = terminator.kind === "branch";
      const taken = short ? terminator.target : terminator.fallthrough;
      go(taken, 3 + Number((pc + 2) >> 8 !== blocks.get(taken)!.origin! >> 8));
      go(short ? terminator.fallthrough : terminator.jump.target, short ? 2 : 5);
    };
    follow("pick", "", 0);
    return found;
  }

  it("may cost a single way one clock in `size`, but never the longest one", () => {
    const seen = new Set<string>();
    for (let origin = 0x2000; origin < 0x2100; origin += 1) {
      const { before, after, saved } = both(FRAME, origin);
      expect(saved).toBe(3);
      const [old, now] = [arrivals(before), arrivals(after)];
      expect([...now.keys()].sort()).toEqual([...old.keys()].sort());
      const latest = (all: ReadonlyMap<string, number>, goal: string) =>
        Math.max(...[...all].filter(([way]) => way.startsWith(goal)).map(([, clocks]) => clocks));
      const never = [...old].every(([way, clocks]) => now.get(way)! <= clocks);
      const longest = ["colour", "poll"].every((goal) => latest(now, goal) <= latest(old, goal));
      const timed = new Set(["main"]);
      const at = `$${origin.toString(16)}`;
      const late = (size: boolean) =>
        lateFunctions(before, after, nothing, memory, { size, timed });
      expect(late(false), `speed at ${at}`).toEqual(never ? [] : ["main"]);
      expect(late(true), `size at ${at}`).toEqual(never || longest ? [] : ["main"]);
      seen.add(`${never} ${longest}`);
    }
    // All three cases really occur: nothing later, one way later, the longest way later.
    expect([...seen].sort()).toEqual(["false false", "false true", "true true"]);
  });

  it("may not cost any way a clock when the program reads a second clock as well", () => {
    const accepted = (text: string) =>
      Array.from({ length: 256 }, (_, at) => both(text, 0x2000 + at)).filter(
        ({ before, after }) => {
          const [old, now] = [arrivals(before), arrivals(after)];
          const later = [...old].some(([way, clocks]) => now.get(way)! > clocks);
          const rule = { size: true, timed: new Set(["main"]) };
          return later && lateFunctions(before, after, nothing, memory, rule)?.length === 0;
        },
      );
    expect(accepted(FRAME).length).toBeGreaterThan(0);
    // A sprite collision can tell the ways apart, so the longest way does not speak for the others.
    expect(accepted(FRAME.replace("lda $12", "lda $d01e"))).toEqual([]);
  });

  it("may not cost a clock without such a wait", () => {
    // The same work in a function that something timed calls: its longest way proves nothing, because
    // the caller may be in a hurry on another one.
    const called = FRAME.slice(FRAME.indexOf("pick:")).replace("jmp poll", "rts");
    const later = Array.from({ length: 256 }, (_, at) => both(called, 0x2000 + at)).filter(
      ({ before, after }) => {
        const [old, now] = [arrivals(before), arrivals(after)];
        return [...old].some(([way, clocks]) => now.get(way)! > clocks);
      },
    );
    expect(later.length).toBeGreaterThan(0);
    for (const { before, after } of later) {
      const late = (timed: readonly string[]) =>
        lateFunctions(before, after, nothing, memory, {
          size: true,
          timed: new Set(timed),
        });
      expect([late(["main"]), late([])]).toEqual([["main"], []]);
    }
  });
});

import { describe, expect, it } from "vitest";
import { body, codeBytes, instruction, placedProgram } from "../../test-support/placed-program.js";
import { lateFunctions } from "../services/final-shape.js";
import { slowerFunctions } from "../services/known-values-timing.js";
import { timedFunctions } from "../services/timed-functions.js";
import { joinEqualTails, labelsWithOffset } from "./equal-tails.js";
import type { TailRule } from "./equal-tails.js";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile } from "./lowering-test-support.js";
import type { MachineFunction, MachineInstruction, MachineProgram } from "./machine-types.js";

const { cpu } = selectedProfile();
const memory = { bytes: new Set<number>(), privateBytes: new Map() };
const anything: TailRule = { joins: () => "returns", fixed: new Set() };
const relaxed = { size: true, timed: new Set<string>() };

/** Join, place again, and let the independent check say which functions got slower, if all is well. */
function joined(before: MachineProgram, rule: TailRule = anything) {
  const { program, ...joins } = joinEqualTails(before, cpu, rule);
  const after = placedProgram(program.functions, { origin: before.functions[0]!.origin! });
  return {
    ...joins,
    after,
    saved: codeBytes(before) - codeBytes(after),
    late: (timing: Parameters<typeof lateFunctions>[4] = relaxed) =>
      lateFunctions(before, after, joins, memory, timing),
  };
}

const text = ({ opcode, operand }: MachineInstruction) =>
  `${opcode} ${operand?.kind === "immediate" ? "#" : ""}${operand !== null && "value" in operand ? operand.value : ""}`;
const block = (program: MachineProgram, label: string) =>
  program.functions.flatMap(({ blocks }) => blocks).find((one) => one.label === label)!;
const change = (
  program: MachineProgram,
  edit: (one: MachineFunction["blocks"][number]) => MachineFunction["blocks"][number],
): MachineProgram => ({
  ...program,
  functions: program.functions.map((fn) => ({ ...fn, blocks: fn.blocks.map(edit) })),
});

/** Two ways to one place; the second one jumps there. */
const twoWays = (first: string, second: string, rest = "20 x nop; rts") =>
  placedProgram([
    body(
      "main",
      `start: lda $10; beq other else one
       one: ${first}; -> next
       next: ${rest}
       other: ${second}; jmp next`,
    ),
  ]);

const colours = (one: number, others: number) =>
  `lda #${one}; sta $d025; lda #${others}; sta $d027; sta $d028`;

describe("equal ends of code", () => {
  it("shares them once, and every path still runs what it ran", () => {
    const before = twoWays(
      "lda #1; sta $3000; sta $3001; sta $3002",
      "lda #9; sta $3000; sta $3001; sta $3002",
    );
    const { tails, edits, after, saved, late } = joined(before);
    expect(tails).toHaveLength(1);
    expect(edits).toEqual([]);
    expect(saved).toBe(9);
    expect(block(after, tails[0]!.label).instructions.map(text)).toEqual([
      "sta 12288",
      "sta 12289",
      "sta 12290",
    ]);
    expect(late()).toEqual([]);
  });

  it("takes a whole block when nothing in front of its end differs", () => {
    const before = placedProgram([
      body(
        "main",
        `start: lda $10; beq zero else more
         more: cmp #1; beq last else one
         one: lda #7; sta $3000; jmp next
         zero: 9 x nop; -> next
         next: rts
         last: lda #7; sta $3000; jmp next`,
      ),
    ]);
    const { tails, saved, late } = joined(before);
    expect(tails[0]!.arms.map(({ at }) => at)).toContain(0);
    expect(saved).toBeGreaterThan(0);
    expect(late()).toEqual([]);
  });

  it.each([
    ["another address", "sta $3000", "sta $3001"],
    ["another register", "sta $3000", "stx $3000"],
    ["hardware accesses in another order", "sta $d020; sta $d021", "sta $d021; sta $d020; nop"],
    ["a push", "pha", "pha"],
    ["switched interrupts", "sei", "sei"],
  ])("leaves %s alone", (_name, first, second) => {
    const before = twoWays(first, second);
    expect(joined(before).tails).toEqual([]);
  });

  it("shares two equal blocks also when they are shorter than a jump", () => {
    // Nothing is left of the second block, so the branch goes to the shared code itself.
    const before = placedProgram([
      body("main", "start: lda $10; beq b else a\na: ldx #1; rts\nb: ldx #1; rts"),
    ]);
    const { saved, late } = joined(before);
    expect([saved, late()]).toEqual([3, []]);
  });

  it("shares a return only where that saves bytes and may cost clocks", () => {
    const returns = (end: string) =>
      placedProgram([
        body(
          "main",
          `start: lda $10; beq b else a\na: ldx #1; ${end}; rts\nb: ldx #2; ${end}; rts`,
        ),
      ]);
    // An `RTS` becomes a `JMP`: two bytes more, so three equal bytes save one and two save none.
    expect(joined(returns("iny; iny")).tails).toEqual([]);
    expect(joined(returns("iny; sta $10")).saved).toBe(1);
    expect(joined(returns("iny; sta $10"), { ...anything, joins: () => "jumps" }).tails).toEqual(
      [],
    );
    expect(joined(returns("iny; sta $10"), { ...anything, joins: () => "nothing" }).tails).toEqual(
      [],
    );
  });

  it("leaves a store alone that a published time relies on", () => {
    const before = twoWays("lda #1; sta $3000,x; sta $3100", "lda #9; sta $3000,x; sta $3100");
    const store = block(before, "other").instructions[1]!;
    const { tails, after } = joined(before, { ...anything, fixed: new Set([store]) });
    expect(block(after, tails[0]!.label).instructions.map(text)).toEqual(["sta 12544"]);
  });

  it("leaves a block alone that a proof names", () => {
    const before = twoWays("lda #1; sta $3000", "lda #9; sta $3000");
    const proof = { block: "other" };
    const [main] = before.functions;
    const named = { ...before, functions: [{ ...main!, retainedByteCapture: proof as never }] };
    expect(joined(named).tails).toEqual([]);
  });

  it("does not let the way into a loop share with the way round it", () => {
    const loop = (inside: string) =>
      placedProgram([
        body(
          "main",
          `start: lda #0; sta $3000; -> head
           head: inx; beq out else again
           again: ${inside}; sta $3000; jmp head
           out: rts`,
        ),
      ]);
    expect(joined(loop("lda #5")).tails).toEqual([]);
    // Two ways round the same loop may share.
    const { tails, late } = joined(
      placedProgram([
        body(
          "main",
          `start: ldx #0; -> head
           head: inx; beq out else again
           again: lda $10; beq b else a
           a: lda #5; sta $3000; jmp head
           b: lda #6; sta $3000; jmp head
           out: rts`,
        ),
      ]),
    );
    expect(tails).toHaveLength(1);
    expect(late()).toEqual([]);
  });

  it("compares 64 blocks for one place, and leaves the others as they are", () => {
    const count = 70;
    const lines = Array.from({ length: count }, (_, at) => [
      `t${at}: lda $${(at + 16).toString(16)}; beq a${at} else ${at + 1 < count ? `t${at + 1}` : "end"}`,
      `a${at}: ldx #${at}; sta $3000; jmp end`,
    ]);
    const before = placedProgram([body("main", [...lines.flat(), "end: rts"].join("\n"))]);
    const { tails, late } = joined(before);
    expect(tails.map(({ arms }) => arms.length)).toEqual([64]);
    expect(late()).toEqual([]);
  });
});

describe("a stored constant that differs", () => {
  it("comes to the shared stores in another register", () => {
    const before = twoWays(colours(1, 2), colours(2, 1), "ldx #0; ldy #0; rts");
    const { tails, edits, after, saved, late } = joined(before);
    expect(edits).toHaveLength(2);
    expect(saved).toBe(9);
    expect(block(after, tails[0]!.label).instructions.map(text)).toEqual([
      "stx 53285",
      "sta 53287",
      "sta 53288",
    ]);
    expect(block(after, "other").instructions.map(text)).toEqual(["ldx #2", "lda #1"]);
    expect(late()).toEqual([]);
  });

  it("takes Y while X is still read, and stays when both are", () => {
    const x = joined(twoWays(colours(1, 2), colours(2, 1), "stx $3000; ldy #0; rts"));
    expect(x.edits.map(({ after }) => after[0]!.opcode)).toEqual(["ldy", "ldy"]);
    expect(x.late()).toEqual([]);
    const both = joined(twoWays(colours(1, 2), colours(2, 1), "stx $3000; sty $3001; rts"));
    expect(both.edits).toEqual([]);
    expect(both.saved).toBe(6);
  });

  it("is refused by the check in a register that is still read", () => {
    const dead = twoWays(colours(1, 2), colours(2, 1), "ldx #0; ldy #0; rts");
    const { tails, edits, after } = joined(dead);
    expect(edits[0]!.after[0]!.opcode).toBe("ldx");
    const reads = (program: MachineProgram) =>
      change(program, (one) =>
        one.label === "next"
          ? { ...one, instructions: [instruction("stx $10"), ...one.instructions.slice(1)] }
          : one,
      );
    expect(lateFunctions(dead, after, { edits, tails }, memory, relaxed)).toEqual([]);
    expect(
      lateFunctions(reads(dead), reads(after), { edits, tails }, memory, relaxed),
    ).toBeUndefined();
  });

  it("is refused by the check when the flags come from the other constant", () => {
    // `ldx` last would leave its own N and Z for the branch behind the shared code.
    const before = twoWays(
      colours(0, 2),
      colours(2, 0),
      "beq far else near\nfar: ldx #0; ldy #0; rts\nnear: ldx #1; ldy #1; rts",
    );
    const { tails, edits, after } = joined(before);
    expect(edits).toHaveLength(2);
    expect(lateFunctions(before, after, { edits, tails }, memory, relaxed)).toEqual([]);
    const swapped = edits.map((edit) => ({
      ...edit,
      after: [edit.after[1]!, edit.after[0]!, ...edit.after.slice(2)],
    }));
    const wrong = change(after, (one) =>
      one.instructions[0]?.opcode === "ldx" && one.instructions[1]?.opcode === "lda"
        ? { ...one, instructions: [one.instructions[1], one.instructions[0]] }
        : one,
    );
    expect(
      lateFunctions(before, wrong, { edits: swapped, tails }, memory, relaxed),
    ).toBeUndefined();
  });
});

describe("a block that some instruction enters at an offset", () => {
  const before = twoWays("lda #1; sta $d020; sta $d021", "lda #9; sta $d020; sta $d021");
  /** The same program in which the first block reads the start or the third byte of `other`. */
  const reading = (offset: number) =>
    change(before, (one) =>
      one.label === "start"
        ? {
            ...one,
            instructions: [
              machineInstruction(cpu, "lda", "absolute", { kind: "label", label: "other", offset }),
            ],
          }
        : one,
    );

  it("keeps all its code, and its start may be named as before", () => {
    expect([...labelsWithOffset(reading(2))]).toEqual(["other"]);
    expect(joinEqualTails(reading(2), cpu, anything).tails).toEqual([]);
    expect([...labelsWithOffset(reading(0))]).toEqual([]);
    expect(joinEqualTails(reading(0), cpu, anything).tails).toHaveLength(1);
  });

  it("is refused by the check as well when its end was moved", () => {
    const { program, ...joins } = joinEqualTails(reading(0), cpu, anything);
    const after = placedProgram(program.functions, { origin: before.functions[0]!.origin! });
    expect(lateFunctions(reading(0), after, joins, memory, relaxed)).toEqual([]);
    const other = change(after, (one) =>
      one.label === "start"
        ? { ...one, instructions: block(reading(2), "start").instructions }
        : one,
    );
    expect(lateFunctions(reading(2), other, joins, memory, relaxed)).toBeUndefined();
  });
});

describe("the check of a program with shared ends", () => {
  const before = twoWays("lda #1; sta $d020; sta $d021", "lda #9; sta $d020; sta $d021");
  const { tails, edits, after } = joined(before);
  const checked = (program: MachineProgram) =>
    lateFunctions(before, program, { edits, tails }, memory, relaxed);
  const { label } = tails[0]!;

  it("accepts the program as it was made", () => expect(checked(after)).toEqual([]));

  it.each([
    ["accesses in another order", (code: readonly MachineInstruction[]) => code.toReversed()],
    ["an access less", (code: readonly MachineInstruction[]) => code.slice(1)],
    ["an access more", (code: readonly MachineInstruction[]) => [code[0]!, ...code]],
  ])("refuses %s in the shared code", (_name, edit) => {
    const wrong = change(after, (one) =>
      one.label === label ? { ...one, instructions: edit(one.instructions) } : one,
    );
    expect(checked(wrong)).toBeUndefined();
  });

  it("refuses a branch that enters shared code without being one of its blocks", () => {
    const wrong = change(after, (one) =>
      one.label === "start" && one.terminator.kind === "branch"
        ? { ...one, terminator: { ...one.terminator, target: label } }
        : one,
    );
    expect(checked(wrong)).toBeUndefined();
  });
});

describe("clocks of shared ends", () => {
  /** A main that calls `work`, and a handler that calls `help`; both have two equal returns. */
  const program = () => {
    const ends = (id: string) =>
      body(
        id,
        `${id}: lda $10; beq ${id}.b else ${id}.a
         ${id}.a: lda #1; sta $3000; sta $3001; rts
         ${id}.b: lda #2; sta $3000; sta $3001; rts`,
      );
    const handler = body("handler", "handler: jsr help; jmp handler");
    const context = { domain: "irq", irq: 1, nmi: 0 } as const;
    return placedProgram([
      body("main", "main: jsr work; jmp main"),
      ends("work"),
      { ...handler, executionContext: context },
      ends("help"),
    ]);
  };

  it("finds what runs in an interrupt or around a wait", () => {
    expect([...timedFunctions(program())].sort()).toEqual(["handler", "help"]);
    const waits = (read: string) =>
      placedProgram([
        body("main", "main: jsr wait; jsr draw; jmp main"),
        body("wait", `wait: lda ${read}; bne wait else done\ndone: rts`),
        body("draw", "draw: sta $d020; rts"),
        body("unused", "unused: rts"),
      ]);
    expect([...timedFunctions(waits("$d012"))].sort()).toEqual(["draw", "main", "wait"]);
    expect([...timedFunctions(waits("$3000"))]).toEqual([]);
    expect([...timedFunctions(waits("$d000,x"))].sort(), "it may read `$d012`").toEqual([
      "draw",
      "main",
      "wait",
    ]);
  });

  it.each([
    ["the clock of the KERNAL", "$a2"],
    ["the high byte of that clock", "$a0"],
    ["the number of keys the KERNAL has read", "$c6"],
    ["a sprite on another sprite", "$d01e"],
    ["a sprite on the background", "$d01f"],
    ["the light pen", "$d013"],
    ["the high bit of the raster line", "$d011"],
    ["the third voice", "$d41b"],
    ["its envelope", "$d41c"],
    ["a timer", "$dc04"],
    ["a joystick", "$dc00"],
    ["the keyboard", "$dc01"],
  ])("finds a wait for %s", (_what, read) => {
    const program = placedProgram([
      body("main", "main: jsr wait; jsr draw; jmp main"),
      body("wait", `wait: lda ${read}; beq wait else done\ndone: rts`),
      body("draw", "draw: sta $d020; rts"),
      body("unused", "unused: rts"),
    ]);
    expect([...timedFunctions(program)].sort()).toEqual(["draw", "main", "wait"]);
  });

  it("lets a program look at the joystick once, and at nothing else that changes by itself", () => {
    const looks = (read: string) =>
      placedProgram([
        body("main", "main: jsr look; jsr draw; jmp hold\nhold: jmp hold"),
        body("look", `look: lda ${read}; beq left else right\nleft: inx; rts\nright: rts`),
        body("draw", "draw: sta $d020; rts"),
      ]);
    for (const read of ["$dc00", "$dc01"]) expect([...timedFunctions(looks(read))]).toEqual([]);
    // `$dc00,x` can be a timer, and a collision is gone once it has been read.
    for (const read of ["$dc00,x", "$d01e", "$a2", "$d41b"])
      expect([...timedFunctions(looks(read))].sort(), read).toEqual(["draw", "look", "main"]);
  });

  it("finds a main program that waits for a variable of its handler", () => {
    const frame = (written: string) =>
      placedProgram([
        body("main", "main: jsr wait; jsr draw; jmp main"),
        body("wait", "wait: lda $3000; beq wait else done\ndone: rts"),
        body("draw", "draw: sta $d020; rts"),
        {
          ...body("handler", `handler: inx; stx ${written}; rts`),
          executionContext: { domain: "irq", irq: 1, nmi: 0 },
        },
      ]);
    expect([...timedFunctions(frame("$3000"))].sort()).toEqual(["draw", "handler", "main", "wait"]);
    expect([...timedFunctions(frame("$3001"))]).toEqual(["handler"]);
  });

  it("finds a wait through a pointer when a handler can end it", () => {
    const pointer = { kind: "indirect-y", requestId: "flag" } as const;
    const program = (context: Partial<MachineFunction>) =>
      change(
        placedProgram([
          body("main", "main: jsr wait; jmp main"),
          body("wait", "wait: nop; beq wait else done\ndone: rts"),
          { ...body("handler", "handler: inx; stx $3000; rts"), ...context },
        ]),
        (one) =>
          one.label === "wait"
            ? {
                ...one,
                instructions: [
                  machineInstruction(cpu, "lda", "indirect-indexed-y", pointer, [
                    { kind: "read", address: pointer, width: 1, volatile: false, order: 0 },
                  ]),
                ],
              }
            : one,
      );
    expect([...timedFunctions(program({}))]).toEqual([]);
    const irq = { executionContext: { domain: "irq", irq: 1, nmi: 0 } } as const;
    expect([...timedFunctions(program(irq))].sort()).toEqual(["handler", "main", "wait"]);
  });

  it("lets a return get three clocks later only where nothing is timed", () => {
    const before = program();
    const timed = timedFunctions(before);
    const some = joined(before, {
      ...anything,
      joins: (id) => (timed.has(id) ? "jumps" : "returns"),
    });
    expect(some.tails.map(({ functionId }) => functionId)).toEqual(["work"]);
    expect(some.late({ size: true, timed })).toEqual([]);
    const all = joined(before);
    expect(all.tails.map(({ functionId }) => functionId).sort()).toEqual(["help", "work"]);
    expect(all.late({ size: true, timed }), "three clocks in a handler").toEqual(["help"]);
    // `speed` and `balanced` watch every function.
    const every = new Set(before.functions.map(({ id }) => id));
    expect([...all.late({ size: false, timed: every })!].sort()).toEqual(["help", "work"]);
  });

  it("counts the clocks by which a changed load delays the first store", () => {
    const frame = placedProgram([
      body("main", "poll: lda $d012; eor #251; bne poll else draw\ndraw: sta $d025; jmp poll"),
    ]);
    const inTime = (late: number) =>
      slowerFunctions(frame, frame, [], false, [], {
        size: true,
        timed: new Set(["main"]),
        late: new Map([["draw", late]]),
      });
    expect([inTime(0), inTime(2)]).toEqual([[], ["main"]]);
    const late = (first: string, second: string) =>
      joined(twoWays(first, second, "ldx #0; ldy #0; rts")).tails[0]!.arms.map((arm) => arm.late);
    expect(late(colours(1, 2), colours(2, 1))).toEqual([2, 2]);
    expect(late(colours(1, 2), colours(1, 2))).toEqual([0, 0]);
  });

  it("refuses a delay in code that only a jump through a pointer reaches", () => {
    const frame = (go: string) =>
      placedProgram([
        body(
          "main",
          `poll: lda $d012; eor #251; bne poll else go
           go: ${go}
           far: sta $d020; jmp poll`,
        ),
      ]);
    const shown = frame("inx; jmp far");
    const hidden = change(frame("inx; rts"), (one) =>
      one.label === "go"
        ? {
            ...one,
            instructions: [
              machineInstruction(cpu, "jmp", "indirect", { kind: "absolute", value: 0x3000 }),
            ],
            terminator: { kind: "unreachable" },
            indirectTargets: ["far"],
          }
        : one,
    );
    const slower = (program: MachineProgram, late: number) =>
      slowerFunctions(program, program, [], false, [], {
        size: true,
        timed: new Set(["main"]),
        late: new Map([["far", late]]),
      });
    expect([slower(shown, 0), slower(shown, 2)]).toEqual([[], ["main"]]);
    expect([slower(hidden, 0), slower(hidden, 2)]).toEqual([[], ["main"]]);
  });

  it("counts a hardware access that only comes later inside the shared code", () => {
    const ways = (first: string, second: string) =>
      twoWays(`lda #1; ${first}`, `lda #9; ${second}`, "4 x nop; rts");
    const timing = { size: true, timed: new Set(["main"]) };
    const zero = "sta $30; sta $31; sta $32; sta $33";
    expect(joined(ways(zero, zero)).late(timing), "zero page").toEqual([]);
    const border = "sta $d020; sta $d021";
    expect(joined(ways(border, border)).late(timing), "border colour").toEqual(["main"]);
  });
});

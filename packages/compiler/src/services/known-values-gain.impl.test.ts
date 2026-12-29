import { describe, expect, it } from "vitest";
import { machineCost, machineInstruction } from "../machine/lower-control.js";
import { selectedProfile } from "../machine/lowering-test-support.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import type {
  MachineBlock,
  MachineInstruction,
  MachineProgram,
  MachineTerminator,
} from "../machine/machine-types.js";
import { blocksByName, walkControl } from "../machine/control-walk.js";
import { provedFasterPlace } from "./known-values-gain.js";

const cpu = selectedProfile().cpu;
const load = machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 7 });
const store = machineInstruction(cpu, "sta", "absolute", { kind: "absolute", value: 0xc100 });
const raster = machineInstruction(cpu, "lda", "absolute", { kind: "absolute", value: 0xd012 });
const joystick = machineInstruction(cpu, "lda", "absolute", { kind: "absolute", value: 0xdc00 });
const add = machineInstruction(cpu, "adc", "immediate", { kind: "immediate", value: 1 });
const call = (label: string) =>
  machineInstruction(cpu, "jsr", "absolute", { kind: "label", label });
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: machineCost(cpu, "jmp", "absolute"),
});
const branch = (target: string, fallthrough: string): MachineTerminator => ({
  kind: "branch",
  opcode: "bne",
  target,
  fallthrough,
  uses: { registers: [], flags: ["z"] },
  cost: machineCost(cpu, "bne", "relative"),
});
const next = (target: string): MachineTerminator => ({ kind: "fallthrough", target });
const back: MachineTerminator = { kind: "return", opcode: "rts" };

type Body = readonly [
  label: string,
  instructions: readonly MachineInstruction[],
  end: MachineTerminator,
  more?: Partial<MachineBlock>,
];

/** Place functions one behind the other; the first is start-up, the name of a body its first label. */
function placed(bodies: readonly (readonly Body[])[], at = 0x900): MachineProgram {
  let pc = at;
  const functions = bodies.map((body) => {
    const origin = pc;
    const blocks = body.map(([label, instructions, terminator, more]): MachineBlock => {
      const start = pc;
      const end = { jump: 3, branch: 2, return: 1 }[terminator.kind as string] ?? 0;
      pc += instructions.reduce((bytes, i) => bytes + i.cost.bytes, end);
      return { label, origin: start, instructions, terminator, ...more };
    });
    return { id: `fn.${body[0]![0]}`, origin, blocks };
  });
  return {
    startup: functions[0]!,
    functions: functions.slice(1),
    data: [],
    requiredStorage: [],
  };
}

/** Take the second load of a block away, in the bodies and as the change that says so. */
function shorten(bodies: readonly (readonly Body[])[], block: string) {
  const owner = bodies.find((body) => body.some(([label]) => label === block))!;
  const edit: KnownValueEdit = {
    functionId: `fn.${owner[0]![0]}`,
    block,
    index: 1,
    before: [load],
    after: [],
  };
  const after = bodies.map((body) =>
    body.map(
      ([label, code, ...rest]): Body => [
        label,
        label === block ? code.filter((_, at) => at !== 1) : code,
        ...rest,
      ],
    ),
  );
  return { after, edits: [edit] };
}
const twice = [load, load, store];
const proof = (bodies: readonly (readonly Body[])[], block: string, at?: number) => {
  const { after, edits } = shorten(bodies, block);
  return provedFasterPlace(placed(bodies, at), placed(after, at), edits);
};

describe("what control reaches", () => {
  const reached = (bodies: readonly (readonly Body[])[]) => {
    const { startup, functions } = placed(bodies);
    const walk = walkControl([startup.blocks[0]!], blocksByName([startup, ...functions]));
    return Object.fromEntries([...walk.reached].map(([{ label }, { to }]) => [label, to]));
  };

  it("should follow calls and what comes after them when the routine can return", () => {
    expect(
      reached([
        [["start", [call("a"), load], back]],
        [
          ["a", [load], branch("a", "b")],
          ["b", [], back],
        ],
      ]),
    ).toEqual({ start: 3, a: 2, b: 1 });
  });

  it("should stop at a call whose routine never returns, through a second call as well", () => {
    expect(
      reached([
        [
          ["start", [call("outer"), load], next("later")],
          ["later", [], back],
        ],
        [["outer", [call("inner"), load], back]],
        [
          ["inner", [load], jump("inner")],
          ["behind", [], back],
        ],
      ]),
    ).toEqual({ start: 1, outer: 1, inner: 2 });
  });

  it("should let a dispatch return only through a routine it can reach", () => {
    const dispatch = machineInstruction(cpu, "jmp", "indirect", { kind: "absolute", value: 2 });
    const bodies = (target: string): readonly (readonly Body[])[] => [
      [["start", [call("go"), load], back]],
      [["go", [dispatch], { kind: "unreachable" }, { indirectTargets: [target] }]],
      [["good", [], back]],
      [["stuck", [], jump("stuck")]],
    ];
    expect(reached(bodies("good"))).toEqual({ start: 3, go: 1, good: 1 });
    expect(reached(bodies("stuck"))).toEqual({ start: 1, go: 1, stuck: 1 });
  });
});

describe("a rewrite that is faster than its original", () => {
  it("should name the place, with the cycles before and after", () => {
    const bodies: readonly (readonly Body[])[] = [
      [["start", [call("a")], back]],
      [["a", twice, back]],
    ];
    expect(proof(bodies, "a")).toEqual({
      functionId: "fn.a",
      blockLabel: "a",
      instructionIndex: 1,
      beforeCycles: 2,
      afterCycles: 0,
    });
  });

  it("should not count what stands behind an endless loop, in its routine or in the caller", () => {
    const loop: Body = ["loop", [store], jump("loop")];
    expect(
      proof([[["start", [], jump("loop")], loop, ["dead", twice, back]]], "dead"),
    ).toBeUndefined();
    expect(
      proof(
        [
          [
            ["start", [call("loop")], next("dead")],
            ["dead", twice, back],
          ],
          [loop],
        ],
        "dead",
      ),
    ).toBeUndefined();
  });

  it("should refuse when one exit gets slower, however much is saved elsewhere", () => {
    // The branch and its destination lie on one page before, and on two pages after the change.
    const bodies: readonly (readonly Body[])[] = [
      [
        ["start", twice, next("near")],
        ["near", [], branch("far", "between")],
        ["between", [store], next("far")],
        ["far", [], back],
      ],
    ];
    // After the change `between` starts one byte before the page and `far` two bytes behind it.
    expect(proof(bodies, "start", 0x9f8)).toBeUndefined();
    expect(proof(bodies, "start", 0x900)).toBeDefined();
  });

  it("should refuse when a code address that is used as a number has moved", () => {
    const address = machineInstruction(cpu, "lda", "immediate", {
      kind: "label",
      label: "b",
      addressByte: "low",
    });
    const bodies = (order: "before" | "behind"): readonly (readonly Body[])[] => {
      const [a, b]: readonly (readonly Body[])[] = [[["a", twice, back]], [["b", [store], back]]];
      const start: readonly Body[] = [["start", [address, store, call("a"), call("b")], back]];
      return order === "behind" ? [start, a!, b!] : [start, b!, a!];
    };
    expect(proof(bodies("behind"), "a")).toBeUndefined();
    expect(proof(bodies("before"), "a")).toBeDefined();
  });
});

describe("a loop that waits for something", () => {
  const stop: Body = ["on", [], jump("on")];

  it("should not keep a gain beside it from counting, also in the loop around it", () => {
    const wait: Body = ["wait", [raster], branch("wait", "on")];
    const game: readonly Body[] = [["start", [], next("wait")], wait, ["on", twice, jump("wait")]];
    expect(proof([game], "on")).toMatchObject({ blockLabel: "on" });
    expect(proof([[["start", twice, next("wait")], wait, stop]], "start")).toBeDefined();
    // The same with a way out at the end of the turn: the loop still starts with a whole wait.
    const last: readonly Body[] = [
      ["start", [], next("wait")],
      ["wait", [raster], branch("wait", "work")],
      ["work", twice, branch("wait", "on")],
      stop,
    ];
    expect(proof([last], "work")).toMatchObject({ blockLabel: "work" });
  });

  it.each<[string, string, readonly (readonly Body[])[]]>([
    [
      "in the loop itself",
      "wait",
      [[["start", [], next("wait")], ["wait", [raster, load, store], branch("wait", "on")], stop]],
    ],
    [
      "in a loop that does nothing but look",
      "wait",
      [[["start", [], next("wait")], ["wait", [raster, load], branch("wait", "on")], stop]],
    ],
    [
      "in a loop that looks at the joystick and does a little arithmetic",
      "pad",
      [
        [
          ["start", [], next("pad")],
          ["pad", [joystick, load, add, store], branch("pad", "on")],
          stop,
        ],
      ],
    ],
    [
      "in a loop without an end that looks in every turn",
      "work",
      [
        [
          ["start", [raster], next("work")],
          ["work", twice, jump("start")],
        ],
      ],
    ],
    [
      "in a loop without an end that works on in some turns only",
      "work",
      [
        [
          ["start", [raster], branch("more", "work")],
          ["work", twice, next("more")],
          ["more", [store], jump("start")],
        ],
      ],
    ],
    [
      "in a routine that it calls",
      "a",
      [
        [["start", [], next("wait")], ["wait", [call("a"), raster], branch("wait", "on")], stop],
        [["a", twice, back]],
      ],
    ],
    [
      "while a routine that it calls does the reading",
      "wait",
      [
        [["start", [], next("wait")], ["wait", [call("a"), load], branch("wait", "on")], stop],
        [["a", [raster], back]],
      ],
    ],
    [
      "in a loop with two ways in",
      "y",
      [
        [
          ["start", [], branch("y", "x")],
          ["x", [raster], next("y")],
          ["y", twice, branch("x", "on")],
          stop,
        ],
      ],
    ],
  ])("should not count what only makes it turn faster: %s", (_where, block, bodies) => {
    expect(proof(bodies, block)).toBeUndefined();
  });

  /** A game that can end: it looks at something, may wait, works, and starts again. */
  const game = (...wait: readonly Body[]): readonly Body[] => [
    ["start", [], next("head")],
    ["head", [raster], branch("on", wait[0]![0])],
    ...wait,
    ["work", twice, jump("head")],
    stop,
  ];
  const calls = (name: string): Body => ["ask", [call(name)], next("work")];
  const look: Body = ["look", [raster], branch("look", "done")];
  const done: Body = ["done", [], back];

  it.each<[string, readonly (readonly Body[])[]]>([
    ["itself", [game(["wait", [raster], branch("wait", "work")])]],
    ["in a routine", [game(calls("look")), [look, done]]],
    ["in a routine of a routine", [game(calls("a")), [["a", [call("look")], back]], [look, done]]],
  ])("should not be seen in a loop that has a wait in every turn, %s", (_where, bodies) => {
    expect(proof(bodies, "work")).toMatchObject({ blockLabel: "work" });
  });

  it.each<[string, readonly (readonly Body[])[]]>([
    [
      "goes round it",
      [game(["maybe", [load], branch("work", "wait")], ["wait", [raster], branch("wait", "work")])],
    ],
    [
      "goes round it in a routine",
      [game(calls("maybe")), [["maybe", [load], branch("done", "look")], look, done]],
    ],
    [
      "goes round it and straight back to the start",
      [game(["maybe", [load], branch("head", "wait")], ["wait", [raster], branch("wait", "work")])],
    ],
    ["does something in it", [game(["wait", [raster, store], branch("wait", "work")])]],
  ])("should still be seen in a loop that %s", (_what, bodies) => {
    expect(proof(bodies, "work")).toBeUndefined();
  });

  it("should not be taken for one when it reads nothing that changes by itself", () => {
    const bodies = [[["loop", twice, branch("loop", "on")], stop]] as const;
    expect(proof(bodies, "loop")).toMatchObject({ blockLabel: "loop" });
    expect(proof([[["endless", twice, jump("endless")]]], "endless")).toBeDefined();
  });
});

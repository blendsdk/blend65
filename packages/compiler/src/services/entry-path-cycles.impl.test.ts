import { expect, it } from "vitest";
import { prepareFixedLoopFixture } from "../machine/fixed-loop-test-support.js";
import { machineInstruction, machineState } from "../machine/lower-control.js";
import { inventoryStorage } from "../storage/inventory.js";
import type {
  MachineBlock,
  MachineBranchTerminator,
  MachineFunction,
  MachineInstruction,
  MachineTerminator,
} from "../machine/machine-types.js";
import { measureCooperativeCycles } from "../../test-support/cooperative-cycle-fixture.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

const fixture = prepareFixedLoopFixture(
  `module Game;
place(at:$3400)let rows:byte[8]=[;0];
function work():void{for(let i:word=0;i<1;i+=1){rows[i]=peek($C110);}}
function main():void{work();}`,
  "x-first",
);
const proof = fixture.machine.fixedCounterProofs![0]!;
const cpu = fixture.input.profile.cpu;
const exact = (bytes: number, cycles: number) => ({ bytes, minCycles: cycles, maxCycles: cycles });
const rts: MachineTerminator = { kind: "return", opcode: "rts", cost: exact(1, 6) };
const next = (target: string): MachineTerminator => ({ kind: "fallthrough", target });
const jump = (target: string) =>
  ({ kind: "jump", opcode: "jmp", target, cost: exact(3, 3) }) as const;
const immediate = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value });
const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const nop = implied("nop");
const unknown = { kind: "unknown" };
const block = (
  label: string,
  instructions: MachineInstruction[],
  terminator: MachineTerminator,
): MachineBlock => ({ label, instructions, terminator });
const branch = (target: string, fallthrough: string): MachineBranchTerminator => ({
  kind: "branch",
  opcode: "bne",
  target,
  fallthrough,
  uses: machineState([], ["z"]),
  cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
});

/** Place the synthetic instruction stream; the caller can then corrupt just one physical fact. */
function placed(blocks: MachineBlock[], origin = 0x1000): MachineBlock[] {
  let pc = origin;
  return blocks.map((b) => {
    const start = pc;
    for (const i of b.instructions) pc += i.cost.bytes;
    if ("cost" in b.terminator) pc += b.terminator.cost?.bytes ?? 0;
    return { ...b, origin: start };
  });
}

function measure(startup: MachineFunction, functions: MachineFunction[] = []) {
  return measureCooperativeCycles({
    startup,
    functions,
    data: [],
    requiredStorage: [],
    cycleSource: fixture.input.program,
  });
}

/** Keep real source identities and use one physical continuation per split piece. */
function counted(body: MachineBlock[]): MachineFunction {
  const { loop } = proof;
  return {
    id: proof.context,
    sourceFunction: loop.function.id,
    blocks: placed([
      block("seed", [immediate("ldx", 0)], next("body")),
      ...body,
      block("step", [implied("inx")], next("test")),
      block("test", [immediate("cpx", 1)], branch("body", "exit")),
      block("exit", [], rts),
    ]),
    observerBlocks: [
      [loop.preheader, ["seed"]],
      [loop.body, body.map((b) => b.label)],
      [loop.update, ["step"]],
      [loop.header, ["test"]],
      [loop.exit, ["exit"]],
    ],
    fixedCounterProofs: [{ ...proof, firstTestElided: true }],
  };
}

it("rejects contradictory placement, stale induction facts and an extra update", () => {
  const fn = counted([block("body", [nop], next("step"))]);
  expect(measure(fn)).toEqual({ kind: "exact", value: 16 });
  const mutate = (label: string, changes: Partial<MachineBlock>) =>
    measure({
      ...fn,
      blocks: fn.blocks.map((b) => (b.label === label ? { ...b, ...changes } : b)),
    });
  expect(mutate("body", { origin: 0x1003 })).toEqual(unknown);
  expect(mutate("seed", { instructions: [immediate("ldx", 1)] })).toEqual(unknown);
  expect(mutate("step", { instructions: [implied("dex")] })).toEqual(unknown);
  expect(mutate("test", { instructions: [immediate("cpx", 2)] })).toEqual(unknown);
  expect(mutate("body", { instructions: [implied("inx")] })).toEqual(unknown);
  expect(
    measure({
      ...fn,
      fixedCounterProofs: [
        { ...fn.fixedCounterProofs![0], loop: { ...proof.loop, exactIterations: 2 } },
      ],
    }),
  ).toEqual(unknown);
});

it("requires decrement proof unless local flags already exclude the back edge", () => {
  const test = (body: MachineInstruction[]) =>
    measure({
      id: "start",
      blocks: placed([
        block("load", [immediate("ldx", 2)], next("loop")),
        block("loop", body, branch("loop", "done")),
        block("done", [], rts),
      ]),
    });
  expect(test([implied("dex"), nop])).toEqual({ kind: "exact", value: 21 });
  const runtimeLoad = machineInstruction(cpu, "lda", "absolute", {
    kind: "absolute",
    value: 0xc300,
  });
  expect(test([implied("dex"), runtimeLoad])).toEqual(unknown);
  // A known Z makes BNE impossible, so this path needs no countdown proof.
  expect(test([implied("dex"), immediate("lda", 0)])).toEqual({ kind: "exact", value: 14 });
  expect(test([implied("dex"), implied("dex")])).toEqual(unknown);
  expect(test([immediate("ldx", 3), implied("dex")])).toEqual(unknown);
});

it("includes direct calls and tail transfers but declines recursion and unsafe arithmetic", () => {
  const call = machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: "callee" });
  const start = { id: "start", blocks: placed([block("entry", [call], jump("callee"))]) };
  const run = (instructions: MachineInstruction[]) =>
    measure(start, [{ id: "callee", blocks: placed([block("code", instructions, rts)], 0x2000) }]);
  expect(run([nop])).toEqual({ kind: "exact", value: 25 });
  expect(run([call])).toEqual(unknown);
  expect(run([{ ...nop, cost: exact(1, Number.MAX_SAFE_INTEGER) }])).toEqual(unknown);
  expect(measure(start, [{ id: "callee", blocks: placed([block("code", [nop], rts)]) }])).toEqual(
    unknown,
  );
});

it("rejects a target inside another instruction, but allows empty aliases", () => {
  const blocks = placed([
    block("first", [], branch("target", "pad")),
    block("pad", [nop, nop], rts),
    block("unused", [], { kind: "unreachable" }),
    block("alias", [], next("target")),
    block("target", [], rts),
  ]);
  const run = (origin: number) =>
    measure({
      id: "start",
      blocks: blocks.map((b) => (b.label === "target" ? { ...b, origin } : b)),
    });
  expect(run(0x1005)).toEqual({ kind: "range", minimum: 9, maximum: 12 });
  expect(run(0x1001)).toEqual(unknown);
  expect(run(0x1003)).toEqual(unknown);
});

it("rejects a repeated outer increment even with a proved inner countdown", () => {
  const fn = counted([block("body", [immediate("ldy", 2)], next("step"))]);
  const blocks = placed(
    fn.blocks.map((b) =>
      b.label === "step"
        ? block("step", [implied("inx"), implied("dey")], branch("step", "test"))
        : b,
    ),
  );
  expect(measure({ ...fn, blocks })).toEqual(unknown);
});

it("does not apply the proved seed to a side entry into the test", () => {
  const fn = counted([block("body", [nop], next("step"))]);
  const blocks = placed([
    block("other", [immediate("ldx", 2)], branch("test", "seed")),
    ...fn.blocks,
  ]);
  expect(measure({ ...fn, blocks })).toEqual(unknown);
});

it("declines stale low-byte flags and an unproved parent-dependent seed", () => {
  const fn = counted([block("body", [nop], next("step"))]);
  const p = fn.fixedCounterProofs![0];
  const home = { kind: "absolute", value: 0x2300 } as const;
  const at = (op: string) => machineInstruction(cpu, op, "absolute", home);
  const blocks = placed([
    block("seed", [immediate("lda", 0), at("sta")], next("body")),
    block("body", [nop], next("step")),
    block("step", [at("inc")], next("test")),
    block("test", [at("lda"), immediate("cmp", 1), implied("clc")], {
      ...branch("body", "exit"),
      opcode: "bcc",
      uses: machineState([], ["c"]),
    }),
    block("exit", [], rts),
  ]);
  expect(
    measure({ ...fn, blocks, fixedCounterProofs: [{ ...p, representation: "low-byte" }] }),
  ).toEqual(unknown);
  const valid = placed(
    blocks.map((b) =>
      b.label === "test" ? { ...b, instructions: b.instructions.slice(0, 2) } : b,
    ),
  );
  expect(
    measure({ ...fn, blocks: valid, fixedCounterProofs: [{ ...p, representation: "low-byte" }] }),
  ).toEqual({ kind: "exact", value: 28 });
  const withWrite = (value: number) =>
    measure({
      ...fn,
      blocks: placed(
        valid.map((b) =>
          b.label === "body"
            ? block(
                "body",
                [
                  immediate("ldx", 1),
                  immediate("lda", 255),
                  machineInstruction(cpu, "sta", "absolute-x", { kind: "absolute", value }),
                ],
                next("step"),
              )
            : b,
        ),
      ),
      fixedCounterProofs: [{ ...p, representation: "low-byte" }],
    });
  expect(withWrite(0x2400)).toEqual({ kind: "exact", value: 35 });
  expect(withWrite(0x22ff)).toEqual(unknown);
  const initial = { ...p.loop.initial, kind: "parent-next" as const, parent: p.loop.counter };
  expect(measure({ ...fn, fixedCounterProofs: [{ ...p, loop: { ...p.loop, initial } }] })).toEqual(
    unknown,
  );
});

it("refuses a second preheader mapping that would validate a decoy seed", () => {
  const fn = counted([block("body", [nop], next("step"))]);
  const blocks = placed([
    ...fn.blocks.map((b) =>
      b.label === "seed" ? block("seed", [immediate("ldx", 1)], next("body")) : b,
    ),
    block("decoy", [immediate("ldx", 0)], rts),
  ]);
  expect(
    measure({
      ...fn,
      blocks,
      observerBlocks: [...fn.observerBlocks!, [proof.loop.preheader, ["decoy"]]],
    }),
  ).toEqual(unknown);
});

it("checks occupied spans even for an unexecuted zero-trip body", () => {
  const fn = counted([block("body", [nop], next("step"))]);
  const blocks = placed([
    block("seed", [immediate("ldx", 0)], next("test")),
    block("test", [immediate("cpx", 0)], {
      ...branch("exit", "body"),
      opcode: "bcs",
      uses: machineState([], ["c"]),
    }),
    block("body", [nop], next("step")),
    block("step", [implied("inx")], jump("test")),
    block("exit", [], rts),
  ]);
  const loop = {
    ...proof.loop,
    bound: 0,
    bodyDomain: null,
    exactIterations: 0,
    tripDomain: { minimum: 0, maximum: 0 },
  };
  const run = (origin: number) =>
    measure({
      ...fn,
      blocks: blocks.map((b) => (b.label === "exit" ? { ...b, origin } : b)),
      fixedCounterProofs: [{ ...proof, loop, firstTestElided: false }],
    });
  expect(run(0x100b)).toEqual({ kind: "exact", value: 13 });
  expect(run(0x1006)).toEqual(unknown);
});

it("requires binary arithmetic for an original word comparison and carry chain", () => {
  const { program, sourceFacts } = fixture.input;
  if (!sourceFacts) throw new Error("Missing checked fixture facts");
  const fn = counted([block("body", [nop], next("step"))]);
  const at = (opcode: string, value: number) =>
    machineInstruction(cpu, opcode, "absolute", { kind: "absolute", value });
  const loop = {
    ...proof.loop,
    bound: 16,
    exactIterations: 16,
    tripDomain: { minimum: 16, maximum: 16 },
    bodyDomain: { minimum: 0, maximum: 15 },
  };
  const functions = new Map(sourceFacts.functions);
  functions.set(loop.function, { ...functions.get(loop.function)!, loops: [loop] });
  const run = (mode: string) =>
    deriveEntryPathCycles({
      startup: {
        ...fn,
        fixedCounterProofs: [],
        blocks: placed([
          block(
            "seed",
            [
              implied(mode),
              immediate("lda", 0),
              at("sta", 0x2300),
              immediate("lda", 0),
              at("sta", 0x2301),
            ],
            next("test"),
          ),
          block(
            "test",
            [at("lda", 0x2300), immediate("cmp", 16), at("lda", 0x2301), immediate("sbc", 0)],
            { ...branch("exit", "body"), opcode: "bcs", uses: machineState([], ["c"]) },
          ),
          block("body", [nop], next("step")),
          block(
            "step",
            [
              at("lda", 0x2300),
              implied("clc"),
              immediate("adc", 1),
              at("sta", 0x2400),
              at("lda", 0x2301),
              immediate("adc", 0),
              at("sta", 0x2401),
              at("lda", 0x2400),
              at("sta", 0x2300),
              at("lda", 0x2401),
              at("sta", 0x2301),
            ],
            jump("test"),
          ),
          block("exit", [implied("cld")], rts),
        ]),
      },
      functions: [],
      data: [],
      requiredStorage: [],
      storageSelection: {
        originalInventory: inventoryStorage(program),
        sourceFacts: { ...sourceFacts, functions },
        omitted: [],
        pendingObservers: true,
      },
    });
  expect(run("cld")).toEqual({ kind: "exact", value: 949 });
  expect(run("sed")).toEqual(unknown);
});

it("does not price a changed register comparison from source facts alone", () => {
  const { program, sourceFacts } = fixture.input;
  if (!sourceFacts) throw new Error("Missing checked fixture facts");
  const fn = counted([block("body", [nop], next("step"))]);
  const blocks = placed([
    block("seed", [immediate("ldx", 0)], next("test")),
    block("test", [immediate("cpx", 2)], {
      ...branch("exit", "body"),
      opcode: "bcs",
      uses: machineState([], ["c"]),
    }),
    block("body", [nop], next("step")),
    block("step", [implied("inx")], jump("test")),
    block("exit", [], rts),
  ]);
  expect(
    deriveEntryPathCycles({
      startup: { ...fn, blocks, fixedCounterProofs: [] },
      functions: [],
      data: [],
      requiredStorage: [],
      storageSelection: {
        originalInventory: inventoryStorage(program),
        sourceFacts,
        omitted: [],
        pendingObservers: true,
      },
    }),
  ).toEqual(unknown);
});

it("charges nonempty split blocks against the same recursion depth", () => {
  const chain = (length: number) =>
    counted(
      Array.from({ length }, (_, i) =>
        block(
          i === 0 ? "body" : `part${i}`,
          [nop],
          next(i + 1 === length ? "step" : `part${i + 1}`),
        ),
      ),
    );
  // Use a long header repair so the deep graph cannot fail on relative reach.
  const long = (length: number) => {
    const fn = chain(length);
    return measure({
      ...fn,
      blocks: placed(
        fn.blocks.map((b) =>
          b.label === "test" ? block("test", [immediate("cpx", 1)], skip("exit", "body")) : b,
        ),
      ),
    });
  };
  expect(long(150)).toEqual({ kind: "exact", value: 315 });
  expect(long(220)).toEqual(unknown);
});

/** A taken BEQ skips the absolute jump. */
function skip(fallthrough: string, target: string): MachineTerminator {
  return {
    kind: "long-branch",
    opcode: "beq",
    uses: machineState([], ["z"]),
    jump: jump(target),
    fallthrough,
    cost: { bytes: 5, minCycles: 3, maxCycles: 5 },
  };
}

/** Empty aliases make the state limit reachable without overflowing the 16-bit address space. */
function branching(leafLength: number) {
  const body: MachineBlock[] = [];
  function tree(label: string, depth: number): void {
    if (depth) {
      body.push(block(label, [], skip(label + "a", label + "b")));
      tree(label + "a", depth - 1);
      tree(label + "b", depth - 1);
      return;
    }
    for (let i = 0; i < leafLength; i++) {
      body.push(
        block(
          i ? label + i : label,
          [],
          i + 1 === leafLength ? jump("join") : next(label + (i + 1)),
        ),
      );
    }
  }
  tree("body", 11);
  body.push(block("join", [nop], next("step")));
  const fn = counted(body);
  return {
    ...fn,
    blocks: placed(
      fn.blocks.map((b) =>
        b.label === "test" ? block("test", [immediate("cpx", 1)], skip("exit", "body")) : b,
      ),
    ),
  };
}

it("counts distinct shallow visits across both arms, reusing the common suffix", () => {
  // 2,047 forks and 2,048 disjoint chains. Every leaf converges on one update.
  // The spare margin is smaller than the cost of walking that suffix for every leaf.
  expect(measure(branching(96)).kind).toBe("range");
  expect(measure(branching(97))).toEqual(unknown);
}, 20_000);

it("keeps a body return separate from the normal continuation", () => {
  const sample = machineInstruction(cpu, "lda", "absolute", { kind: "absolute", value: 0xd012 });
  const fn = counted([block("body", [sample], branch("return", "step"))]);
  const { loop } = proof;
  const startup = {
    ...fn,
    blocks: placed([
      ...fn.blocks.map((b) =>
        b.label === "test"
          ? block("test", [immediate("cpx", 3)], branch("body", "exit"))
          : b.label === "exit"
            ? block("exit", [nop], rts)
            : b,
      ),
      block("return", [], rts),
    ]),
    observerBlocks: fn.observerBlocks!.map(
      ([s, labels]) => [s, s === loop.body ? ["body", "return"] : labels] as const,
    ),
    fixedCounterProofs: [
      {
        ...proof,
        firstTestElided: true,
        loop: {
          ...loop,
          bound: 3,
          bodyDomain: { minimum: 0, maximum: 2 },
          exactIterations: null,
          tripDomain: { minimum: 0, maximum: 3 },
          exits: [...loop.exits, { kind: "return" as const, from: loop.body, target: null }],
        },
      },
    ],
  };
  // First return: 2+4+3+6. Normal: 2+3*(4+2+2+2)+2*3+2+8.
  expect(measure(startup)).toEqual({ kind: "range", minimum: 15, maximum: 48 });
});

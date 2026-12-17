import { describe, expect, it } from "vitest";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineStateUse,
  MachineTerminator,
} from "../machine/machine-types.js";
import { selectOptimizationCandidate } from "../machine/optimization-cost.js";
import type {
  OptimizationCandidate,
  OptimizationCycleMeasurement,
} from "../machine/optimization-cost.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type {
  BinaryOperation,
  SemanticBlock,
  SemanticFunction,
  StoreOperation,
} from "../semantic/operations.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

const exact = (value: number) => ({ kind: "exact", value }) as const;
const range = (minimum: number, maximum: number) => ({ kind: "range", minimum, maximum }) as const;
const unknown = { kind: "unknown" } as const;
const cost = (bytes: number, minCycles: number, maxCycles = minCycles) => ({
  bytes,
  minCycles,
  maxCycles,
});
const state = (
  registers: MachineStateUse["registers"] = [],
  flags: MachineStateUse["flags"] = [],
) => ({ registers, flags });
const nz = ["n", "z"] as const;
const rts: MachineTerminator = { kind: "return", opcode: "rts", cost: cost(1, 6) };
const next = (target: string): MachineTerminator => ({ kind: "fallthrough", target });
const jump = (target: string) =>
  ({ opcode: "jmp", kind: "jump", target, cost: cost(3, 3) }) as const;
const branch = (
  opcode: "bne" | "beq" | "bpl" | "bcc" | "bcs",
  target: string,
  fallthrough: string,
): MachineTerminator => ({
  kind: "branch",
  opcode,
  target,
  fallthrough,
  cost: cost(2, 2, 4),
  uses: state([], [opcode === "bpl" ? "n" : opcode === "beq" || opcode === "bne" ? "z" : "c"]),
});
const repaired: MachineTerminator = {
  kind: "long-branch",
  opcode: "beq",
  uses: state([], ["z"]),
  cost: cost(5, 3, 5),
  fallthrough: "skip",
  jump: jump("far"),
};

/** The fixtures carry real operand widths and flag dependencies, including overwritten flags. */
function implied(opcode: string, uses = state(), defines = state()): MachineInstruction {
  return {
    opcode,
    mode: "implied",
    operand: null,
    uses,
    defines,
    memory: [],
    source: null,
    cost: cost(1, 2),
  };
}
function immediate(opcode: "ldx" | "ldy" | "lda" | "cpx", value: number): MachineInstruction {
  const defines =
    opcode === "cpx"
      ? state([], ["n", "z", "c"])
      : state([opcode === "ldx" ? "x" : opcode === "ldy" ? "y" : "a"], nz);
  return {
    ...implied(opcode, opcode === "cpx" ? state(["x"]) : state(), defines),
    mode: "immediate",
    operand: { kind: "immediate", value },
    cost: cost(2, 2),
  };
}
/** A shift is a read-modify-write; ROL also consumes carry from the low byte. */
function memory(opcode: "lda" | "ldx" | "asl" | "rol" | "sta", value: number): MachineInstruction {
  const address = { kind: "absolute", value } as const;
  const read = { kind: "read", address, width: 1, volatile: value === 0xd012, order: 0 } as const;
  const write = { ...read, kind: "write" } as const;
  if (opcode === "lda" || opcode === "ldx")
    return {
      ...implied(opcode, state(), state([opcode === "lda" ? "a" : "x"], nz)),
      mode: "absolute",
      operand: address,
      memory: [read],
      cost: cost(3, 4),
    };
  const store = opcode === "sta";
  return {
    ...implied(
      opcode,
      store ? state(["a"]) : state([], opcode === "rol" ? ["c"] : []),
      store ? state() : state([], ["n", "z", "c"]),
    ),
    mode: "zero-page",
    operand: address,
    memory: store ? [write] : [read, { ...write, order: 1 }],
    cost: cost(2, store ? 3 : 5),
  };
}
const nop = implied("nop");
const dex = implied("dex", state(["x"]), state(["x"], nz));
const inx = implied("inx", state(["x"]), state(["x"], nz));
const sample = memory("lda", 0xd012);
const block = (
  label: string,
  instructions: MachineInstruction[],
  terminator: MachineTerminator,
): MachineBlock => ({ label, instructions, terminator });

/** Place adjacent blocks in byte order. The repaired absolute target is deliberately out of range. */
function measure(
  blocks: MachineBlock[],
  origin = 0x1000,
  proof?: Pick<MachineFunction, "fixedCounterProofs" | "observerBlocks" | "sourceFunction">,
) {
  let pc = origin;
  const placed = blocks.map((item) => {
    if (item.label === "far") pc = 0x1400;
    const start = pc;
    const end = item.terminator;
    pc += item.instructions.reduce((bytes, instruction) => bytes + instruction.cost.bytes, 0);
    if ("cost" in end && end.cost) pc += end.cost.bytes;
    return { ...item, origin: start };
  });
  return deriveEntryPathCycles({
    startup: { id: "entry", origin, blocks: placed, ...proof },
    functions: [],
    data: [],
    requiredStorage: [],
  });
}

function short(origin = 0x1000) {
  return measure(
    [
      block("entry", [], branch("bne", "done", "pad")),
      block("pad", [nop], next("done")),
      block("done", [], rts),
    ],
    origin,
  );
}

describe("placed branch paths through return", () => {
  it.each([
    [0x1000, range(9, 10)],
    [0x10fd, exact(10)],
    [0x10fe, range(9, 10)],
  ] as const)("uses the post-operand page at %i", (origin, expected) =>
    expect(short(origin)).toEqual(expected),
  );
  it.each([
    [0x1000, false, range(9, 13)],
    [0x10fc, false, range(10, 13)],
    [0x1000, true, exact(11)],
    [0x10fc, true, range(11, 12)],
  ] as const)(
    "keeps the inverse skip and jump correlated at %i, reversed=%s",
    (origin, reverse, expected) => {
      expect(
        measure(
          [
            block("entry", [], repaired),
            block("skip", reverse ? [nop] : [], rts),
            block("far", reverse ? [] : [nop], rts),
          ],
          origin,
        ),
      ).toEqual(expected);
    },
  );
  it("does not price just the reachable skip when the jump target is missing", () => {
    expect(measure([block("entry", [], repaired), block("skip", [], rts)])).toEqual(unknown);
  });
});

/** Build the checked source identities independently of the placed labels and keep split blocks together. */
function counted(
  trips: number,
  body: MachineBlock[],
  shape: "pre" | "bottom" | "break" = "pre",
  origin = 0x1000,
) {
  const bottom = shape === "bottom";
  const early = shape === "break";
  const span = { sourceId: "loop.blend", start: 0, end: 48 };
  const id = { sourceId: span.sourceId, span };
  const counter = { sourceId: span.sourceId, span: { ...span, start: 10, end: 11 } };
  const type = { kind: "scalar", name: "word" } as const;
  const initialization: StoreOperation = {
    kind: "store",
    place: { root: counter, path: [] },
    type,
    value: "zero",
    span,
  };
  const comparison: BinaryOperation = {
    kind: "binary",
    operator: "<",
    left: "i",
    right: "limit",
    result: "test",
    type: { kind: "scalar", name: "boolean" },
    integer: null,
    span,
  };
  const increment: BinaryOperation = {
    ...comparison,
    type,
    operator: "+",
    right: "one",
    result: "advanced",
  };
  const updateStore = { ...initialization, value: increment.result };
  const preheader: SemanticBlock = {
    id: "init",
    operations: [initialization],
    terminator: { kind: "jump", target: "test" },
  };
  const header: SemanticBlock = {
    id: "test",
    operations: [comparison],
    terminator: {
      kind: "branch",
      condition: "test",
      whenTrue: "work",
      whenFalse: "end",
    },
  };
  const sourceBody: SemanticBlock = {
    id: "work",
    operations: [],
    terminator: early
      ? { kind: "branch", condition: "stop", whenTrue: "end", whenFalse: "step" }
      : { kind: "jump", target: "step" },
  };
  const update: SemanticBlock = {
    id: "step",
    operations: [increment, updateStore],
    terminator: { kind: "jump", target: "test" },
  };
  const exit: SemanticBlock = {
    id: "end",
    operations: [],
    terminator: { kind: "return", value: null },
  };
  const fn: SemanticFunction = {
    id,
    source: span,
    parameters: [],
    entry: preheader.id,
    result: { kind: "scalar", name: "void" },
    blocks: [preheader, header, sourceBody, update, exit],
  };
  const loop: FixedLoopFacts = {
    program: {
      semantic: {
        main: id,
        functions: [fn],
        globals: [],
        loadUnits: [],
        assets: [],
        initializerOrder: [],
      },
      roots: [],
      callGraph: [],
      effects: [],
      lifetimes: [],
      reachableFunctions: [id],
      reachableAssets: [],
      reachableLoadUnits: [],
    },
    function: fn,
    counter,
    type,
    preheader,
    header,
    body: sourceBody,
    update,
    exit,
    initialization,
    comparison,
    increment,
    updateStore,
    initial: { kind: "constant", value: 0, domain: { minimum: 0, maximum: 0 } },
    bound: trips,
    members: new Set([sourceBody.id, update.id]),
    bodyDomain: trips ? { minimum: 0, maximum: trips - 1 } : null,
    tripDomain: { minimum: trips, maximum: trips },
    exactIterations: early ? null : trips,
    exits: [
      { kind: "update", from: sourceBody, target: update.id },
      ...(early ? [{ kind: "break" as const, from: sourceBody, target: exit.id }] : []),
    ],
    depth: 0,
    parent: null,
    outsideAccesses: [],
    parameter: false,
    flatEight: false,
    valueBounds: new Map(),
    observerOperations: [],
  };
  const test = block(
    "header",
    [immediate("cpx", trips)],
    bottom ? branch("bcc", "body", "exit") : branch("bcs", "exit", "body"),
  );
  const step = block("update", [inx], bottom ? next("header") : jump("header"));
  return measure(
    [
      block("entry", [immediate("ldx", 0)], next(bottom ? "body" : "header")),
      ...(bottom ? [] : [test]),
      ...body.filter((b) => b.label !== "far"),
      step,
      ...(bottom ? [test] : []),
      block("exit", [], rts),
      ...body.filter((b) => b.label === "far"),
    ],
    origin,
    {
      sourceFunction: id,
      observerBlocks: [
        [preheader, ["entry"]],
        [header, ["header"]],
        [sourceBody, body.map((b) => b.label)],
        [update, ["update"]],
        [exit, ["exit"]],
      ],
      fixedCounterProofs: [
        {
          loop,
          context: "entry",
          representation: "x",
          originalRequestId: "i",
          requestId: null,
          firstTestElided: bottom,
          reads: [],
          changedState: ["x", "n", "z", "c"],
          pendingObservers: true,
        },
      ],
    },
  );
}

describe("bounded execution and continuation", () => {
  it.each([
    [0, "pre", 13],
    [1, "pre", 24],
    [3, "pre", 46],
    [8, "pre", 101],
    [1, "bottom", 16],
    [3, "bottom", 34],
    [8, "bottom", 79],
  ] as const)("counts %i trips with a %s test", (trips, shape, clocks) => {
    expect(counted(trips, [block("body", [nop], next("update"))], shape)).toEqual(exact(clocks));
  });
  it.each([
    [0x1000, exact(76)],
    [0x10f3, range(77, 80)],
  ] as const)("prices a repaired split on every trip at %i", (origin, expected) => {
    // Three samples at four clocks each, three correlated transfers at eight or nine.
    // The crossing placement also moves the one taken header exit onto the next page.
    expect(
      counted(
        3,
        [
          block("body", [sample], repaired),
          block("skip", [nop], jump("update")),
          block("far", [], jump("update")),
        ],
        "pre",
        origin,
      ),
    ).toEqual(expected);
  });
  it("restarts the inner countdown for every outer iteration", () => {
    const dey = implied("dey", state(["y"]), state(["y"], nz));
    expect(
      counted(3, [
        block("body", [immediate("ldy", 2)], next("inner")),
        block("inner", [dey], branch("bne", "inner", "update")),
      ]),
    ).toEqual(exact(73));
  });
  it("charges only reached updates on an early exit", () => {
    expect(
      counted(
        3,
        [
          block("body", [sample], branch("bne", "exit", "pad")),
          block("pad", [nop], next("update")),
        ],
        "break",
      ),
    ).toEqual(range(19, 64));
  });
  it("does not use the outer bound to price an unbounded frame wait after a prefix", () => {
    expect(
      counted(3, [
        block("body", [nop], next("wait")),
        block("wait", [sample], branch("bne", "wait", "update")),
      ]),
    ).toEqual(unknown);
  });
  it("charges the common continuation exactly once per reached split", () => {
    expect(
      counted(3, [
        block("body", [nop], next("read")),
        block("read", [sample], branch("bne", "join", "pad")),
        block("pad", [nop], next("join")),
        block("join", [nop], next("update")),
      ]),
    ).toEqual(range(73, 76));
  });
  it.each([
    [2, "bpl", 0x1000, 22],
    [2, "bpl", 0x10fb, 24],
    [0x81, "bpl", 0x1000, 12],
    [0, "bne", 0x1000, 1287],
  ] as const)(
    "uses the decremented byte for seed %i and %s at %i",
    (seed, opcode, origin, clocks) => {
      expect(
        measure(
          [
            block("entry", [immediate("ldx", seed)], next("loop")),
            block("loop", [dex], branch(opcode, "loop", "done")),
            block("done", [], rts),
          ],
          origin,
        ),
      ).toEqual(exact(clocks));
    },
  );
  it("does not choose one of two conflicting seeds", () => {
    expect(
      measure([
        block("entry", [sample], branch("beq", "other", "first")),
        block("first", [immediate("ldx", 2)], jump("loop")),
        block("other", [immediate("ldx", 6)], next("loop")),
        block("loop", [dex], branch("bne", "loop", "done")),
        block("done", [], rts),
      ]),
    ).toEqual(unknown);
  });
});

/** Both guards precede the backedge. Only the entered arm pays the shift and decrement. */
function shift(width: 8 | 16, count: number, label: string, fault?: "entry" | "counter" | "flags") {
  const bytes = width === 8 ? [0x20] : [0x20, 0x21];
  return measure([
    block(
      "entry",
      fault === "entry" ? [] : [immediate("ldx", count), immediate("cpx", width)],
      fault === "entry" ? next(label) : branch("bcs", "saturated", "zero"),
    ),
    ...(fault === "entry"
      ? []
      : [block("zero", [immediate("cpx", 0)], branch("beq", "done", label))]),
    block(
      label,
      [
        ...bytes.map((address, i) => memory(i ? "rol" : "asl", address)),
        ...(fault === "counter" ? [memory("ldx", 0xd012)] : []),
        dex,
        ...(fault === "flags" ? [sample] : []),
      ],
      branch("bne", label, "done"),
    ),
    block("done", [], rts),
    block(
      "saturated",
      [immediate("lda", 0), ...bytes.map((address) => memory("sta", address))],
      jump("done"),
    ),
  ]);
}

describe("guarded shift bounds", () => {
  // Zero: 2+2+2+2+3+6. Saturation: 2+2+3+2+stores+3+6.
  // Entered: 10 guard clocks, ten or fifteen per trip, one cheaper exit, six to return.
  it.each([
    [8, 0, 17],
    [8, 7, 85],
    [8, 8, 21],
    [8, 15, 21],
    [8, 16, 21],
    [16, 0, 17],
    [16, 7, 120],
    [16, 8, 135],
    [16, 15, 240],
    [16, 16, 24],
  ] as const)("covers the %i-bit path for count %i", (width, count, clocks) => {
    const cycles = shift(width, count, "rotate");
    expect(shift(width, count, width === 8 ? "word.shift.left" : "byte.shift.left")).toEqual(
      cycles,
    );
    if (cycles.kind === "range") {
      expect(Number.isFinite(cycles.maximum)).toBe(true);
      expect(cycles.minimum).toBeGreaterThanOrEqual(0);
      expect(cycles.minimum).toBeLessThanOrEqual(clocks);
      expect(cycles.maximum).toBeGreaterThanOrEqual(clocks);
    } else expect(cycles).toEqual(exact(clocks));
  });
  it.each(["entry", "counter", "flags"] as const)(
    "does not infer a bound from the label with invalid %s",
    (fault) => {
      expect(shift(16, 7, "byte.shift.left", fault)).toEqual(unknown);
    },
  );
});

function candidate(
  id: string,
  cycles: OptimizationCycleMeasurement,
  programBytes = 4,
): OptimizationCandidate {
  return {
    id,
    cost: {
      programBytes,
      pathCycles: [{ pathId: "entry", cycles }],
      resources: (["zeroPage", "residentRam", "hardwareStack", "scratch"] as const).map(
        (resource) => ({
          id: resource,
          kind: "standard",
          value: resource === "residentRam" ? 8 : 0,
        }),
      ),
    },
  };
}

/** Swap baselines too; complete balanced ties retain the current baseline rather than another ID. */
function bothOrders(
  mode: "size" | "speed" | "balanced",
  a: OptimizationCandidate,
  b: OptimizationCandidate,
  winner?: string,
  stable = false,
) {
  for (const [baseline, other] of [
    [a, b],
    [b, a],
  ] as const) {
    if (mode === "balanced" && stable) {
      expect(selectOptimizationCandidate(mode, baseline, [other])).toEqual({
        kind: "selected",
        candidateId: baseline.id,
        tieBreak: "none",
        incomparableComponents: [],
      });
      continue;
    }
    expect(selectOptimizationCandidate(mode, baseline, [other])).toMatchObject(
      winner
        ? { kind: "selected", candidateId: winner, tieBreak: stable ? "stableId" : "none" }
        : { kind: "none" },
    );
  }
}

describe("whole-path ranking", () => {
  it.each(["speed", "size", "balanced"] as const)("uses the complete placed path in %s", (mode) => {
    bothOrders(mode, candidate("a-branch", short()), candidate("z-fixed", exact(9)), "z-fixed");
  });
  it("prefers fewer bytes before clocks in size mode", () => {
    bothOrders(
      "size",
      candidate("z-small", exact(20), 3),
      candidate("a-fast", exact(9)),
      "z-small",
    );
  });
  it.each(["speed", "size", "balanced"] as const)(
    "never turns crossing or unknown costs into an ID tie in %s",
    (mode) => {
      bothOrders(mode, candidate("a", range(8, 12)), candidate("z", range(9, 11)));
      bothOrders(mode, candidate("a", unknown), candidate("z", exact(9)));
      bothOrders(mode, candidate("a", exact(9)), candidate("z", exact(9)), "a", true);
    },
  );
});

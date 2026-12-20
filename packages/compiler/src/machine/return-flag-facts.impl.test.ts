import { describe, expect, it } from "vitest";
import { NMOS_6510, nmosInstructionState } from "../target/nmos6510.js";
import { nop, state } from "./lowering-test-support.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineTerminator,
} from "./machine-types.js";
import { returnSettlesFlags } from "./return-flag-facts.js";

/** The entry label of the callee every case below asks about. */
const CALLEE = "fn.masked";

/** One instruction carrying the documented architectural effects of its mnemonic. */
function real(opcode: string, mode = "implied"): MachineInstruction {
  const facts = nmosInstructionState(NMOS_6510, opcode, mode);
  if (facts === null) throw new Error(`No documented form for ${opcode} ${mode}`);
  return Object.freeze({
    ...nop(),
    opcode,
    mode,
    uses: state(facts.usesRegisters, facts.usesFlags),
    defines: state(facts.definesRegisters, facts.definesFlags),
  });
}

/** One instruction built from the inert default, overriding only what a case needs. */
function instruction(overrides: Partial<MachineInstruction> = {}): MachineInstruction {
  return Object.freeze({ ...nop(), ...overrides });
}

/**
 * A plain direct call naming one label, with the documented effects of `jsr`:
 * the stack pointer only, which is exactly why a scan must not step over it.
 */
function call(label = CALLEE, overrides: Partial<MachineInstruction> = {}): MachineInstruction {
  return Object.freeze({
    ...real("jsr", "absolute"),
    operand: Object.freeze({ kind: "label" as const, label }),
    ...overrides,
  });
}

/** Structured terminators of every kind a body can end a block with. */
const RETURN: MachineTerminator = Object.freeze({ kind: "return" as const });
const jump = (target: string): MachineTerminator =>
  Object.freeze({
    kind: "jump" as const,
    opcode: "jmp" as const,
    target,
    cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
  });
const fallthrough = (target: string): MachineTerminator =>
  Object.freeze({ kind: "fallthrough" as const, target });
const branch = (target: string, untaken: string): MachineTerminator =>
  Object.freeze({
    kind: "branch" as const,
    opcode: "bne",
    target,
    fallthrough: untaken,
    uses: state([], ["z"]),
    cost: Object.freeze({ bytes: 2, minCycles: 2, maxCycles: 3 }),
  });
const longBranch = (target: string, untaken: string): MachineTerminator =>
  Object.freeze({
    kind: "long-branch" as const,
    opcode: "beq",
    fallthrough: untaken,
    jump: Object.freeze({
      opcode: "jmp" as const,
      target,
      cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
    }),
    uses: state([], ["z"]),
    cost: Object.freeze({ bytes: 5, minCycles: 2, maxCycles: 5 }),
  });

/** One block whose terminator returns unless a case replaces it. */
function block(
  label: string,
  instructions: readonly MachineInstruction[],
  terminator: MachineTerminator = RETURN,
  overrides: Partial<MachineBlock> = {},
): MachineBlock {
  return Object.freeze({
    label,
    instructions: Object.freeze(instructions),
    terminator,
    ...overrides,
  });
}

/** One body with a stable entry label and the blocks a case needs. */
function body(id: string, blocks: readonly MachineBlock[]): MachineFunction {
  return Object.freeze({ id, blocks: Object.freeze(blocks) });
}

/** The caller, which never matters to the answer except when it is the callee. */
const MAIN = body("fn.main", [block("fn.main.0", [call()])]);

/** Ask the question about one callee body, with any further bodies it may call. */
function settles(
  callee: MachineFunction,
  others: readonly MachineFunction[] = [],
  caller: MachineFunction = MAIN,
): boolean {
  const bodies = new Map([callee, ...others].map((fn) => [fn.id, fn] as const));
  return returnSettlesFlags(bodies, call(callee.id), caller);
}

/** A body whose only exit settles the pair from a masked load. */
const MASKED = body("fn.inner", [
  block("fn.inner.0", [real("lda", "absolute"), real("and", "immediate")]),
]);

/**
 * A variable shift with the loop counter's flags at its exit: the counted loop
 * ends with `dex; bne`, so Z describes X, and the exit block writes no A at all.
 */
const SHIFT = body("fn.shift", [
  block(
    "fn.shift.0",
    [real("ldx", "absolute"), real("lda", "absolute")],
    fallthrough("fn.shift.1"),
  ),
  block(
    "fn.shift.1",
    [real("asl", "accumulator"), real("dex")],
    branch("fn.shift.1", "fn.shift.2"),
  ),
  block("fn.shift.2", []),
]);

describe("a returned byte whose flags describe it", () => {
  it("accepts an exit whose last write of A set both flags", () => {
    expect(settles(body(CALLEE, [block(`${CALLEE}.0`, MASKED.blocks[0]!.instructions)]))).toBe(
      true,
    );
  });

  it("accepts a bare load returned", () => {
    expect(settles(body(CALLEE, [block(`${CALLEE}.0`, [real("lda", "absolute")])]))).toBe(true);
  });

  it("accepts a store after the producer, which writes no flag", () => {
    const callee = body(CALLEE, [
      block(`${CALLEE}.0`, [real("lda", "absolute"), real("sta", "absolute")]),
    ]);
    expect(settles(callee)).toBe(true);
  });

  it("accepts two exits that both settle the pair", () => {
    const callee = body(CALLEE, [
      block(`${CALLEE}.0`, [real("lda", "absolute"), real("and", "immediate")]),
      block(`${CALLEE}.1`, [real("lda", "immediate")]),
    ]);
    expect(settles(callee)).toBe(true);
  });

  // Jumps, fall-throughs and branches between a body's own blocks are ordinary
  // control flow; only the return blocks they reach decide the answer.
  it("accepts intra-body edges of every kind into a settling exit", () => {
    for (const edge of [
      jump(`${CALLEE}.1`),
      fallthrough(`${CALLEE}.1`),
      branch(`${CALLEE}.1`, `${CALLEE}.1`),
      longBranch(`${CALLEE}.1`, `${CALLEE}.1`),
      jump(CALLEE),
    ]) {
      const callee = body(CALLEE, [
        block(`${CALLEE}.0`, [real("asl", "accumulator"), real("dex")], edge),
        block(`${CALLEE}.1`, [real("lda", "absolute")]),
      ]);
      expect(settles(callee)).toBe(true);
    }
  });

  // The weakest exit governs: one of these leaves the flags of a loop counter.
  it("refuses when one of two exits does not settle the pair", () => {
    const callee = body(CALLEE, [
      block(`${CALLEE}.0`, [real("lda", "absolute"), real("and", "immediate")]),
      block(`${CALLEE}.1`, [real("dex")]),
    ]);
    expect(settles(callee)).toBe(false);
  });

  // The value falls out of a shift loop into a block holding nothing but the
  // return, so the flags belong to the loop counter and say nothing about A.
  it("refuses an exit that writes no A at all", () => {
    expect(settles(body(CALLEE, [block(`${CALLEE}.0`, [])]))).toBe(false);
    expect(settles(SHIFT)).toBe(false);
  });

  it("refuses a later write of either flag", () => {
    for (const opcode of ["cmp", "cpx", "cpy"]) {
      const callee = body(CALLEE, [
        block(`${CALLEE}.0`, [real("lda", "absolute"), real(opcode, "immediate")]),
      ]);
      expect(settles(callee)).toBe(false);
    }
  });

  // No documented mnemonic writes A without writing both flags, so this one is
  // built. The barrier is kept because the claim is about this write settling
  // the pair, not about which opcodes happen to do so today.
  it("refuses a write of A that settles no flag", () => {
    const silent = instruction({ opcode: "lda", mode: "absolute", defines: state(["a"]) });
    expect(settles(body(CALLEE, [block(`${CALLEE}.0`, [silent])]))).toBe(false);
  });

  it("refuses a body with no reachable return", () => {
    const callee = body(CALLEE, [
      block(`${CALLEE}.0`, [real("lda", "absolute")], Object.freeze({ kind: "unreachable" })),
    ]);
    expect(settles(callee)).toBe(false);
    expect(settles(body(CALLEE, []))).toBe(false);
  });

  it("refuses a call the program cannot resolve to a body", () => {
    const callee = body(CALLEE, [block(`${CALLEE}.0`, [real("lda", "absolute")])]);
    expect(returnSettlesFlags(new Map(), call(CALLEE), MAIN)).toBe(false);
    expect(returnSettlesFlags(new Map([[callee.id, callee]]), call("fn.other"), MAIN)).toBe(false);
  });

  it("refuses an operand that is not a plain entry label", () => {
    const callee = body(CALLEE, [block(`${CALLEE}.0`, [real("lda", "absolute")])]);
    const bodies = new Map([[callee.id, callee]]);
    for (const operand of [
      Object.freeze({ kind: "label" as const, label: CALLEE, offset: 2 }),
      Object.freeze({ kind: "label" as const, label: CALLEE, addressByte: "low" as const }),
      Object.freeze({
        kind: "label" as const,
        label: CALLEE,
        addressTransform: "block-index" as const,
      }),
      Object.freeze({ kind: "absolute" as const, value: 0x0900 }),
      null,
    ])
      expect(returnSettlesFlags(bodies, call(CALLEE, { operand }), MAIN)).toBe(false);
  });

  // Recursion is rejected by the language, so no accepted program reaches this.
  // It stays because a certificate resting on its own conclusion is not one.
  it("refuses a body asked about itself", () => {
    const self = body(CALLEE, [block(`${CALLEE}.0`, [real("lda", "absolute")])]);
    expect(settles(self, [], self)).toBe(false);
  });
});

describe("a returned byte that another call produced", () => {
  // `lda n; jsr g; rts`: the load is not the last write of A — the call is.
  it("refuses a load followed by a call into a body that does not settle the pair", () => {
    const wrapper = body(CALLEE, [
      block(`${CALLEE}.0`, [real("lda", "absolute"), real("sta", "absolute"), call(SHIFT.id)]),
    ]);
    expect(settles(wrapper, [SHIFT])).toBe(false);
  });

  it("refuses a call whose target the program cannot resolve", () => {
    const wrapper = body(CALLEE, [
      block(`${CALLEE}.0`, [real("lda", "absolute"), call("fn.gone")]),
    ]);
    expect(settles(wrapper)).toBe(false);
  });

  it("refuses a call that is not a plain entry label", () => {
    const offset = call(MASKED.id, {
      operand: Object.freeze({ kind: "label" as const, label: MASKED.id, offset: 1 }),
    });
    const wrapper = body(CALLEE, [block(`${CALLEE}.0`, [real("lda", "absolute"), offset])]);
    expect(settles(wrapper, [MASKED])).toBe(false);
  });

  // Positive control: a wrapper that returns a settling body's result unchanged
  // keeps that body's answer, and a store after the call writes no flag.
  it("accepts a wrapper forwarding a body that settles the pair", () => {
    const wrapper = body(CALLEE, [
      block(`${CALLEE}.0`, [real("lda", "absolute"), call(MASKED.id), real("sta", "absolute")]),
    ]);
    expect(settles(wrapper, [MASKED])).toBe(true);
  });

  it("accepts a wrapper whose call is followed by its own settling write", () => {
    const wrapper = body(CALLEE, [block(`${CALLEE}.0`, [call(SHIFT.id), real("lda", "absolute")])]);
    expect(settles(wrapper, [SHIFT])).toBe(true);
  });

  it("follows a chain of wrappers and refuses a cycle among them", () => {
    const middle = body("fn.middle", [block("fn.middle.0", [call(MASKED.id)])]);
    const outer = body(CALLEE, [block(`${CALLEE}.0`, [call(middle.id)])]);
    expect(settles(outer, [middle, MASKED])).toBe(true);
    const loopA = body("fn.a", [block("fn.a.0", [call("fn.b")])]);
    const loopB = body("fn.b", [block("fn.b.0", [call("fn.a")])]);
    expect(settles(body(CALLEE, [block(`${CALLEE}.0`, [call(loopA.id)])]), [loopA, loopB])).toBe(
      false,
    );
  });

  // A shared routine placed inside the body — a multiply loop called from the
  // body's own prologue — returns through the return blocks it reaches.
  it("asks a routine inside the body about the returns that routine reaches", () => {
    const multiply = (tail: readonly MachineInstruction[]) =>
      body(CALLEE, [
        block(`${CALLEE}.0`, [real("lda", "absolute"), call(`${CALLEE}.1`)]),
        block(
          `${CALLEE}.1`,
          [real("ror", "accumulator"), real("dex")],
          branch(`${CALLEE}.1`, `${CALLEE}.2`),
        ),
        block(`${CALLEE}.2`, tail),
      ]);
    expect(settles(multiply([real("lda", "zero-page")]))).toBe(true);
    expect(settles(multiply([]))).toBe(false);
  });

  /**
   * A divide-shaped body: the prologue calls a routine placed inside the body,
   * then loads the result and returns. The routine itself ends in a bare `rts`,
   * which lands back in the prologue, not in the caller.
   */
  const divide = (extra: readonly MachineBlock[] = [], prologueEdge: MachineTerminator = RETURN) =>
    body(CALLEE, [
      block(
        `${CALLEE}.0`,
        [real("lda", "absolute"), call(`${CALLEE}.1`), real("lda", "zero-page")],
        prologueEdge,
      ),
      block(
        `${CALLEE}.1`,
        [real("rol", "accumulator"), real("dex")],
        branch(`${CALLEE}.1`, `${CALLEE}.2`),
      ),
      block(`${CALLEE}.2`, []),
      ...extra,
    ]);

  it("does not count a routine's own rts as an exit of the body", () => {
    expect(settles(divide())).toBe(true);
  });

  // The same `rts` reached from the entry along a jump really returns to the
  // caller, with the counter's flags.
  it("refuses when the routine's rts is also reached from the entry", () => {
    expect(settles(divide([], jump(`${CALLEE}.2`)))).toBe(false);
  });

  it("refuses when anything else names a block only the routine reaches", () => {
    const jumper = body("fn.other", [block("fn.other.0", [], jump(`${CALLEE}.2`))]);
    expect(settles(divide(), [jumper])).toBe(false);
    const address = instruction({
      opcode: "lda",
      mode: "immediate",
      operand: Object.freeze({ kind: "label" as const, label: `${CALLEE}.2`, addressByte: "low" }),
    });
    const taker = body("fn.other", [block("fn.other.0", [address])]);
    expect(settles(divide(), [taker])).toBe(false);
    const dispatcher = body("fn.other", [
      block("fn.other.0", [], RETURN, { indirectTargets: Object.freeze([`${CALLEE}.2`]) }),
    ]);
    expect(settles(divide(), [dispatcher])).toBe(false);
    // A block of the body itself that neither the entry nor the routine reaches.
    expect(settles(divide([block(`${CALLEE}.9`, [], jump(`${CALLEE}.2`))]))).toBe(false);
  });

  // No shortcut for a return whose reachability is unknown: nothing here
  // reaches it, so it may be entered some other way and keeps counting.
  it("keeps a return that neither the entry nor a routine reaches", () => {
    expect(settles(divide([block(`${CALLEE}.9`, [])]))).toBe(false);
  });

  // The caller's own body is never checked as a whole, so the walk of a routine
  // inside it has to refuse by itself when it meets a way out.
  it("refuses a routine inside the caller whose walk leaves the body", () => {
    const caller = (edge: MachineTerminator, overrides: Partial<MachineBlock> = {}) =>
      body("fn.main", [
        block("fn.main.0", [call("fn.main.1")], jump("fn.main.2")),
        block("fn.main.1", [real("lda", "absolute")], edge, overrides),
        block("fn.main.2", []),
      ]);
    const ask = (fn: MachineFunction) => returnSettlesFlags(new Map(), call("fn.main.1"), fn);
    expect(ask(caller(jump(MASKED.id)))).toBe(false);
    expect(ask(caller(RETURN, { indirectTargets: Object.freeze([MASKED.id]) }))).toBe(false);
    expect(ask(caller(RETURN))).toBe(true);
  });

  it("refuses a call naming the body's own entry", () => {
    for (const label of [CALLEE, `${CALLEE}.0`]) {
      const self = body(CALLEE, [block(`${CALLEE}.0`, [real("lda", "absolute"), call(label)])]);
      expect(settles(self)).toBe(false);
    }
  });

  it("refuses a raw transfer met on the way back", () => {
    for (const [opcode, mode] of [
      ["jmp", "absolute"],
      ["rts", "implied"],
      ["rti", "implied"],
      ["brk", "implied"],
    ] as const) {
      const callee = body(CALLEE, [
        block(`${CALLEE}.0`, [real("lda", "absolute"), real(opcode, mode)]),
      ]);
      expect(settles(callee)).toBe(false);
    }
  });
});

// On the NMOS 6510 a decimal add sets N and Z from the binary sum: after
// `$99 + $01` A is `$00` but Z is clear. Only an add made with D clear vouches.
describe("a returned byte from a decimal add or subtract", () => {
  /** The BCD add the code generator emits: `lda; sed; clc; adc; cld`. */
  const bcd = (opcode = "adc") =>
    body("fn.bcd", [
      block("fn.bcd.0", [
        real("lda", "zero-page"),
        real("sed"),
        real(opcode === "adc" ? "clc" : "sec"),
        real(opcode, "zero-page"),
        real("cld"),
      ]),
    ]);

  it("refuses an add or subtract made with D set, though a cld follows it", () => {
    expect(settles(bcd("adc"))).toBe(false);
    expect(settles(bcd("sbc"))).toBe(false);
  });

  it("refuses a wrapper returning a decimal add unchanged", () => {
    const wrapper = body(CALLEE, [block(`${CALLEE}.0`, [real("lda", "absolute"), call("fn.bcd")])]);
    expect(settles(wrapper, [bcd()])).toBe(false);
  });

  it("refuses an add after a status restore that may set D", () => {
    const callee = body(CALLEE, [
      block(`${CALLEE}.0`, [real("plp"), real("clc"), real("adc", "immediate")]),
    ]);
    expect(settles(callee)).toBe(false);
  });

  // A decimal window could be open across a block edge when the body sets D
  // anywhere, so the start of a block proves nothing then.
  it("refuses an add at a block start when the body sets D elsewhere", () => {
    const callee = body(CALLEE, [
      block(`${CALLEE}.0`, [real("sed")], fallthrough(`${CALLEE}.1`)),
      block(`${CALLEE}.1`, [real("adc", "immediate")]),
    ]);
    expect(settles(callee)).toBe(false);
  });

  // Positive controls: a binary add, and one that a cld proves binary.
  it("accepts a binary add and an add after a cld", () => {
    expect(
      settles(body(CALLEE, [block(`${CALLEE}.0`, [real("clc"), real("adc", "immediate")])])),
    ).toBe(true);
    const proved = body(CALLEE, [
      block(`${CALLEE}.0`, [real("sed"), real("cld"), real("clc"), real("adc", "immediate")]),
    ]);
    expect(settles(proved)).toBe(true);
  });
});

describe("a body that leaves other than by its own returns", () => {
  /** A body whose return settles the pair but whose other block leaves by `edge`. */
  function leavingBy(edge: MachineTerminator, overrides: Partial<MachineBlock> = {}) {
    return body(CALLEE, [
      block(`${CALLEE}.0`, [real("lda", "absolute")], branch(`${CALLEE}.1`, `${CALLEE}.2`)),
      block(`${CALLEE}.1`, [real("lda", "immediate")]),
      block(`${CALLEE}.2`, [real("lda", "absolute")], edge, overrides),
    ]);
  }

  // The tail exit hands back whatever the continued body leaves, which the
  // callee's own return blocks say nothing about.
  it("refuses a jump or fall-through into another body", () => {
    expect(settles(leavingBy(jump(SHIFT.id)), [SHIFT])).toBe(false);
    expect(settles(leavingBy(fallthrough(SHIFT.id)), [SHIFT])).toBe(false);
    expect(settles(leavingBy(jump(MASKED.id)), [MASKED])).toBe(false);
  });

  it("refuses a branch to a foreign label", () => {
    expect(settles(leavingBy(branch("fn.elsewhere", `${CALLEE}.1`)))).toBe(false);
    expect(settles(leavingBy(longBranch("fn.elsewhere", `${CALLEE}.1`)))).toBe(false);
    expect(settles(leavingBy(longBranch(`${CALLEE}.1`, "fn.elsewhere")))).toBe(false);
  });

  it("refuses a run-time dispatch", () => {
    expect(settles(leavingBy(RETURN, { indirectTargets: Object.freeze([MASKED.id]) }))).toBe(false);
  });

  it("refuses a raw transfer instruction in a block that is not an exit", () => {
    const callee = body(CALLEE, [
      block(`${CALLEE}.0`, [real("jmp", "indirect")], fallthrough(`${CALLEE}.1`)),
      block(`${CALLEE}.1`, [real("lda", "absolute")]),
    ]);
    expect(settles(callee)).toBe(false);
  });

  // Positive control: the same body with every edge kept inside settles.
  it("accepts the same body once every edge stays inside", () => {
    expect(settles(leavingBy(jump(`${CALLEE}.1`)))).toBe(true);
    expect(settles(leavingBy(RETURN))).toBe(true);
  });
});

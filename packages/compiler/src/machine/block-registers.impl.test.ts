import { describe, expect, it } from "vitest";
import { body, instruction } from "../../test-support/placed-program.js";
import { chooseBlockRegisters, withBlocks } from "./block-registers.js";
import { refusedRegisterBlocks } from "./block-registers-check.js";
import { createC64InterruptEntry } from "./lower-c64-interrupt.js";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile } from "./lowering-test-support.js";
import type { MachineFunction, MachineInstruction, MachineProgram } from "./machine-types.js";

const { cpu } = selectedProfile();
const NONE: ReadonlySet<string> = new Set();

/** One instruction; `sta [t]` uses the home `t`, everything else is written as in the fixture. */
function one(text: string): MachineInstruction {
  const [, opcode, home] = /^\s*(\w+) \[(\w+)\]\s*$/u.exec(text) ?? [];
  if (opcode === undefined || home === undefined) return instruction(text);
  const operand = { kind: "storage", requestId: home, offset: 0 } as const;
  const access = (kind: "read" | "write", order: number) =>
    ({ kind, address: operand, width: 1, volatile: false, order }) as const;
  const memory = opcode.startsWith("st")
    ? [access("write", 0)]
    : opcode === "inc" || opcode === "dec"
      ? [access("read", 0), access("write", 1)]
      : [access("read", 0)];
  return machineInstruction(cpu, opcode, "storage", operand, memory);
}
const lines = (text: string) => text.split(";").map((part) => part.trim());

/** How a block ends that lets a branch look at its flags, with the blocks it goes to. */
const BRANCH = "bne f.a else f.b\nf.a: lda #1; rts\nf.b: lda #2; rts";

/** A program whose first function starts with this code; `last` ends that block and may add more. */
function program(text: string, last = "rts", others: readonly MachineFunction[] = []) {
  const [block, ...rest] = body("f", `f.entry: ${last}`).blocks.map((b) => ({
    ...b,
    instructions: b.instructions.map((i) =>
      i.operand?.kind === "label" && i.operand.label.startsWith("[")
        ? one(`${i.opcode} ${i.operand.label}`)
        : i,
    ),
  }));
  const instructions = text === "" ? [] : lines(text).map(one);
  const functions = [{ id: "f", blocks: [{ ...block!, instructions }, ...rest] }, ...others];
  const reset = lines("jsr f; lda #0; ldx #0; ldy #0; clc; clv; cld").map(one);
  const end = { kind: "return" } as const;
  const startup = {
    id: "startup",
    blocks: [{ label: "go", instructions: reset, terminator: end }],
  };
  return { functions, startup, data: [], requiredStorage: [] } satisfies MachineProgram;
}
const show = ({ functions }: Pick<MachineProgram, "functions">) =>
  functions[0]!.blocks[0]!.instructions.map(({ opcode, mode, operand }) => {
    if (operand === null) return opcode;
    if (operand.kind === "storage") return `${opcode} [${operand.requestId}]`;
    if (operand.kind === "immediate") return `${opcode} #${String(operand.value)}`;
    if (operand.kind !== "absolute") return `${opcode} ${"label" in operand ? operand.label : ""}`;
    return `${opcode} $${operand.value.toString(16)}${/-[xy]$/u.test(mode) ? `,${mode.at(-1)}` : ""}`;
  }).join("; ");
/** The code after the choice, which the check has to accept as well. */
function chosen(input: MachineProgram, kept = NONE, speed = false): string {
  const blocks = chooseBlockRegisters(input, kept, speed, cpu);
  if (blocks.size === 0) return "unchanged";
  const after = { ...input, functions: withBlocks(input, blocks).functions };
  expect(refusedRegisterBlocks(input, after, kept)).toEqual(new Set());
  return show(after);
}
/** Whether the check accepts this code in the place of the other. */
const accepts = (before: string, after: string, last?: string, others?: MachineFunction[]) => {
  const old = program(before, last, others);
  const now = program(after, last, others);
  // Everything but the changed code is the very same object, as it is in the compiler.
  const [fn, ...rest] = old.functions;
  const [block, ...more] = fn!.blocks;
  const { instructions } = now.functions[0]!.blocks[0]!;
  const functions = [{ ...fn!, blocks: [{ ...block!, instructions }, ...more] }, ...rest];
  return refusedRegisterBlocks(old, { ...old, functions }, NONE)?.size === 0;
};

describe("one register or one home for every value of a block", () => {
  it.each([
    [
      "an index",
      "lda $c000; sta [t]; lda $c001; sta $c002; ldx [t]; lda $3000,x; sta $c003",
      "ldx $c000; lda $c001; sta $c002; lda $3000,x; sta $c003",
    ],
    [
      "the second operand of a sum",
      "lda $c000; sta [t]; lda $c001; clc; adc [t]; sta $c002",
      "lda $c000; clc; adc $c001; sta $c002",
    ],
    [
      "a comparison",
      "lda $c000; sta [t]; lda $c001; sta $c002; lda [t]; cmp $c003",
      "ldx $c000; lda $c001; sta $c002; cpx $c003",
    ],
    [
      "a copy",
      "lda $c000; sta [t]; lda $c001; sta $c002; lda [t]; sta $c003",
      "ldx $c000; lda $c001; sta $c002; stx $c003",
    ],
    ["a value nobody reads", "lda $c000; sta [t]; sta $c001", "lda $c000; sta $c001"],
  ])("should give %s a register", (_, before, after) => {
    expect(chosen(program(before))).toBe(after);
  });

  it("should keep the home of an index whose register holds another index in between", () => {
    const before =
      "lda $c000; sta [t]; ldx $c001; lda $3000,x; sta $c002; ldx [t]; lda $3000,x; sta $c003";
    expect(chosen(program(before))).toBe("unchanged");
    // The value of X is the other index by then.
    const wrong = "ldx $c000; ldx $c001; lda $3000,x; sta $c002; lda $3000,x; sta $c003";
    expect(accepts(before, wrong)).toBe(false);
  });

  it("should keep the home of a value whose registers are all overwritten", () => {
    const before =
      "lda $c000; sta [t]; ldx $c001; ldy $c002; lda $3000,x; sta $3000,y; lda [t]; sta $c003";
    expect(chosen(program(before))).toBe("unchanged");
    const wrong = "lda $c000; tax; ldx $c001; ldy $c002; lda $3000,x; sta $3000,y; stx $c003";
    expect(accepts(before, wrong)).toBe(false);
  });

  it("should keep the home of a value that is counted in it", () => {
    const before = "stx [t]; inc [t]; lda [t]; sta $c000; stx $c001";
    expect(chosen(program(before))).toBe("unchanged");
    expect(accepts(before, "inx; stx $c000; stx $c001")).toBe(false);
  });

  it("should set the flags that the branch behind the read needs", () => {
    const before = "lda $c000; sta [t]; inc $c001; lda [t]";
    const input = program(before, BRANCH);
    expect(chosen(input)).toBe("ldx $c000; inc $c001; txa");
    // Without a load the branch would look at the counter instead.
    const wrong = "lda $c000; inc $c001";
    expect(accepts(before, wrong, BRANCH)).toBe(false);
  });

  it("should not load a value that A still holds while the flags describe it", () => {
    const masked = "lda $c000; and #7";
    expect(chosen(program(`${masked}; sta [t]; lda [t]`, BRANCH))).toBe(masked);
    // What a call returns in A comes with any flags, and one transfer sets them.
    const help = [body("help", "help.entry: lda #0; ldx #1; rts")];
    const returned = "jsr help; sta [t]; lda [t]";
    expect(chosen(program(returned, BRANCH, help))).toBe("jsr help; tax");
    expect(accepts(returned, "jsr help", BRANCH, help)).toBe(false);
    // The flags of a decimal sum are not those of its result.
    const sum = "sed; lda $c000; clc; adc $c001; cld";
    expect(chosen(program(`${sum}; sta [t]; lda [t]`, BRANCH))).toBe(`${sum}; tax`);
  });

  it("should still set them after another value has left the block", () => {
    const first = "lda $c000; sta [t]; lda $c001; sta $c002; ldx [t]; stx $c003";
    const input = program(`${first}; lda $c004; sta [u]; inc $c005; lda [u]`, BRANCH);
    expect(chosen(input)).toBe(
      "ldx $c000; lda $c001; sta $c002; stx $c003; ldx $c004; inc $c005; txa",
    );
  });

  it("should not keep a value in a register over a call", () => {
    const others = [body("help", "help.entry: ldx #1; rts")];
    const before = "lda $c000; sta [t]; jsr help; lda [t]; sta $c001";
    expect(chosen(program(before, "rts", others))).toBe("unchanged");
    expect(accepts(before, "ldx $c000; jsr help; stx $c001", "rts", others)).toBe(false);
  });

  it("should count every register and flag as read where nobody can tell who called", () => {
    const [before, after] = [
      "lda $c000; sta [t]; lda $c001; sta $c002; lda [t]; sta $c003",
      "ldx $c000; lda $c001; sta $c002; stx $c003",
    ];
    /** Whether the check accepts the same change in a program that enters the function otherwise. */
    const entered = (by: (old: MachineProgram) => Partial<MachineProgram>, last?: string) => {
      const old = { ...program(before, last), ...by(program(before, last)) };
      const [fn, ...rest] = old.functions;
      const [block, ...more] = fn!.blocks;
      const { instructions } = program(after).functions[0]!.blocks[0]!;
      const now = { ...fn!, blocks: [{ ...block!, instructions }, ...more] };
      return refusedRegisterBlocks(old, { ...old, functions: [now, ...rest] }, NONE)?.size === 0;
    };
    const starting = (text: string) => ({ startup: body("startup", `go: ${text}`) });
    expect(entered(() => ({}))).toBe(true);
    expect(entered(() => starting("cli; rts"))).toBe(false);
    // Code that uses the address as a value, and a routine that nobody calls but that calls it.
    const vector = "lda f; sta $0318; jsr f; lda #0; ldx #0; ldy #0; clc; clv; cld; rts";
    expect(entered(() => starting(vector))).toBe(false);
    const relay = body("relay", "relay.entry: jsr f; lda #0; rts");
    expect(entered(({ functions: [f] }) => ({ functions: [f!, relay], ...starting("rts") }))).toBe(
      false,
    );
    expect(
      entered(({ startup }) => {
        const blocks = startup.blocks.map((block) => ({ ...block, indirectTargets: ["f"] }));
        return { startup: { ...startup, blocks } };
      }),
    ).toBe(false);
    // The end of the program gives back what start-up saved, and that is not X.
    const ends = (code: string) =>
      entered(() => {
        const { blocks } = body("startup", `go: jsr main; -> startup.restore\nx: ${code}`);
        return {
          startup: {
            id: "startup",
            blocks: [blocks[0]!, { ...blocks[1]!, label: "startup.restore" }],
          },
        };
      }, "-> startup.restore");
    expect(ends("lda #1; rts")).toBe(true);
    expect(ends("stx $c004; rts")).toBe(false);
    // Nothing has set N and Z again there, and those it does give back.
    expect(ends("rts")).toBe(false);
    // The same for code that is not in the program, wherever it is called.
    const [plain, inX] = [`${before}; `, `${after}; `];
    expect(accepts(`${plain}lda #1; ldx #1; jsr $ffd2`, `${inX}lda #1; ldx #1; jsr $ffd2`)).toBe(
      true,
    );
    expect(accepts(`${plain}lda #1; jsr $ffd2`, `${inX}lda #1; jsr $ffd2`)).toBe(false);
  });

  it("should refuse a handler that leaves other registers than its entry has saved", () => {
    const variant = {
      id: "c64_kernal_nminv_exclusive",
      terminal: "rti",
      registerSaveOwner: "compiler",
    } as unknown as Parameters<typeof createC64InterruptEntry>[2];
    const context = { domain: "nmi" } as unknown as MachineFunction["executionContext"] & {};
    const profile = selectedProfile();
    /** The entry of an NMI whose handler has this code. */
    const entry = (text: string, saved: readonly ("a" | "x" | "y")[]) => {
      const handler = { ...program(text).functions[0]!, id: "handler", executionContext: context };
      return createC64InterruptEntry(handler, "nmi", variant, null, profile, new Set(saved));
    };
    const [before, after] = [
      "lda $c000; sta [t]; lda $c001; sta $c002; lda [t]; sta $c003",
      // The home keeps its value, so nothing but X can make the check refuse.
      "ldx $c000; stx [t]; lda $c001; sta $c002; stx $c003",
    ];
    const refused = (...saved: ("a" | "x" | "y")[]) => {
      const old = { ...program(""), functions: [body("f", "f.entry: rts"), entry(before, saved)] };
      // The choice leaves it alone, whatever it saves.
      expect(chooseBlockRegisters(old, NONE, false, cpu).size).toBe(0);
      const { blocks } = old.functions[1]!;
      const { instructions } = entry(after, saved).blocks[0]!;
      const now = { ...old.functions[1]!, blocks: [{ ...blocks[0]!, instructions }] };
      return refusedRegisterBlocks(old, { ...old, functions: [old.functions[0]!, now] }, NONE)!;
    };
    expect(refused("a").size).toBe(1);
    expect(refused("a", "x").size).toBe(0);
  });

  it("should follow a register that was changed before a call through the call and back", () => {
    const before = "lda $c000; sta [t]; lda $c001; sta $c002; lda [t]; sta $c003; jsr help";
    const after = "ldy $c000; lda $c001; sta $c002; sty $c003; jsr help";
    const [keeps, sets] = ["ldx #1", "ldy #1"].map((code) => [
      body("help", `help.entry: ${code}; rts`),
    ]);
    const next = "-> f.next\nf.next: sty $c004; rts";
    expect(accepts(before, after, "rts", keeps)).toBe(true);
    expect(accepts(before, after, next, sets)).toBe(true);
    // Here Y still holds what it held before the call, and the next block looks at it.
    expect(accepts(before, after, next, keeps)).toBe(false);
    expect(accepts(`${before}; sty $c004`, `${after}; sty $c004`, "rts", sets)).toBe(true);
    expect(accepts(`${before}; sty $c004`, `${after}; sty $c004`, "rts", keeps)).toBe(false);
    expect(accepts(`${before}; tya; sta $c004`, `${after}; tya; sta $c004`, "rts", keeps)).toBe(
      false,
    );
  });

  it("should leave reads and writes of the hardware in their order and number", () => {
    const before = "lda $d012; sta [t]; lda $d019; clc; adc [t]; sta $c000";
    expect(chosen(program(before))).toBe("lda $d012; clc; adc $d019; sta $c000");
    expect(accepts(before, "lda $d019; clc; adc $d012; sta $c000")).toBe(false);
    expect(accepts(before, "lda $d012; lda $d012; clc; adc $d019; sta $c000")).toBe(false);
    const twice = "lda $c000; sta [t]; sta $d020; lda $c001; sta $c002; lda [t]; sta $d020";
    expect(accepts(twice, "lda $c000; tax; sta $d020; lda $c001; sta $c002")).toBe(false);
  });

  it("should leave a block alone that is entered or left in the middle", () => {
    // A holds the value all the time, so nothing else keeps the choice from dropping the load.
    const input = program("lda $c000; sta [t]; sta $c001; lda [t]; sta $c003");
    const skip = machineInstruction(cpu, "bne", "relative", { kind: "label", label: "f.entry" });
    const [fn] = input.functions;
    const [block] = fn!.blocks;
    const instructions = block!.instructions.toSpliced(3, 0, skip);
    const jumping = { ...input, functions: [{ ...fn!, blocks: [{ ...block!, instructions }] }] };
    expect(chosen(input)).not.toBe("unchanged");
    expect(chosen(jumping)).toBe("unchanged");
  });

  it("should add in decimal mode where the value was added in decimal mode", () => {
    const before = "sed; lda $c000; sta [t]; lda $c001; clc; adc [t]; cld; sta $c002";
    expect(chosen(program(before))).toBe("sed; lda $c000; clc; adc $c001; cld; sta $c002");
    expect(accepts(before, "sed; lda $c000; clc; cld; adc $c001; sta $c002")).toBe(false);
    // The flags of a decimal sum are not those of its result, which only a load sets.
    const sum = "sed; lda $c000; clc; adc $c001; cld";
    expect(accepts(`${sum}; sta [t]; lda [t]`, sum, BRANCH)).toBe(false);
    expect(accepts(`${sum}; sta [t]; lda [t]`, `${sum}; tax; txa`, BRANCH)).toBe(true);
    const less = "sed; lda $c000; sta [t]; lda $c001; sec; sbc [t]; cld; sta $c002";
    expect(accepts(less, "sed; lda $c000; sec; sbc $c001; cld; sta $c002")).toBe(false);
  });

  it("should leave a home alone that another function or something else relies on", () => {
    const text = "lda $c000; sta [t]; lda $c001; sta $c002; ldx [t]; stx $c003";
    const [reader] = body("handler", "handler.entry: rts").blocks;
    const handler = {
      id: "handler",
      blocks: [{ ...reader!, instructions: lines("lda [t]; sta $d020").map(one) }],
    };
    // A parameter: the caller writes it, and the function called from the handler reads it.
    const shared = program(text, "rts", [handler]);
    expect(chosen(shared)).toBe("unchanged");
    expect(chosen(program(text), new Set(["t"]))).toBe("unchanged");
    const after = "ldx $c000; lda $c001; sta $c002; stx $c003";
    expect(accepts(text, after)).toBe(true);
    expect(accepts(text, after, "rts", [handler])).toBe(false);
    const alone = program(text);
    const { functions } = withBlocks(alone, chooseBlockRegisters(alone, NONE, false, cpu));
    const now = { ...alone, functions };
    expect(refusedRegisterBlocks(alone, now, NONE)?.size).toBe(0);
    expect(refusedRegisterBlocks(alone, now, new Set(["t"]))?.size).toBe(1);
  });

  it("should keep the store of a value that is read in another block or at the next call", () => {
    const [text, without] = ["lda $c000; sta [t]; sta $c001", "lda $c000; sta $c001"];
    const next = (code: string) => `-> f.a\nf.a: ${code}; rts`;
    expect(chosen(program(text, next("lda [t]; sta $c002")))).toBe("unchanged");
    expect(accepts(text, without, next("lda [t]; sta $c002"))).toBe(false);
    expect(accepts(text, without, next("lda #1; sta [t]; lda [t]; sta $c002"))).toBe(true);
    // The next call finds a new value here, so only the other block can see what is missing.
    const first = "lda #5; sta [t]; inc [t]; ";
    expect(accepts(first + text, first + without, next("lda [t]; sta $c002"))).toBe(false);
    const again = "lda [t]; sta $c001; lda $c000";
    expect(chosen(program(`${again}; sta [t]`))).toBe("unchanged");
    expect(accepts(`${again}; sta [t]`, again)).toBe(false);
  });

  it("should not count on zero page when it weighs a register against a home", () => {
    // In zero page the home costs four bytes for its store and its load, as the transfers do here.
    const text = "lda $c000; sta [t]; sta $c001; lda $c002; sta $c003; lda [t]; eor #1; sta $c004";
    expect(chosen(program(text))).toBe(
      "lda $c000; tax; sta $c001; lda $c002; sta $c003; txa; eor #1; sta $c004",
    );
    // Both values want X. With homes outside zero page the first one, which has more accesses, would
    // look like the larger saving.
    const both =
      "lda $c000; sta [r]; lda $c001; sta [q]; lda [r]; eor #1; sta $c002; " +
      "lda [r]; eor #2; sta $c003; ldx [q]; lda $c100,x; sta $c004,y";
    expect(chosen(program(both))).toBe(
      "lda $c000; sta [r]; ldx $c001; lda [r]; eor #1; sta $c002; " +
        "lda [r]; eor #2; sta $c003; lda $c100,x; sta $c004,y",
    );
  });
});

/** Run a block on real bytes, apart from everything the choice and its check know. */
function run(input: Pick<MachineProgram, "functions">, seed: number) {
  const memory = new Map<string, number>();
  const log: string[] = [];
  const r = { a: seed & 255, x: (seed * 7) & 255, y: (seed * 13) & 255, c: seed & 1, n: 0, z: 0 };
  const set = (value: number) => {
    [r.n, r.z] = [value >> 7, Number(value === 0)];
    return value;
  };
  for (const { opcode, mode, operand } of input.functions[0]!.blocks[0]!.instructions) {
    const register = opcode.at(-1)! as "a" | "x" | "y";
    const home = operand?.kind === "storage";
    const at = home
      ? operand.requestId
      : operand?.kind === "absolute"
        ? String(operand.value + (mode.endsWith("-x") ? r.x : mode.endsWith("-y") ? r.y : 0))
        : "";
    const read = () => {
      if (operand?.kind === "immediate") return Number(operand.value);
      if (!home) log.push(`read ${at}`);
      return memory.get(at) ?? (home ? 0 : (Number(at) * 31 + seed) & 255);
    };
    const write = (value: number) => {
      if (!home) log.push(`write ${at} ${value}`);
      memory.set(at, value);
    };
    const sum = (value: number) => {
      const total = r.a + value + r.c;
      r.c = total >> 8;
      r.a = set(total & 255);
    };
    if (opcode.startsWith("ld")) r[register] = set(read());
    else if (opcode.startsWith("st")) write(r[register]);
    else if (/^t[axy][axy]$/u.test(opcode)) r[register] = set(r[opcode[1] as "a" | "x" | "y"]);
    else if (opcode === "clc" || opcode === "sec") r.c = opcode === "sec" ? 1 : 0;
    else if (opcode === "adc") sum(read());
    else if (opcode === "sbc") sum(read() ^ 255);
    else if (opcode === "and") r.a = set(r.a & read());
    else if (opcode === "eor") r.a = set(r.a ^ read());
    else if (opcode === "inc" || opcode === "dec")
      write(set((read() + (opcode === "inc" ? 1 : 255)) & 255));
    else if (opcode === "inx" || opcode === "iny" || opcode === "dex" || opcode === "dey")
      r[register] = set((r[register] + (opcode.startsWith("in") ? 1 : 255)) & 255);
    else if (opcode === "cmp" || opcode === "cpx" || opcode === "cpy") {
      const left = opcode === "cmp" ? r.a : r[register];
      const right = read();
      set((left - right) & 255);
      r.c = Number(left >= right);
    } else throw new Error(opcode);
  }
  return { log, zero: r.z };
}

/** What the values that left their home are used for, as the old code tells it. */
function usesOf(before: MachineProgram, after: string): ReadonlySet<string> {
  const code = before.functions[0]!.blocks[0]!.instructions;
  const old = show(before);
  const homeOf = ({ operand }: MachineInstruction) =>
    operand?.kind === "storage" ? operand.requestId : undefined;
  const count = (text: string, home: string) => text.split(`[${home}]`).length;
  const kinds = new Set<string>();
  for (const [at, one] of code.entries()) {
    const home = homeOf(one);
    if (home === undefined || one.opcode.startsWith("st")) continue;
    if (count(after, home) >= count(old, home)) continue;
    const store = code.findLastIndex(
      (other, place) => place < at && other.opcode.startsWith("st") && homeOf(other) === home,
    );
    if (store < 0) continue;
    // A load into A is what the next instruction does with it.
    const use = one.opcode === "lda" ? (code[at + 1]?.opcode ?? "") : one.opcode;
    if (/^ld[xy]$|^ta[xy]$/u.test(use)) kinds.add("index");
    if (/^(?:adc|sbc|and|eor)$/u.test(use)) kinds.add("arithmetic");
    if (/^st[axy]$/u.test(use)) kinds.add("store");
    if (use === "cmp") kinds.add("comparison");
    if (code.slice(store + 1, at).some(({ defines }) => defines.registers.includes("x")))
      kinds.add("X taken");
  }
  return kinds;
}

it("should do the same on real bytes for arbitrary blocks, with every kind of use", () => {
  let state = 20261228;
  const pick = <T>(from: readonly T[]): T => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return from[(state >>> 12) % from.length]!;
  };
  const places = ["[t]", "[u]", "[v]", "$c000", "$c001", "$d012", "#5"] as const;
  const opcodes = "lda lda ldx ldy sta sta sta stx sty adc sbc and eor cmp inc dec clc".split(" ");
  const some = (count: number) =>
    Array.from({ length: count }, () => {
      const opcode = pick(opcodes);
      if (opcode === "clc") return opcode;
      const writes = /^(?:st|in|de)/u.test(opcode);
      const place = pick(writes ? places.slice(0, -1) : places);
      const indexed = /^(?:lda|sta|adc|eor)$/u.test(opcode) && place === "$c001";
      return `${opcode} ${place}${indexed ? pick([",x", ",y"]) : ""}`;
    });
  // Every block has one planned use of the value it stores; all around it is arbitrary.
  const uses = [
    ["index", "ldx [t]; lda $c001,x"],
    ["arithmetic", "lda $c001; clc; adc [t]"],
    ["store", "lda [t]; sta $c000"],
    ["comparison", "lda [t]; cmp $c001"],
    ["X taken", "ldx $c001; sta $c000,x; lda [t]; sta $c001"],
  ] as const;
  const seen = new Map<string, number>(uses.map(([kind]) => [kind, 0]));
  for (let round = 0; round < 400; round += 1) {
    const use = uses[round % uses.length]![1];
    const code = [...some(4), "sta [t]", ...some(3), use, ...some(4)].join("; ");
    // Behind every other block a branch looks at the flags.
    const input = program(`${code}; sta $c002; stx $c003; sty $c004`, round % 2 ? BRANCH : "rts");
    const blocks = chooseBlockRegisters(input, NONE, round % 4 > 1, cpu);
    if (blocks.size === 0) continue;
    const after = { ...input, functions: withBlocks(input, blocks).functions };
    expect(refusedRegisterBlocks(input, after, NONE), code).toEqual(new Set());
    for (const seed of [1, 90, 200]) {
      const [now, was] = [run(after, seed), run(input, seed)];
      expect(now.log, code).toEqual(was.log);
      if (round % 2 === 1) expect(now.zero, code).toBe(was.zero);
    }
    for (const kind of usesOf(input, show(after))) seen.set(kind, seen.get(kind)! + 1);
  }
  // Ten different blocks of a kind meet the neighbours that matter: other uses, writes and flags.
  for (const [kind, blocks] of seen) expect(blocks, kind).toBeGreaterThanOrEqual(10);
});

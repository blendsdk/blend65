import { afterEach, describe, expect, it, vi } from "vitest";
import { comparedCost, publicBuild, visibleTrace } from "../../test-support/model-comparison.js";
import { runPrg } from "../../test-support/mos6502-model.js";
import { body, placedProgram } from "../../test-support/placed-program.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { decision as isValidDecision } from "../artifacts/costs-decision-validator.js";
import * as layouts from "../layout/c64-layout.js";
import * as check from "../machine/block-registers-check.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";
import * as costs from "../machine/optimization-cost.js";
import * as formations from "../machine/store-formation-cleanup.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import * as finalProof from "./final-representation-proof.js";
import { knownValuesEntrant } from "./known-values-candidate.js";
import { provedFasterPlace } from "./known-values-gain.js";
import * as timing from "./known-values-timing.js";
import { differences, registerValuesBuild, replacements } from "./register-values-candidate.js";

afterEach(() => vi.restoreAllMocks());

/** One placed function whose homes lie at $10 and at $0850 to $0851, as the certificate says. */
function placed(text: string): MachineProgram {
  const program = placedProgram([body("main", text)]);
  const homes = [
    { requestId: "t", address: 0x10, bytes: 1, region: "zero-page" as const },
    { requestId: "u", address: 0x850, bytes: 2, region: "ram" as const },
  ];
  return { ...program, cycleStorage: { homes } as unknown as MachineProgram["cycleStorage"] & {} };
}
const compare = (before: string, after: string) => {
  const [old, now] = [placed(before), placed(after)];
  return { old, now, edits: replacements(old, now) };
};
const sizes = (edits: ReturnType<typeof replacements>) =>
  edits?.map(({ index, before, after }) => [index, before.length, after.length]);
const END = "sta $0450; jmp main";

describe("the time between two visible accesses", () => {
  it("should count what differs between them as one replacement, homes included", () => {
    // The load behind the first read of the clock is later, but all that shows is earlier.
    const { old, now, edits } = compare(
      `main: lda $0400; sta $0850; lda $0401; sta $0851; and #7; clc; adc $0850; ${END}`,
      `main: lda $0400; tax; lda $0401; and #7; sta $10; txa; clc; adc $10; ${END}`,
    );
    expect(sizes(edits)).toEqual([[1, 6, 7]]);
    expect(provedFasterPlace(old, now, edits!)).toBeDefined();
  });

  it("should not let a saving pay for a later access behind a visible one", () => {
    const { old, now, edits } = compare(
      `main: lda $0400; sta $0850; sta $d020; ldy #1; ${END}`,
      `main: lda $0400; sta $d020; ldy #1; nop; ${END}`,
    );
    expect(sizes(edits)).toEqual([
      [1, 1, 0],
      [3, 1, 2],
    ]);
    expect(provedFasterPlace(old, now, edits!)).toBeUndefined();
  });

  it("should not let a saving pay for a later branch in the middle of a block", () => {
    const skip = machineInstruction(NMOS_6510, "bne", "relative", { kind: "label", label: "main" });
    /** The same code with that branch in the place of each `clv`. */
    const skipping = (text: string): MachineProgram => {
      const program = placed(text);
      const functions = program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((one) => (one.opcode === "clv" ? skip : one)),
        })),
      }));
      return { ...program, functions };
    };
    const edits = replacements(
      skipping(`main: lda $0400; sta $0850; clv; ldy #1; ${END}`),
      skipping(`main: lda $0400; clv; ldy #1; nop; ${END}`),
    );
    expect(sizes(edits)).toEqual([
      [1, 1, 0],
      [3, 1, 2],
    ]);
  });

  it("should not compare builds with another number of visible accesses or other blocks", () => {
    const { edits } = compare(
      `main: lda $0400; sta $d020; ${END}`,
      `main: lda $0400; sta $d020; sta $d020; ${END}`,
    );
    expect(edits).toBeUndefined();
    const split = compare(`main: lda $0400; ${END}`, `main: lda $0400; -> next\nnext: ${END}`);
    expect(split.edits).toBeUndefined();
  });

  it("should let only start-up save one home less than before", () => {
    // Both read a home that is marked as an access of its own: start-up to save what was in it.
    const marked = (fn: MachineFunction): MachineFunction => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((one) =>
          one.mode === "zero-page"
            ? { ...one, memory: one.memory.map((access) => ({ ...access, volatile: true })) }
            : one,
        ),
      })),
    });
    const [reads, leaves] = [`main: lda $10; ${END}`, `main: ${END}`].map(placed) as [
      MachineProgram,
      MachineProgram,
    ];
    const functions = reads.functions.map(marked);
    expect(replacements({ ...reads, functions }, leaves)).toBeUndefined();
    const starting = (text: string) => ({ ...leaves, startup: marked(body("startup", text)) });
    const edits = replacements(
      starting("startup.entry: lda $10; sta $0450; rts"),
      starting("startup.entry: sta $0450; rts"),
    );
    expect(sizes(edits)).toEqual([[0, 1, 0]]);
  });

  it("should find nothing between a build and itself", () => {
    expect(compare(`main: lda $0400; ${END}`, `main: lda $0400; ${END}`).edits).toEqual([]);
  });
});

/** Values that live within one block, next to one that crosses a call. */
const source = `module Game;
place(at: $C100) let list: byte[32];
function twice(value: byte): byte { return value + value; }
function step(a: byte, b: byte): void {
  let column: byte = a & 31;
  let sum: byte = b + 3;
  poke($D020, b);
  list[column] = sum;
  let kept: byte = b & 7;
  poke($C021, twice(a));
  poke($C022, kept);
}
function main(): void { while (true) { step(peek($C000), peek($C001)); } }`;
const passes = [
  [0, 0],
  [31, 255],
  [32, 1],
  [200, 77],
];
interface Debug {
  readonly symbols: readonly { readonly name: string; readonly kind: string }[];
  readonly locations: readonly { readonly symbolIndex: number; readonly availability: unknown }[];
}

describe("a published program with values in registers", () => {
  it.each(["size", "speed", "balanced"] as const)(
    "does in `%s` what it does without optimization, and is better than the build it replaces",
    async (mode) => {
      const [plain, now] = [await publicBuild(source, "none"), await publicBuild(source, mode)];
      expect(now.selected).toContain(":register-values");
      const trace = visibleTrace(now.prg, passes);
      expect(trace.length).toBeGreaterThan(20);
      expect(trace).toEqual(visibleTrace(plain.prg, passes));
      const replaced = now.selected.slice(0, now.selected.lastIndexOf(":register-values"));
      const before = comparedCost(now.candidates.find(({ id }) => id.endsWith(replaced)));
      expect(now.cost!.programBytes).toBeLessThanOrEqual(before!.programBytes);
    },
    60_000,
  );

  it("releases a home that no value uses, and says so in the debug record", async () => {
    const { debug, cost, candidates, selected } = await publicBuild(source, "size");
    const replaced = selected.slice(0, selected.lastIndexOf(":register-values"));
    const before = comparedCost(candidates.find(({ id }) => id.endsWith(replaced)));
    const zeroPage = (vector?: typeof cost) =>
      vector!.resources.find(({ id }) => id === "zeroPage")!.value;
    expect(zeroPage(cost)).toBeLessThan(zeroPage(before));
    const { symbols, locations } = debug as unknown as Debug;
    // The local still has its name, but no address where a debugger would find something else.
    const at = source.indexOf("let column");
    const column = symbols.findIndex(
      ({ kind, name }) => kind === "local" && name.includes(`:${at}:`),
    );
    expect(column).toBeGreaterThanOrEqual(0);
    const places = locations.filter(({ symbolIndex }) => symbolIndex === column);
    expect(places.map(({ availability }) => availability)).toEqual([
      { kind: "unavailable", reason: "notMaterialized" },
    ]);
  }, 60_000);

  it("also frees a home in a program that ends, and gives back the zero page it found", async () => {
    const ending = source.replace(
      /function main.*/su,
      `function main(): void {
        let i: byte = 0;
        while (i < 9) { step(peek($C000 + word(i)), peek($C001)); i += 1; }
      }`,
    );
    const [plain, now] = [await publicBuild(ending, "none"), await publicBuild(ending, "size")];
    expect(now.selected).toContain(":register-values");
    // Nothing outside the program uses $02, so start-up does not save it.
    const found = Array.from({ length: 253 }, (_, at) => (at * 37 + 11) & 255);
    const preset = Object.fromEntries([
      ...found.map((value, at) => [at + 3, value]),
      ...Array.from({ length: 9 }, (_, at) => [0xc000 + at, (at * 91 + 5) & 255]),
    ]) as Record<number, number>;
    const [before, after] = [plain, now].map(({ prg }) => runPrg(prg, 0x080d, preset).memory);
    expect([...after!.subarray(3, 256)]).toEqual(found);
    expect(after!.subarray(0xc000, 0xd000)).toEqual(before!.subarray(0xc000, 0xd000));
  }, 60_000);

  it("keeps a direct return that was put in after placement, or else the chosen build", async () => {
    const text = `module Game;
let data: byte[8] = [; 0]; let seed: byte = 1; let other: byte = 3; let answer: byte = 0;
function work(): byte {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  if (other == 0 && seed >= 5) { return 0; }
  if (seed == 0) { if (other >= 5) { return 0; } } else if (other != 0) { return 2; }
  if (seed >= 5) { return 0; }
  return 2;
}
function main(): void { answer = work(); }`;
    const returns = ({ prg }: { readonly prg: Uint8Array }) =>
      prg.filter((byte, at) => byte === 0xa9 && prg[at + 1] === 2 && prg[at + 2] === 0x60).length;
    const now = await publicBuild(text, "size");
    expect(now.selected).toMatch(/:predicate-return.*:register-values/u);
    expect(returns(now)).toBe(2);
    // Without it, the changed blocks would be shorter and the untouched one slower.
    const putIn = layouts.tryC64PredicateReturn;
    vi.spyOn(layouts, "tryC64PredicateReturn").mockImplementation((layout, checked) =>
      layout.program.registerHomes === undefined ? putIn(layout, checked) : layout,
    );
    const chosen = await publicBuild(text, "size");
    expect(chosen.selected).toMatch(/:predicate-return$/u);
    expect(returns(chosen)).toBe(2);
  }, 60_000);

  it("writes no byte of zero page that the target keeps for the machine", async () => {
    const { prg, selected } = await publicBuild(source, "size");
    expect(selected).toContain(":register-values");
    const written = new Set<number>();
    const write = (address: number) => void written.add(address);
    runPrg(prg, 0x080d, {}, 2_000_000, { until: 20_000, write });
    const low = [...written].filter((address) => address < 0x100);
    expect(low.length).toBeGreaterThan(0);
    // Start-up sets the memory configuration in $00 and $01.
    expect(low.filter((address) => address > 0x8f)).toEqual([]);
  }, 60_000);

  it("names in its records exactly the homes that the published code uses", async () => {
    const { prg, selected, debug, intervals } = await publicBuild(source, "size");
    expect(selected).toContain(":register-values");
    const homes = intervals.filter(
      ({ kind, addressSpaceId }) =>
        (kind === "sfa" || kind === "zeroPage") && addressSpaceId === "cpu16",
    );
    const written = new Set<number>();
    const write = (address: number) => void written.add(address);
    runPrg(prg, 0x080d, {}, 2_000_000, { until: 20_000, write });
    // The machine's own two bytes, and the array and the outputs of this program.
    const own = [...written].filter((address) => address > 1 && address < 0xc000);
    const named = homes.flatMap(({ start, end }) =>
      Array.from({ length: end - start }, (_, at) => start + at),
    );
    expect(named).toEqual(expect.arrayContaining(own));
    // Lowering reserves two bytes for an argument that it then passes without them.
    const unused = homes.filter(({ start }) => !written.has(start));
    expect(unused.map(({ id }) => /:argument-stage:/u.test(id))).toEqual([true]);
    const { symbols, locations } = debug as unknown as Debug;
    const values = locations.flatMap(({ symbolIndex, availability }) => {
      const { kind, name } = symbols[symbolIndex]!;
      return kind === "local" || kind === "parameter" ? [{ name, availability }] : [];
    });
    expect(values.length).toBeGreaterThan(4);
    for (const { name, availability } of values) {
      const home = homes.find(({ id }) => id.includes(`:${name}`));
      expect(availability, name).toMatchObject(
        home === undefined
          ? { kind: "unavailable", reason: "notMaterialized" }
          : { kind: "available", pieces: [{ machine: { start: home.start, end: home.end } }] },
      );
    }
  }, 60_000);

  it.each([
    // A handler of an NMI gets no storage, so its value is in a register from the start.
    ["setNMIExclusive", "restoreNMI", 0x0318, "poke($C011, peek($C012)); poke($C013, 77);"],
    [
      "setIRQ",
      "restoreIRQ",
      0x0314,
      "let first: byte = peek($C010); poke($C011, peek($C012)); poke($C013, first);",
    ],
  ] as const)(
    "gives A, X, Y and the flags back to what an interrupt by `%s` stopped",
    async (install, restore, vector, handler) => {
      const text = source
        .replace("module Game;", `module Game;\nimport { ${install}, ${restore} } from c64.system;`)
        .replace(
          /function main.*/su,
          `interrupt function handler(): void { ${handler} }
function main(): void { ${install}(&handler); step(peek($C000), peek($C001)); ${restore}(); }`,
        );
      const { prg, selected } = await publicBuild(text, "size");
      expect(selected).toContain(":register-values");
      const preset = { 0xc010: 77, 0xc012: 55, 0x314: 0x31, 0x315: 0xea, 0x318: 0x47, 0x319: 0xfe };
      let installed = Infinity;
      const write = (address: number, _: number, clock: number) => {
        if (address === vector + 1) installed = Math.min(installed, clock);
      };
      runPrg(prg, 0x080d, preset, 2_000_000, { write });
      // Memory as it is while the handler is there, and a program that it stops.
      const { memory: during } = runPrg(prg, 0x080d, preset, 2_000_000, { until: installed + 1 });
      const hex = (code: string) => code.split(" ").map((byte) => parseInt(byte, 16));
      const at = (address: number, code: readonly number[]) =>
        Object.fromEntries(code.map((byte, index) => [address + index, byte]));
      // The hardware puts the way back and the flags on the stack, and for an IRQ the KERNAL adds
      // A, X and Y. Its own end takes them off again.
      const kernal = vector === 0x0314 ? hex("48 8a 48 98 48") : [];
      const stopped = hex("a9 c9 48 a9 20 48 a9 a5 48 a9 11 a2 22 a0 33");
      const { memory } = runPrg(prg, 0xc800, {
        ...at(0, [...during]),
        ...at(0xc800, [...stopped, ...kernal, 0x4c, during[vector]!, during[vector + 1]!]),
        ...at(0xc920, hex("8d f0 c0 8e f1 c0 8c f2 c0 08 68 8d f3 c0 60")),
        ...at(0xea31, hex("4c 81 ea")),
        ...at(0xea81, hex("68 a8 68 aa 68 40")),
      });
      expect([memory[0xc011], memory[0xc013]]).toEqual([55, 77]);
      expect([...memory.subarray(0xc0f0, 0xc0f3)]).toEqual([0x11, 0x22, 0x33]);
      expect(memory[0xc0f3]! & 0xcf).toBe(0xa5 & 0xcf);
    },
    60_000,
  );

  it("records the proof about the published build when only that proof chose it", async () => {
    const text = `module Game;
const TEXT: byte[9] = [7, 1, 13, 5, 32, 15, 22, 5, 18];
place(at: $8800) let screen: byte[1000];
function write(at: word): void {
  let i: byte = 0;
  while (i < 9) { screen[at + i] = TEXT[i]; i += 1; }
}
function main(): void { while (true) { write(word(peek($C000)) * 3); } }`;
    const { decision, selected } = await publicBuild(text, "speed");
    const image = decision.selectedCandidateId;
    const original = image.slice(0, image.lastIndexOf(":register-values"));
    expect(selected).toContain(":register-values");
    const gain = decision.provedGain!;
    expect(gain).toMatchObject({ originalCandidateId: original, imageCandidateId: image });
    expect(gain.faster.afterCycles).toBeLessThan(gain.faster.beforeCycles);
    expect(isValidDecision(decision)).toBe(true);
    // Without a proof, or with the one that chose the build it was made from.
    const { provedGain: _, ...unproved } = decision;
    expect(isValidDecision(unproved)).toBe(false);
    const older = original.slice(0, original.lastIndexOf(":"));
    for (const other of [
      { originalCandidateId: older, imageCandidateId: original },
      { originalCandidateId: older },
      { imageCandidateId: original },
      { faster: { ...gain.faster, afterCycles: gain.faster.beforeCycles } },
    ])
      expect(isValidDecision({ ...decision, provedGain: { ...gain, ...other } })).toBe(false);
    // Where the rule of the mode decides, there is no such proof.
    const ruled = await publicBuild(source, "speed");
    expect(ruled.selected).toContain(":register-values");
    expect(ruled.decision.provedGain).toBeUndefined();
    const superfluous = {
      ...gain,
      originalCandidateId: ruled.decision.selectedCandidateId.replace(/:register-values.*/u, ""),
      imageCandidateId: ruled.decision.selectedCandidateId,
    };
    expect(isValidDecision({ ...ruled.decision, provedGain: superfluous })).toBe(false);
  }, 120_000);

  it("records the order that it gave the functions, and not the one from before", async () => {
    const text = `module Game;
let data: byte[8] = [;0];
let tri: byte[8] = [;0];
let total: word = 0;
let counted: word = 0;
function scan(seed: word): void {
  for (let i: word = seed; i < 8; i += 1) { data[i] = byte(i); }
}
function nested(): void {
  for (let i: word = 0; i < 8; i += 1) {
    for (let j: word = i + 1; j < 8; j += 1) { tri[j] = byte(i); }
  }
}
function touch(): void { total += 1; }
function span(seed: word): word {
  let n: word = 0;
  for (let i: word = seed; i < 300; i += 1) { n += 1; }
  return n;
}
function main(): void {
  scan(256);
  scan(65535);
  scan(8);
  scan(5);
  nested();
  for (let k: word = 0; k < 300; k += 1) { touch(); }
  counted = span(250);
}`;
    const { decision, candidates, selected, prg } = await publicBuild(text, "size", true);
    expect(selected).toMatch(
      /:known-values:function-order:register-values:known-values:function-order$/u,
    );
    const unordered = decision.selectedCandidateId.replace(/:function-order$/u, "");
    expect(candidates.map(({ id }) => id)).toContain(unordered);
    expect(isValidDecision(decision)).toBe(true);
    const { functionOrder, ...lost } = decision;
    expect(isValidDecision(lost)).toBe(false);
    // Each faster branch lies where the published file has it.
    const load = prg[0]! | (prg[1]! << 8);
    for (const { afterAddress, afterTarget } of functionOrder!.fasterBranches) {
      const [opcode, distance] = prg.subarray(2 + afterAddress - load, 4 + afterAddress - load);
      expect(opcode! & 0x1f).toBe(0x10);
      expect(afterAddress + 2 + ((distance! << 24) >> 24)).toBe(afterTarget);
    }
  }, 120_000);

  it("does not keep the order of the replaced build as its own proof", async () => {
    const text = `module Game;
import { InputSnapshot, Key, readInputSnapshot, keyState } from c64.input;
import { JoystickPort, JoystickControl, joystickState } from c64.input;
import { setNMI, restoreNMI } from c64.system;
place(at: $3200) let saved: InputSnapshot;
place(at: $3400) let answers: byte[3] = [; 0];
interrupt function prior(): void { poke($C102, 1); }
function beforeScan(): void { asm_nop(); }
function afterScan(): void { asm_nop(); }
function main(): void {
  setNMI(&prior);
  asm_cli();
  answers[0] = peek($DD0D);
  beforeScan();
  saved = readInputSnapshot();
  afterScan();
  answers[0] = keyState(saved, Key.SPACE);
  answers[1] = joystickState(saved, JoystickPort.PORT_1, JoystickControl.UP);
  answers[2] = joystickState(saved, JoystickPort.PORT_2, JoystickControl.DOWN);
  restoreNMI();
}`;
    const { decision, selected } = await publicBuild(text, "size", true);
    expect(selected).toMatch(/:function-order:register-values$/u);
    expect(decision.functionOrder).toBeUndefined();
    expect(isValidDecision(decision)).toBe(true);
  }, 120_000);

  it("leaves `none` as it was", async () => {
    const { selected } = await publicBuild(source, "none");
    expect(selected).toBe("none");
  }, 60_000);
});

describe("leaving out what comes too late", () => {
  /** Two functions that each keep a value for a few instructions, and one that repeats constants. */
  const three = `module Game;
place(at: $C100) let left: byte[32];
place(at: $C120) let right: byte[32];
function first(a: byte, b: byte): void {
  let column: byte = a & 31; let sum: byte = b + 3;
  poke($D020, b); left[column] = sum;
}
function second(a: byte, b: byte): void {
  let column: byte = a & 31; let sum: byte = b + 5;
  poke($D021, b); right[column] = sum;
}
function third(at: byte): void { poke($C200, at); poke($C201, 7); poke($C202, 7); }
function main(): void {
  while (true) {
    first(peek($C000), peek($C001)); second(peek($C002), peek($C003)); third(peek($C004));
  }
}`;
  const build = (text = three) => {
    const { checked: pipeline, shared } = effectFixture(text, "size", false).reference;
    const original = { shared, withheld: new Set<string>() };
    const old = shared.layout.program.functions;
    const make = () =>
      registerValuesBuild({ pipeline, original, shared, mode: "size" })?.shared.layout.program;
    return { pipeline, shared, old, make };
  };
  const named = (functions: readonly MachineFunction[], name: string) =>
    functions.find(({ blocks }) =>
      blocks.some((b) =>
        b.instructions.some(
          ({ operand }) => operand?.kind === "absolute" && operand.value === AT[name],
        ),
      ),
    )!;
  const AT: Readonly<Record<string, number>> = { first: 0xd020, second: 0xd021, third: 0xc200 };
  const code = (fn: MachineFunction) =>
    fn.blocks.map(({ instructions }) =>
      instructions.map(({ opcode, mode }) => `${opcode} ${mode}`),
    );

  it("should shorten both functions when nothing is late", () => {
    const { old, make } = build();
    const now = make()!.functions;
    for (const name of ["first", "second"])
      expect(code(named(now, name)).flat().length).toBeLessThan(
        code(named(old, name)).flat().length,
      );
  });

  it("should keep the chosen build when a later change of one operand would be lost", () => {
    const { pipeline, shared, make } = build();
    expect(make()).toBeDefined();
    const { layout } = shared;
    const third = named(layout.program.functions, "third");
    // The search stored 8 instead of 7 there. The lowered program still has 7.
    const eight = { kind: "immediate", value: 8 } as const;
    const blocks = third.blocks.map((block) => ({
      ...block,
      instructions: block.instructions.map((one) =>
        one.operand?.kind === "immediate" && one.operand.value === 7
          ? { ...one, operand: eight }
          : one,
      ),
    }));
    const functions = layout.program.functions.map((fn) => (fn === third ? { ...fn, blocks } : fn));
    const program = { ...layout.program, functions };
    expect([...differences(layout.program, program).keys()]).toEqual([third.blocks[0]!.label]);
    const edited = { ...shared, layout: { ...layout, program } };
    const original = { shared: edited, withheld: new Set<string>() };
    expect(
      registerValuesBuild({ pipeline, original, shared: edited, mode: "size" }),
    ).toBeUndefined();
  });

  it("should renew only the proof of a store after the check, and no instruction", () => {
    // These come from the lowered program, before the step.
    const programs = [build(), build(source)];
    const renew = formations.refreshStoreFormations;
    const parts = (functions: readonly MachineFunction[]) => {
      const code = functions.flatMap(({ blocks }) => blocks.flatMap((b) => b.instructions));
      return {
        // How much code in front of a store its proof names.
        proofs: code.map(({ storeLabel }) => storeLabel?.formation?.length),
        rest: functions.map((fn) => ({
          ...fn,
          blocks: fn.blocks.map((block) => ({
            ...block,
            instructions: block.instructions.map(({ storeLabel: _, ...one }) => one),
          })),
        })),
      };
    };
    let renewed = 0;
    vi.spyOn(formations, "refreshStoreFormations").mockImplementation((before, after) => {
      const result = renew(before, after);
      const [old, now] = [parts(after), parts(result)];
      expect(now.rest).toEqual(old.rest);
      renewed += Number(now.proofs.join() !== old.proofs.join());
      return result;
    });
    for (const { make } of programs) expect(make()).toBeDefined();
    expect(renewed).toBeGreaterThan(0);
  });

  it("should first hold a function that is late through its jumps at its address", () => {
    const { old, make } = build();
    const free = make()!.functions;
    const { id, origin } = named(old, "second");
    expect(named(free, "second").origin).not.toBe(origin);
    const late = vi.spyOn(timing, "slowerFunctions").mockReturnValueOnce([id]);
    const now = make()!.functions;
    expect(late.mock.calls.length).toBeGreaterThan(1);
    expect(named(now, "second").origin).toBe(origin);
    for (const name of ["first", "second"])
      expect(code(named(now, name))).toEqual(code(named(free, name)));
  });

  it("should give up only the values of a function that stays late", () => {
    const { old, make } = build();
    const free = make()!.functions;
    const { id } = named(old, "second");
    const real = timing.slowerFunctions;
    vi.spyOn(timing, "slowerFunctions").mockImplementation((before, after, edits, ...rest) =>
      edits.some(({ functionId }) => functionId === id)
        ? [id]
        : real(before, after, edits, ...rest),
    );
    const now = make()!.functions;
    expect(code(named(now, "second"))).toEqual(code(named(old, "second")));
    expect(code(named(now, "first"))).toEqual(code(named(free, "first")));
  });

  it("should give up only the block that the check refuses", () => {
    const { pipeline, shared, old, make } = build();
    const free = make()!.functions;
    const homes = knownValuesEntrant({ pipeline, shared })!.shared.layout.program.functions;
    const { blocks } = named(old, "second");
    vi.spyOn(check, "refusedRegisterBlocks").mockReturnValueOnce(new Set([blocks[0]!.label]));
    const now = make()!.functions;
    expect(code(named(now, "second"))).toEqual(code(named(homes, "second")));
    expect(code(named(now, "first"))).toEqual(code(named(free, "first")));
  });

  it("should keep the chosen build when leaving out more cannot help", () => {
    const { shared, make } = build();
    vi.spyOn(timing, "slowerFunctions").mockReturnValue([shared.layout.program.startup.id]);
    expect(make()).toBeUndefined();
  });

  it("should keep the chosen build when a raw access would hit a home at its new address", () => {
    const { shared, make } = build();
    const real = finalProof.validateFinalRepresentation;
    const judged = vi.spyOn(finalProof, "validateFinalRepresentation");
    judged.mockImplementation((program, profile, layout, certificate) => {
      const result = real(program, profile, layout, certificate);
      return layout.program.registerHomes === undefined || result.kind !== "valid"
        ? result
        : { kind: "terminal-ram-overlap", objectId: "home", diagnostics: [] };
    });
    expect(make()).toBeUndefined();
    expect(judged.mock.calls.some(([, , layout]) => layout !== shared.layout)).toBe(true);
  });

  it("should keep the chosen build when the mode does not prefer the new one, and for `none`", () => {
    const { pipeline, shared, make } = build();
    const original = { shared, withheld: new Set<string>() };
    expect(registerValuesBuild({ pipeline, original, shared, mode: "none" })).toBeUndefined();
    expect(make()).toBeDefined();
    vi.spyOn(costs, "compareOptimizationCosts").mockReturnValue({ kind: "greater" });
    expect(make()).toBeUndefined();
  });

  it("should start the reuse of known values from what was left out before", () => {
    const { pipeline, shared, old } = build();
    const third = named(old, "third");
    const free = knownValuesEntrant({ pipeline, shared })!;
    expect(code(named(free.shared.layout.program.functions, "third"))).not.toEqual(code(third));
    const next = knownValuesEntrant({ pipeline, shared }, [third.id]);
    expect(next?.withheld ?? new Set([third.id])).toContain(third.id);
    const now = next?.shared.layout.program.functions ?? old;
    expect(code(named(now, "third"))).toEqual(code(third));
  });

  it("should let data move up when that makes the file shorter, unless a read could be late", async () => {
    const text = `module Game;
const TEXT: byte[9] = [7, 1, 13, 5, 32, 15, 22, 5, 18];
place(at: $8800) let screen: byte[1000];
function write(at: word): void {
  let i: byte = 0;
  while (i < 9) { screen[at + i] = TEXT[i]; i += 1; }
}
function main(): void {
  while (true) {
    let a: byte = peek($C000); let b: byte = peek($C001); let c: byte = peek($C002);
    write(word(a) * 3);
  }
}`;
    const [size, speed] = [await publicBuild(text, "size"), await publicBuild(text, "speed")];
    for (const { selected } of [size, speed]) expect(selected).toContain(":register-values");
    expect(size.prg.length).toBeLessThan(speed.prg.length);
  }, 60_000);
});

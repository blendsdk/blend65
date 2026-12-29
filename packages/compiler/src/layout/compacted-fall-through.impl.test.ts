import { afterEach, describe, expect, it, vi } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import { repairMachineBranches } from "../machine/block-layout.js";
import { machineCost, machineInstruction, machineState } from "../machine/lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { buildSource } from "../services/boing-ball-output-test-support.js";
import * as registerValues from "../services/register-values-candidate.js";
import * as shape from "../services/final-shape.js";
import * as knownValues from "../services/known-values-candidate.js";
import type { SourceSpan } from "../project/types.js";
import { selectTargetProfile } from "../target/profile.js";
import { fallIntoNext } from "./c64-layout-continuation.js";
import { compactFoldedFunctions, functionBytes } from "./c64-layout-objects.js";
import { createC64Startup } from "./startup.js";

afterEach(() => vi.restoreAllMocks());

/**
 * A body that falls into the body placed after it, such as `main` falling into
 * the start-up restoration, can still lose the instructions layout folds once
 * addresses are known. It then jumps to that body again, which stays where it
 * is. That only pays when the fold frees at least the jump's three bytes. A
 * body other than the program's entry must also save at least the jump's
 * three cycles on every route to it; otherwise the fall-through, which already
 * saved a whole jump, stays as it is. The entry's exit into the start-up code
 * runs once, while a fold in a loop saves on every turn, so the entry only
 * needs the jump to fit.
 */
function selectedProfile() {
  const result = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (result.kind !== "complete") throw new Error("Expected selected profile");
  return result.profile;
}

const profile = selectedProfile();
const cpu = profile.cpu;
const ORIGIN = 0x0900;

/** `lda #value` holding a VIC field that layout has just resolved. */
const field = (value: number) =>
  Object.freeze({
    ...machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value }),
    foldedVicField: true as const,
  });
const op = (opcode: string, mode = "implied", value?: number) =>
  machineInstruction(
    cpu,
    opcode,
    mode,
    value === undefined
      ? null
      : mode === "immediate"
        ? { kind: "immediate", value }
        : { kind: "absolute", value },
  );
const store = (address: number) => op("sta", "absolute", address);
const fall = (target: string) => Object.freeze({ kind: "fallthrough" as const, target });
const block = (
  label: string,
  instructions: MachineBlock["instructions"],
  terminator: MachineBlock["terminator"],
): MachineBlock => Object.freeze({ label, instructions: Object.freeze(instructions), terminator });

/** A closing jump into another body, which layout may turn into a fall-through. */
const continueTo = (target: string, source?: SourceSpan) =>
  Object.freeze({
    kind: "jump" as const,
    opcode: "jmp" as const,
    target,
    cost: machineCost(cpu, "jmp", "absolute"),
    continuation: true as const,
    ...(source === undefined ? {} : { source }),
  });

/**
 * Place a function at the fixed origin and let it fall into the body its
 * closing continuation names, as layout does before compaction.
 */
function placed(id: string, blocks: readonly MachineBlock[]): MachineFunction {
  const repaired = repairMachineBranches(
    Object.freeze({ id, blocks: Object.freeze(blocks) }),
    ORIGIN,
  );
  if (repaired.kind === "error") throw new Error("Expected a placed function");
  return fallIntoNext(repaired.function);
}

/**
 * Compact a program of the given functions and return the first one. The
 * start-up code enters the function `entry` names.
 */
function compactFirst(functions: readonly MachineFunction[], entry = "main"): MachineFunction {
  const startup = createC64Startup({
    initializerLabels: Object.freeze([]),
    mainLabel: entry,
    profile,
  });
  if (startup.kind !== "complete") throw new Error("Expected startup");
  const program: MachineProgram = Object.freeze({
    functions: Object.freeze(functions),
    data: Object.freeze([]),
    startup: startup.startup,
    requiredStorage: Object.freeze([]),
  });
  return compactFoldedFunctions(program, cpu).functions[0]!;
}

/** Sum of the shortest cycles of a block's instructions. */
const cycles = (instructions: MachineBlock["instructions"]) =>
  instructions.reduce((sum, instruction) => sum + instruction.cost.minCycles, 0);

describe("compaction of a body that falls into the next one", () => {
  it("folds `+ 1` and jumps to the restoration again within the same bytes", () => {
    // lda #$30 / clc / adc #$01 / sta $D018 is 2+1+2+3 = 8 bytes and 2+2+2+4 = 10
    // cycles. lda #$31 / sta $D018 / jmp is 2+3+3 = 8 bytes and 2+4+3 = 9 cycles.
    const main = placed("main", [
      block(
        "main.entry",
        [field(0x30), op("clc"), op("adc", "immediate", 1), store(0xd018)],
        continueTo("startup.restore"),
      ),
    ]);
    const result = compactFirst([main]);
    expect(functionBytes(main)).toBe(8);
    expect(functionBytes(result)).toBe(8);
    expect(result.origin).toBe(ORIGIN);
    const [entry] = result.blocks;
    expect(entry!.instructions.map(({ opcode }) => opcode)).toEqual(["lda", "sta"]);
    expect(entry!.instructions[0]!.operand).toEqual({ kind: "immediate", value: 0x31 });
    expect(entry!.terminator).toEqual({
      kind: "jump",
      opcode: "jmp",
      target: "startup.restore",
      cost: machineCost(cpu, "jmp", "absolute"),
      continuation: true,
    });
    expect(cycles(main.blocks[0]!.instructions)).toBe(10);
    expect(cycles(entry!.instructions) + 3).toBe(9);
  });

  it("keeps the source of the call the fall-through replaced when it falls into a function", () => {
    // Two folds free 6 bytes: 16 before, 10 + 3 for the jump after, so three
    // bytes are left over for fill and `work` stays where it was.
    const source = Object.freeze({ sourceId: "game", start: 40, end: 46 });
    const main = placed("main", [
      block(
        "main.entry",
        [
          field(0x30),
          op("clc"),
          op("adc", "immediate", 1),
          store(0xc013),
          field(0x30),
          op("clc"),
          op("adc", "immediate", 2),
          store(0xc014),
        ],
        continueTo("work", source),
      ),
    ]);
    const work = placed("work", [block("work", [op("nop")], Object.freeze({ kind: "return" }))]);
    const result = compactFirst([main, work]);
    expect(functionBytes(main)).toBe(16);
    expect(functionBytes(result)).toBe(13);
    expect(result.blocks[0]!.instructions.map(({ operand }) => operand)).toEqual([
      { kind: "immediate", value: 0x31 },
      { kind: "absolute", value: 0xc013 },
      { kind: "immediate", value: 0x32 },
      { kind: "absolute", value: 0xc014 },
    ]);
    expect(result.blocks[0]!.terminator).toMatchObject({
      kind: "jump",
      target: "work",
      continuation: true,
      source,
    });
  });

  it("keeps the fall-through when the fold frees fewer than three bytes", () => {
    // Each `lsr A` frees one byte and two cycles: 4 cycles would pay for the
    // jump, but 12 - 2 + 3 = 13 bytes would not fit in the original 12.
    const main = placed("main", [
      block(
        "main.entry",
        [
          field(0x30),
          op("lsr", "accumulator"),
          store(0xc013),
          field(0x30),
          op("lsr", "accumulator"),
          store(0xc014),
        ],
        continueTo("startup.restore"),
      ),
    ]);
    expect(functionBytes(main)).toBe(12);
    expect(compactFirst([main])).toBe(main);
  });

  /** A body whose fold sits on only one of its two routes to `end`. */
  const oneRoute = (id: string, end: MachineBlock["terminator"]) =>
    placed(id, [
      block(
        id,
        [op("lda", "absolute", 0xc000)],
        Object.freeze({
          kind: "branch" as const,
          opcode: "beq",
          target: `${id}.done`,
          fallthrough: `${id}.set`,
          uses: machineState([], ["z"]),
          cost: machineCost(cpu, "beq", "relative"),
        }),
      ),
      block(
        `${id}.set`,
        [field(0x30), op("clc"), op("adc", "immediate", 1), store(0xc013)],
        fall(`${id}.done`),
      ),
      block(`${id}.done`, [store(0xc014)], end),
    ]);
  const rest = placed("rest", [block("rest", [op("nop")], Object.freeze({ kind: "return" }))]);

  it("keeps the fall-through when one route to it would pay for the jump without saving", () => {
    // The fold frees 3 bytes and 4 cycles, but only on the route through
    // `work.set`. The route that skips it would gain the jump's 3 cycles.
    const falling = oneRoute("work", continueTo("rest"));
    expect(compactFirst([falling, rest])).toBe(falling);
    // The same body returning has no jump to pay for, so it still shrinks by 3.
    const returning = oneRoute("work", Object.freeze({ kind: "return" as const }));
    expect(functionBytes(compactFirst([returning, rest]))).toBe(functionBytes(returning)! - 3);
  });

  it("folds the entry falling into the restoration even when one route saves nothing", () => {
    // lda $C000 / beq (3+2), lda #$30 / clc / adc #$01 / sta (2+1+2+3), sta (3)
    // is 16 bytes. Folded with the jump: 5 + 5 + 3 + 3 = 16. The route through
    // the fold saves 4 - 3 = 1 cycle on every pass; the route around it pays
    // 3 cycles, once, on the program's exit.
    const main = oneRoute("main", continueTo("startup.restore"));
    const result = compactFirst([main]);
    expect(functionBytes(main)).toBe(16);
    expect(functionBytes(result)).toBe(16);
    expect(result.blocks[1]!.instructions[0]!.operand).toEqual({ kind: "immediate", value: 0x31 });
    expect(result.blocks.at(-1)!.terminator).toMatchObject({
      kind: "jump",
      target: "startup.restore",
      continuation: true,
    });
  });

  it("finds the entry from what the start-up code enters, not from its name", () => {
    const start = oneRoute("start", continueTo("startup.restore"));
    expect(compactFirst([start], "start").blocks.at(-1)!.terminator.kind).toBe("jump");
    // A body called `main` that the start-up code does not enter keeps the check.
    const main = oneRoute("main", continueTo("startup.restore"));
    expect(compactFirst([main], "start")).toBe(main);
  });

  it("keeps the route check for a callee that has taken over the entry's exit", () => {
    // The entry is only a fall-through into `work`, which falls into the
    // restoration, so it is `work` that leaves the program, and it is not the entry.
    const work = oneRoute("work", continueTo("startup.restore"));
    const main = placed("main", [block("main", [], continueTo("work"))]);
    expect(compactFirst([work, main])).toBe(work);
  });

  // A route that starts at `work.tail` skips nothing the fold removed here,
  // but the cheapest route is only known from the entry, so any other way in
  // keeps the body as it is.
  const tailEntered = () =>
    placed("work", [
      block("work", [op("nop")], fall("work.tail")),
      block(
        "work.tail",
        [field(0x30), op("clc"), op("adc", "immediate", 1), store(0xc013)],
        continueTo("rest"),
      ),
    ]);

  it("keeps the fall-through when an instruction elsewhere names a block it could enter by", () => {
    const work = tailEntered();
    const caller = placed("caller", [
      block(
        "caller",
        [machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: "work.tail" })],
        Object.freeze({ kind: "return" }),
      ),
    ]);
    expect(compactFirst([work, rest, caller])).toBe(work);
  });

  it("keeps the fall-through when another body jumps into one of its blocks", () => {
    const work = tailEntered();
    const other = placed("other", [
      block(
        "other",
        [op("nop")],
        Object.freeze({
          kind: "jump" as const,
          opcode: "jmp" as const,
          target: "work.tail",
          cost: machineCost(cpu, "jmp", "absolute"),
        }),
      ),
    ]);
    expect(compactFirst([work, rest, other])).toBe(work);
    // Entered only at its entry, the same body shrinks.
    expect(compactFirst([tailEntered(), rest]).blocks.at(-1)!.terminator.kind).toBe("jump");
  });
});

/** The start-up code follows the BASIC `SYS 2061` line of every C64 program. */
const ENTRY = 0x080d;

/** Leave out the later steps: they place the code again, which closes the gap a fold leaves behind. */
function withoutPlacingAgain(): void {
  vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
  vi.spyOn(shape, "finalShape").mockReturnValue(undefined);
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
}

/** Address of the first occurrence of `bytes` in a loaded file, or -1. */
function find(prg: Uint8Array, bytes: readonly number[]): number {
  const load = prg[0]! | (prg[1]! << 8);
  for (let at = 2; at + bytes.length <= prg.length; at += 1)
    if (bytes.every((byte, index) => prg[at + index] === byte)) return load + at - 2;
  return -1;
}

/** Absolute `jmp` instructions whose target lies `distance` bytes after their own address. */
function jumpsAhead(prg: Uint8Array, distance: number): number {
  const load = prg[0]! | (prg[1]! << 8);
  let count = 0;
  for (let at = 2; at + 2 < prg.length; at += 1) {
    const address = load + at - 2;
    if (prg[at] === 0x4c && (prg[at + 1]! | (prg[at + 2]! << 8)) === address + distance) count += 1;
  }
  return count;
}

/**
 * A character set at $2800 sits 5 * 2048 bytes into VIC bank 0, so its field
 * is 5 << 1 = $0A.
 */
const charset = (expression: string) => `module Game;
place(at: $2800) let chars: byte[2048];
function main(): void { poke($C013, ${expression}); }
`;

describe("a character-set field combined with a constant in main", () => {
  it.each(["size", "speed", "balanced"] as const)(
    "folds `+ 1` and still reaches the restoration in %s",
    async (mode) => {
      withoutPlacingAgain();
      const { prg } = await buildSource(
        charset("c64.vic.vicCharsetSelect(&chars) + 1"),
        "c64-pal-prg-kernal-6581",
        mode,
      );
      const prgBytes = new Uint8Array(prg);
      expect(runPrg(prgBytes, ENTRY).memory[0xc013]).toBe(0x0b);
      expect(find(prgBytes, [0xa9, 0x0a, 0x18, 0x69, 0x01])).toBe(-1);
      expect(find(prgBytes, [0xa9, 0x0b])).toBeGreaterThan(0);
      // `clc / adc #$01` frees exactly the jump's three bytes, so the
      // restoration stays where it was: right after the jump.
      expect(jumpsAhead(prgBytes, 3)).toBe(1);
    },
  );

  it.each(["size", "speed", "balanced"] as const)(
    "keeps `<< 1`, which frees one byte, and the fall-through in %s",
    async (mode) => {
      const { prg } = await buildSource(
        charset("c64.vic.vicCharsetSelect(&chars) << 1"),
        "c64-pal-prg-kernal-6581",
        mode,
      );
      const prgBytes = new Uint8Array(prg);
      expect(runPrg(prgBytes, ENTRY).memory[0xc013]).toBe(0x14);
      // lda #$0A / asl / sta $C013, followed directly by the restoration.
      const at = find(prgBytes, [0xa9, 0x0a, 0x0a, 0x8d, 0x13, 0xc0]);
      expect(at).toBeGreaterThan(0);
      expect(jumpsAhead(prgBytes, 3)).toBe(0);
    },
  );

  it.each([
    // Optimized builds fell into the restoration: 6 bytes freed, 3 of them
    // taken by the jump, 3 left as fill before the restoration.
    ["size", 6],
    ["speed", 6],
    ["balanced", 6],
    // `none` never fell through: it keeps its jump and leaves all 6 as fill.
    ["none", 9],
  ] as const)("folds two uses and leaves the rest as fill in %s", async (mode, distance) => {
    if (mode !== "none") withoutPlacingAgain();
    const source = `module Game;
place(at: $2800) let chars: byte[2048];
function main(): void {
  poke($C013, c64.vic.vicCharsetSelect(&chars) + 1);
  poke($C014, c64.vic.vicCharsetSelect(&chars) + 2);
}
`;
    const { prg } = await buildSource(source, "c64-pal-prg-kernal-6581", mode);
    const prgBytes = new Uint8Array(prg);
    const memory = runPrg(prgBytes, ENTRY).memory;
    expect([memory[0xc013], memory[0xc014]]).toEqual([0x0b, 0x0c]);
    expect(find(prgBytes, [0x18, 0x69, 0x01])).toBe(-1);
    expect(find(prgBytes, [0x18, 0x69, 0x02])).toBe(-1);
    expect(jumpsAhead(prgBytes, distance)).toBe(1);
  });
});

/**
 * Address where `pattern` occurs in a loaded file, or -1. `null` matches any
 * byte, here a RAM temporary whose address is the allocator's choice.
 */
function findPattern(prg: Uint8Array, pattern: readonly (number | null)[]): number {
  const load = prg[0]! | (prg[1]! << 8);
  for (let at = 2; at + pattern.length <= prg.length; at += 1)
    if (pattern.every((byte, index) => byte === null || prg[at + index] === byte))
      return load + at - 2;
  return -1;
}

/** Bytes of the little-endian address `value`. */
const word = (value: number) => [value & 0xff, value >> 8];

describe("the program's entry with a fold on only some of its routes", () => {
  it.each(["size", "speed"] as const)("folds `+ 1` inside a loop in %s", async (mode) => {
    withoutPlacingAgain();
    const source = `module Game;
place(at: $2800) let chars: byte[2048];
function main(): void {
  let i: byte = 0;
  while (i < peek($C000)) { poke($C013, c64.vic.vicCharsetSelect(&chars) + 1); i = i + 1; }
}
`;
    const { prg } = await buildSource(source, "c64-pal-prg-kernal-6581", mode);
    const prgBytes = new Uint8Array(prg);
    // From `main` at m: the loop test starts at m+4, the long exit branch is
    // `bcc +3 / jmp` at m+15, the body at m+20 loads the folded $0B (2 cycles
    // instead of 6 for lda #$0A / clc / adc #$01), and the back edge at m+38
    // ends at m+41. The 3 freed bytes are fill, and the restoration stays at
    // m+44, where the unfolded body ended.
    const head = (m: number) =>
      [
        [0xa9, 0x00], // lda #0
        [0x85, 0x02], // sta i
        [0xad, 0x00, 0xc0], // lda $C000
        [0x8d, null, null], // sta temporary
        [0xa5, 0x02], // lda i
        [0xcd, null, null], // cmp temporary
        [0x90, 0x03], // bcc body
        [0x4c, ...word(m + 44)], // jmp restoration
        [0xa9, 0x0b], // lda #$0B
        [0x8d, null, null], // sta temporary
        [0xad, null, null], // lda temporary
        [0x8d, 0x13, 0xc0], // sta $C013
        [0xa5, 0x02], // lda i
        [0x18], // clc
        [0x69, 0x01], // adc #1
        [0x85, 0x02], // sta i
        [0x4c, ...word(m + 4)], // jmp loop test
        [0x00, 0x00, 0x00], // fill
      ].flat();
    const m = findPattern(
      prgBytes,
      head(0).map((byte, index) => (index < 17 ? byte : null)),
    );
    expect(m).toBeGreaterThan(0);
    expect(findPattern(prgBytes, head(m))).toBe(m);
    expect(runPrg(prgBytes, ENTRY, { 0xc000: 3 }).memory[0xc013]).toBe(0x0b);
    expect(runPrg(prgBytes, ENTRY, { 0xc000: 0 }).memory[0xc013]).toBe(0);
  });

  it.each(["size", "speed"] as const)("folds `+ 1` under an `if` in %s", async (mode) => {
    withoutPlacingAgain();
    const source = `module Game;
place(at: $2800) let chars: byte[2048];
function main(): void {
  if (peek($C000) == 7) { poke($C013, c64.vic.vicCharsetSelect(&chars) + 1); }
}
`;
    const { prg } = await buildSource(source, "c64-pal-prg-kernal-6581", mode);
    const prgBytes = new Uint8Array(prg);
    // From `main` at m: `bne` skips the 11 bytes of the folded store to the
    // jump at m+18, which reaches the restoration at m+21. On the taken route
    // the fold saves 4 cycles and the jump costs 3; around it the jump costs
    // 3 once, which is the code the entry had before it fell through.
    const body = (m: number) =>
      [
        [0xad, 0x00, 0xc0], // lda $C000
        [0x49, 0x07], // eor #7
        [0xd0, 0x0b], // bne exit
        [0xa9, 0x0b], // lda #$0B
        [0x8d, null, null], // sta temporary
        [0xad, null, null], // lda temporary
        [0x8d, 0x13, 0xc0], // sta $C013
        [0x4c, ...word(m + 21)], // exit: jmp restoration
      ].flat();
    const m = findPattern(prgBytes, body(0).slice(0, 18));
    expect(m).toBeGreaterThan(0);
    expect(findPattern(prgBytes, body(m))).toBe(m);
    expect(runPrg(prgBytes, ENTRY, { 0xc000: 7 }).memory[0xc013]).toBe(0x0b);
    expect(runPrg(prgBytes, ENTRY, { 0xc000: 6 }).memory[0xc013]).toBe(0);
  });
});

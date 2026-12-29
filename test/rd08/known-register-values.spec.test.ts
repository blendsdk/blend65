import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * A compiler should remember what a register holds and which values are
 * known, as an expert does: a value just stored is not loaded again, a
 * value known at compile time gets no memory, and a value that only lives
 * between two uses stays in a register. Built for `size` or `speed`, each
 * program must fit the code bytes of hand-written assembly for the same
 * source, shown next to the program, and must use no more bytes of memory
 * for variables and temporaries than that assembly does.
 *
 * Every code block the build reports counts, including library and helper
 * code the program calls, except platform start-up and the BASIC stub that
 * launches it. Memory counts every writable block the build reserves for the
 * program: its variables, parameters, temporaries and arrays, wherever they
 * are placed, but not the machine state platform start-up saves for the
 * return to BASIC. A raw access still costs its full instruction, so the
 * limits keep every `peek` and `poke` in place and in source order.
 *
 * These limits are the goal, not a description of any current build.
 */

const PROFILE = "c64-pal-prg-kernal-6581";

interface Bounded {
  readonly name: string;
  readonly source: string;
  /** Code bytes of the program, from hand-written assembly. */
  readonly code: { readonly size: number; readonly speed: number };
  /** Bytes of memory the hand-written program needs for variables and temporaries. */
  readonly memory: number;
}

// Hand-written, `size` and `speed` (12 bytes, no memory):
//   lda #90 / sta $D001 / sta $D003 / sta $D005 / rts     2+3+3+3+1
// `y` is a known value; it lives in A for its three uses.
const ONE_VALUE_MANY_REGISTERS: Bounded = {
  name: "one variable written to several hardware registers",
  source: `module Game;
function main(): void {
  let y: byte = 90;
  poke($D001, y);
  poke($D003, y);
  poke($D005, y);
}`,
  code: { size: 12, speed: 12 },
  memory: 0,
};

// Hand-written, `size` and `speed` (21 bytes, no memory):
//   lda $C010 / ldx $C011                  3+3 (both reads come before the first write)
//   clc / adc #24 / sta $D000              1+2+3
//   txa / adc #0 / and #1 / sta $D010      1+2+2+3 (the carry survives the store)
//   rts                                    1
// The sum is computed once; its low byte goes straight from A to $D000 and
// its high byte is finished in A from X.
const WORD_HALVES: Bounded = {
  name: "a word computed once with its halves written to different places",
  source: `module Game;
function main(): void {
  let x: word = peekw($C010) + 24;
  poke($D000, lo(x));
  poke($D010, hi(x) & 1);
}`,
  code: { size: 21, speed: 21 },
  memory: 0,
};

// Hand-written, `size` (14 bytes, no memory):
//   ldx #0 / lda #124                      2+2 (100 + 24 is known before the loop)
//   loop: sta $D000,x / inx / inx / cpx #8 / bne loop   3+1+1+2+2
//   rts                                    1
// Hand-written, `speed` (15 bytes, no memory), the loop unrolled:
//   lda #124 / sta $D000 / sta $D002 / sta $D004 / sta $D006 / rts   2+4*3+1
const KNOWN_SUM_BEFORE_LOOP: Bounded = {
  name: "a known sum computed before a loop",
  source: `module Game;
function main(): void {
  let x: byte = 100;
  let left: byte = x + 24;
  for (let i: byte = 0; i < 8; i += 2) {
    poke($D000 + i, left);
  }
}`,
  code: { size: 14, speed: 15 },
  memory: 0,
};

// Hand-written, `size` and `speed` (18 bytes, no memory):
//   ldx #24                                2
//   frame: lda $D012 / cmp #250 / bne frame             3+2+2
//   inx / stx $D000 / stx $D002 / bcs frame             1+3+3+2
// The position lives in X for the whole loop and is never stored to memory.
// The wait ends only when the compare found equality, which leaves the
// carry set; `inx` and `stx` keep it, so `bcs` always jumps back. It is
// one byte shorter than `jmp` and as fast, three cycles, while the branch
// stays inside its page; a taken branch into another page costs four.
const FRAME_LOOP: Bounded = {
  name: "a frame loop that moves a position and writes it to two registers",
  source: `module Game;
function main(): void {
  let x: byte = 24;
  while (true) {
    while (peek($D012) != 250) {}
    x = x + 1;
    poke($D000, x);
    poke($D002, x);
  }
}`,
  code: { size: 18, speed: 18 },
  memory: 0,
};

// Hand-written, `size` and `speed` (17 bytes; 8 bytes of memory, the array):
//   ldy $C010 / lda $C011 / and #7 / tax   3+3+2+1 (the reads keep their order)
//   tya / sta slots,x / sta $D020 / rts    1+3+3+1
// The value is still in A after the array store and goes straight to $D020.
const STORED_THEN_USED: Bounded = {
  name: "a value stored in an array and used right after",
  source: `module Game;
let slots: byte[8];
function main(): void {
  let value: byte = peek($C010);
  let slot: byte = peek($C011) & 7;
  slots[slot] = value;
  poke($D020, value);
}`,
  code: { size: 17, speed: 17 },
  memory: 8,
};

// Hand-written, `size` and `speed` (17 bytes, no memory):
//   ldx #1 / lda $C010 / beq same / inx    2+3+2+1
//   same: stx $D020                        3 (each path stores to $D020 once)
//   lda #6 / sta $D021 / rts               2+3+1
// Both arms leave `color` at 6, so after the join it is a known value.
const SAME_VALUE_FROM_BOTH_ARMS: Bounded = {
  name: "an if and else that leave the same value",
  source: `module Game;
function main(): void {
  let color: byte = 0;
  if (peek($C010) == 0) {
    color = 6;
    poke($D020, 1);
  } else {
    color = 6;
    poke($D020, 2);
  }
  poke($D021, color);
}`,
  code: { size: 17, speed: 17 },
  memory: 0,
};

// Hand-written, `size` (26 bytes, no memory):
//   main: ldx $C010 / jsr flash / stx $C000              3+3+3
//         jsr flash / stx $C001 / rts                    3+3+1
//   flash: lda #1 / sta $D020 / lsr / sta $D020 / rts    2+3+1+3+1
// Hand-written, `speed` (28 bytes, no memory), both calls inlined:
//   ldx $C010 / lda #1 / sta $D020 / lsr / sta $D020 / stx $C000   3+9+3
//   lda #1 / sta $D020 / lsr / sta $D020 / stx $C001 / rts         9+3+1
// `flash` never touches X, so `lives` survives both calls in X.
const SURVIVES_A_CALL: Bounded = {
  name: "a value that survives a function call",
  source: `module Game;
function flash(): void {
  poke($D020, 1);
  poke($D020, 0);
}
function main(): void {
  let lives: byte = peek($C010);
  flash();
  poke($C000, lives);
  flash();
  poke($C001, lives);
}`,
  code: { size: 26, speed: 28 },
  memory: 0,
};

// Hand-written, `size` and `speed` (7 bytes, no memory):
//   lda $C010 / sta $D020 / rts            3+3+1
// The last assignment is never read, so it costs nothing.
const WRITTEN_NEVER_READ: Bounded = {
  name: "a variable written but never read again",
  source: `module Game;
function main(): void {
  let last: byte = peek($C010);
  poke($D020, last);
  last = last + 1;
}`,
  code: { size: 7, speed: 7 },
  memory: 0,
};

const PROGRAMS = [
  ONE_VALUE_MANY_REGISTERS,
  WORD_HALVES,
  KNOWN_SUM_BEFORE_LOOP,
  FRAME_LOOP,
  STORED_THEN_USED,
  SAME_VALUE_FROM_BOTH_ARMS,
  SURVIVES_A_CALL,
  WRITTEN_NEVER_READ,
] as const;

type Block = Record<string, unknown>;

/** True for the two code blocks that are not the program's: platform start-up and the BASIC stub. */
function launcherCode(owner: Block): boolean {
  return (
    (owner.kind === "platform" && owner.id === "startup") ||
    (owner.kind === "compiler" && owner.id === "basic.stub")
  );
}

/**
 * True only for the machine state start-up saves for the return to BASIC.
 * Any other writable memory, including memory the platform reserves for
 * code the program uses, is the program's cost.
 */
function startUpMemory(block: Block): boolean {
  return block.id === "platform.startup-state";
}

/**
 * Total bytes of the chosen blocks, with a per-block breakdown for messages.
 * Each block must have whole addresses inside the 64 KiB space and a
 * positive whole size equal to its extent; anything else is refused instead
 * of counted.
 */
function total(blocks: readonly Block[]): { bytes: number; owners: string } {
  let bytes = 0;
  for (const block of blocks) {
    const { start, end, size } = block;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      typeof size !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      !Number.isInteger(size) ||
      start < 0 ||
      end > 0x10000 ||
      size <= 0 ||
      size !== end - start
    )
      throw new TypeError(`Block has no valid extent: ${JSON.stringify(block)}`);
    bytes += size;
  }
  return {
    bytes,
    owners: blocks.map((block) => `${String(block.id)}: ${String(block.size)}`).join(", "),
  };
}

/** Code bytes of the program: every CPU code block except start-up and the BASIC stub. */
function programCode(memory: Block): { bytes: number; owners: string } {
  const code = profileRecords(memory.intervals).filter(
    (block) =>
      block.addressSpaceId === "cpu16" &&
      block.kind === "code" &&
      !launcherCode(profileRecord(block.owner)),
  );
  if (code.length === 0) throw new Error("The build reports no code for the program");
  return total(code);
}

/** Bytes of writable CPU memory the build reserves for the program. */
function programMemory(memory: Block): { bytes: number; owners: string } {
  return total(
    profileRecords(memory.intervals).filter(
      (block) =>
        block.addressSpaceId === "cpu16" &&
        block.mutability === "mutable" &&
        block.kind !== "code" &&
        !startUpMemory(block),
    ),
  );
}

/** A made-up block for the counting controls. */
function block(kind: string, owner: Block, extent: Block, id = "block"): Block {
  return {
    addressSpaceId: "cpu16",
    kind,
    mutability: kind === "code" || kind === "reservation" ? "immutable" : "mutable",
    id,
    owner,
    ...extent,
  };
}

const STARTUP = { kind: "platform", id: "startup" };
const STUB = { kind: "compiler", id: "basic.stub" };
const MAIN = { kind: "function", id: "src/game.blend::Game.main" };
const GLOBAL = { kind: "symbol", id: "global::src/game.blend:13:33" };
const HELPER = { kind: "library", id: "c64.system.setIRQ" };
const SCRATCH = { kind: "compiler", id: "helper.scratch" };
const SAVED_STATE = { kind: "compiler", id: "platform.startup-state" };

describe("known register values: counting", () => {
  it("should count the program and any helper code, but not start-up or the BASIC stub", () => {
    expect(
      programCode({
        intervals: [
          block("code", STUB, { start: 0x801, end: 0x80d, size: 12 }),
          block("code", STARTUP, { start: 0x80d, end: 0x900, size: 0xf3 }),
          block("code", MAIN, { start: 0x900, end: 0x920, size: 0x20 }),
          block("code", HELPER, { start: 0x920, end: 0x928, size: 8 }),
          block("bss", MAIN, { start: 0x928, end: 0x930, size: 8 }),
        ],
      }).bytes,
    ).toBe(0x28);
  });

  it("should count every writable block of the program, but not start-up's saved state", () => {
    expect(
      programMemory({
        intervals: [
          block("zeroPage", MAIN, { start: 2, end: 3, size: 1 }),
          block("sfa", MAIN, { start: 0xa00, end: 0xa02, size: 2 }),
          block("bss", GLOBAL, { start: 0xa02, end: 0xa0a, size: 8 }),
          block("sfa", SCRATCH, { start: 4, end: 6, size: 2 }),
          block(
            "bss",
            SAVED_STATE,
            { start: 0xa0a, end: 0xa3c, size: 50 },
            "platform.startup-state",
          ),
          block("code", MAIN, { start: 0x900, end: 0x920, size: 0x20 }),
          block("reservation", SCRATCH, { start: 0x400, end: 0x800, size: 0x400 }),
        ],
      }).bytes,
    ).toBe(13);
  });

  it("should count writable platform memory other than start-up's saved state", () => {
    expect(
      programMemory({
        intervals: [
          block("bss", STARTUP, { start: 0xa3c, end: 0xa40, size: 4 }, "platform.helper-work"),
          block("zeroPage", HELPER, { start: 6, end: 7, size: 1 }),
          block(
            "bss",
            SAVED_STATE,
            { start: 0xa0a, end: 0xa3c, size: 50 },
            "platform.startup-state",
          ),
        ],
      }).bytes,
    ).toBe(5);
  });

  it.each([
    ["a missing size", { start: 0x900, end: 0x920 }],
    ["a null size", { start: 0x900, end: 0x920, size: null }],
    ["a zero size", { start: 0x900, end: 0x900, size: 0 }],
    ["a negative size", { start: 0x920, end: 0x900, size: -32 }],
    ["a fractional size", { start: 0x900, end: 0x920, size: 31.5 }],
    ["a size that differs from the extent", { start: 0x900, end: 0x920, size: 16 }],
    ["a text size", { start: 0x900, end: 0x920, size: "32" }],
    ["an extent beyond 64 KiB", { start: 0xfff0, end: 0x10010, size: 32 }],
  ])("should refuse a block with %s", (_, extent) => {
    expect(() => programCode({ intervals: [block("code", MAIN, extent)] })).toThrow(TypeError);
    expect(() => programMemory({ intervals: [block("sfa", MAIN, extent)] })).toThrow(TypeError);
  });

  it("should refuse a build that reports no program code", () => {
    expect(() =>
      programCode({
        intervals: [block("code", STARTUP, { start: 0x80d, end: 0x900, size: 0xf3 })],
      }),
    ).toThrow("no code");
  });
});

describe("known register values: code and memory", () => {
  for (const program of PROGRAMS)
    for (const mode of ["size", "speed"] as const)
      describe(`${program.name} in ${mode}`, () => {
        let memory: Block | undefined;
        const built = async (): Promise<Block> => {
          if (memory !== undefined) return memory;
          await withProfileProject(program.source, PROFILE, async (project) => {
            const result = await buildProject({ project, optimization: mode });
            if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
            memory = (await readProfileArtifacts(result)).memory;
          });
          if (memory === undefined) throw new Error("The build reported no memory map");
          return memory;
        };

        it(`should fit into ${program.code[mode]} bytes of code`, async () => {
          const { bytes, owners } = programCode(await built());
          expect(bytes, owners).toBeLessThanOrEqual(program.code[mode]);
        }, 120_000);

        it(`should need at most ${program.memory} bytes of memory`, async () => {
          const { bytes, owners } = programMemory(await built());
          expect(bytes, owners).toBeLessThanOrEqual(program.memory);
        }, 120_000);
      });
});

import { describe, expect, it } from "vitest";
import { profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import {
  build,
  expectTraces,
  MODES,
  type Program,
  read,
  records,
  store,
  trace,
} from "./walking-loop-support.js";

/**
 * A loop that walks an array, an array of records or a bitmap with a fixed
 * step should advance its address or index by that step, as an expert
 * does, instead of working the address out again on every trip. The
 * results, the order and number of stores to memory the program can see,
 * and every hardware access stay as the source wrote them.
 *
 * Walks that must merely stay right, such as stores that reach a later
 * trip's element or calls that change the walked array, are checked in a
 * separate file.
 *
 * Each program walks a placed array whose contents the test writes into
 * memory before `main` runs, so no loop can be folded away. Every published
 * program, in every mode, runs from `main` on a plain 6502 model; it has no
 * KERNAL ROM, I/O chips or interrupts, so each program ends in an endless
 * loop and the run stops after a fixed clock budget. The run records the
 * volatile reads, the stores to the program's arrays and outputs, and every
 * store to the I/O area, in order. A read from an I/O register the source
 * does not read is refused.
 * The exact order of stores to the placed arrays is required here; whether ordinary stores may be
 * reordered has not been decided yet, so this order is not a language rule.
 *
 * The walks that should gain also carry limits from hand-written 6502 for
 * the same source. That code is assembled here and run on the same model
 * against the same expected trace, so the limits come from code that
 * works: in `size` the program may not need more bytes, and in `speed` it
 * may not reach its last store later, for each input. Bytes count every
 * code block of the build except platform start-up and the BASIC stub that
 * launches it, every block of helper code and padding, plus any
 * initialized data the build generates, such as a table, so code cannot
 * turn into a table or a helper unnoticed. Data the source
 * declares counts on neither side; the hand-written code generates no
 * tables, so its count is its code bytes.
 */

const HAND_ORIGIN = 0xc800;

interface Limited extends Program {
  /** Hand-written 6502 for the same source, assembled at `HAND_ORIGIN`. */
  readonly hand: readonly string[];
  /** Code bytes of the hand-written code. */
  readonly bytes: number;
  /** Clocks of the hand-written code up to and including its last store, per run. */
  readonly clocks: readonly number[];
}

// ---------------------------------------------------------------------------
// A small assembler for the hand-written code

const OPCODES: Readonly<Record<string, number>> = {
  "adc imm": 0x69,
  "beq rel": 0xf0,
  "bne rel": 0xd0,
  "clc imp": 0x18,
  "cmp absx": 0xdd,
  "cmp imm": 0xc9,
  "cpx imm": 0xe0,
  "cpy imm": 0xc0,
  "inc absx": 0xfe,
  "inc zp": 0xe6,
  "inx imp": 0xe8,
  "iny imp": 0xc8,
  "jmp abs": 0x4c,
  "jsr abs": 0x20,
  "lda abs": 0xad,
  "lda absx": 0xbd,
  "lda imm": 0xa9,
  "lda zp": 0xa5,
  "ldx imm": 0xa2,
  "ldx zp": 0xa6,
  "ldy absx": 0xbc,
  "ldy imm": 0xa0,
  "rts imp": 0x60,
  "sta abs": 0x8d,
  "sta absx": 0x9d,
  "sta izy": 0x91,
  "sta zp": 0x85,
  "sty zp": 0x84,
  "tax imp": 0xaa,
  "txa imp": 0x8a,
};

const SIZES: Readonly<Record<string, number>> = { imp: 1, imm: 2, zp: 2, izy: 2, rel: 2 };

/** The addressing mode and operand text of one instruction. */
function parse(mnemonic: string, operand: string): { mode: string; value: string } {
  if (operand === "") return { mode: "imp", value: "" };
  if (operand.startsWith("#")) return { mode: "imm", value: operand.slice(1) };
  const indirect = /^\((\$[0-9a-f]{2})\),y$/u.exec(operand);
  if (indirect !== null) return { mode: "izy", value: indirect[1] ?? "" };
  const indexed = /^(.+),([xy])$/u.exec(operand);
  if (indexed !== null) return { mode: `abs${indexed[2] ?? ""}`, value: indexed[1] ?? "" };
  if (mnemonic.startsWith("b")) return { mode: "rel", value: operand };
  if (/^\$[0-9a-f]{2}$/u.test(operand)) return { mode: "zp", value: operand };
  return { mode: "abs", value: operand };
}

/**
 * Assemble lines such as `loop:`, `lda $c101,x` or `bne loop` at `origin`
 * into a PRG. Numbers are decimal or `$` hexadecimal; labels may be used
 * wherever an address is expected.
 */
function assemble(lines: readonly string[], origin: number): Uint8Array {
  const labels = new Map<string, number>();
  const instructions: { address: number; opcode: number; mode: string; value: string }[] = [];
  let address = origin;
  for (const line of lines) {
    if (line.endsWith(":")) {
      labels.set(line.slice(0, -1), address);
      continue;
    }
    const [mnemonic = "", operand = ""] = line.split(" ");
    const { mode, value } = parse(mnemonic, operand);
    const opcode = OPCODES[`${mnemonic} ${mode}`];
    if (opcode === undefined) throw new Error(`Unknown instruction: ${line}`);
    instructions.push({ address, opcode, mode, value });
    address += SIZES[mode] ?? 3;
  }
  const number = (text: string): number => {
    const label = labels.get(text);
    if (label !== undefined) return label;
    const value = text.startsWith("$") ? Number.parseInt(text.slice(1), 16) : Number(text);
    if (!Number.isInteger(value)) throw new Error(`Unknown operand: ${text}`);
    return value;
  };
  const bytes = [origin & 0xff, origin >> 8];
  for (const { address: at, opcode, mode, value } of instructions) {
    bytes.push(opcode);
    if (mode === "imp") continue;
    const operand = number(value);
    if (mode === "rel") {
      const offset = operand - (at + 2);
      if (offset < -128 || offset > 127) throw new Error(`Branch out of reach: ${value}`);
      bytes.push(offset & 0xff);
    } else if ((SIZES[mode] ?? 3) === 2) bytes.push(operand & 0xff);
    else bytes.push(operand & 0xff, operand >> 8);
  }
  return Uint8Array.from(bytes);
}

// ---------------------------------------------------------------------------
// Walks that should gain

const ENEMY = `struct Enemy {
  x: byte;
  hp: byte;
  frame: byte;
}
place(at: $C100) let enemies: Enemy[10];`;

const XS = [3, 8, 12, 5, 20, 7, 9, 14, 30, 1];
const MIXED_HP = [5, 0, 3, 0, 0, 7, 1, 0, 2, 9];
const LIVE_HP = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const FRAMES = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];

/** The frame stores of `enemies[i].frame += 1` for every element with hit points left. */
function frameStores(hp: readonly number[]): string[] {
  return hp.flatMap((points, index) =>
    points === 0 ? [] : [store(0xc102 + 3 * index, (FRAMES[index] ?? 0) + 1)],
  );
}

// Three-byte records, so the element address is not a shift of the index.
// The hand-written loop keeps the offset in X and steps it by three:
//   ldx #0 / loop: lda hp,x / beq skip / inc frame,x / skip: inx / inx / inx
//   cpx #30 / bne loop / end: jmp end
// 20 bytes; 207 and 231 clocks to the last store for the two inputs. It
// leaves no room in `size`; `speed` may beat it by unrolling.
const UPDATE_LIVE_ENEMIES: Limited = {
  name: "records updated where another field allows it",
  source: `module Game;
${ENEMY}
function main(): void {
  for (let i: byte = 0; i < 10; i += 1) {
    if (enemies[i].hp > 0) {
      enemies[i].frame += 1;
    }
  }
  while (true) {}
}`,
  watched: [[0xc100, 0xc11d]],
  runs: [
    {
      label: "some enemies alive",
      memory: [[0xc100, records(XS, MIXED_HP, FRAMES)]],
      inputs: {},
      trace: frameStores(MIXED_HP),
    },
    {
      label: "every enemy alive",
      memory: [[0xc100, records(XS, LIVE_HP, FRAMES)]],
      inputs: {},
      trace: frameStores(LIVE_HP),
    },
  ],
  hand: [
    "ldx #0",
    "loop:",
    "lda $c101,x",
    "beq skip",
    "inc $c102,x",
    "skip:",
    "inx",
    "inx",
    "inx",
    "cpx #30",
    "bne loop",
    "end:",
    "jmp end",
  ],
  bytes: 20,
  clocks: [207, 231],
};

// The same walk as a search that returns as soon as it finds a match. The
// hand-written code returns the Boolean in A, as the calling convention
// does, and the caller uses the flags the return value left:
//   main: jsr find / bne put / lda #2 / put: sta $C000 / end: jmp end
//   find: lda $C010 / ldx #0 / loop: ldy hp,x / beq next / cmp x,x / beq yes
//   next: inx / inx / inx / cpx #30 / bne loop / lda #0 / rts / yes: lda #1 / rts
// 41 bytes; 204 and 237 clocks to the last store for the two inputs. It
// keeps the call, so inlining the single call leaves room.
const FIND_LIVE_ENEMY: Limited = {
  name: "a search through records that returns a Boolean early",
  source: `module Game;
${ENEMY}
function anyAtColumn(): boolean {
  let column: byte = peek($C010);
  for (let i: byte = 0; i < 10; i += 1) {
    if (enemies[i].hp > 0 && enemies[i].x == column) {
      return true;
    }
  }
  return false;
}
function main(): void {
  if (anyAtColumn()) {
    poke($C000, 1);
  } else {
    poke($C000, 2);
  }
  while (true) {}
}`,
  watched: [
    [0xc000, 0xc000],
    [0xc100, 0xc11d],
  ],
  runs: [
    {
      label: "a live enemy late in the list",
      memory: [[0xc100, records(XS, MIXED_HP, FRAMES)]],
      inputs: { 0xc010: [30] },
      trace: [read(0xc010), store(0xc000, 1)],
    },
    {
      label: "only a dead enemy in the column",
      memory: [[0xc100, records(XS, MIXED_HP, FRAMES)]],
      inputs: { 0xc010: [8] },
      trace: [read(0xc010), store(0xc000, 2)],
    },
  ],
  hand: [
    "jsr find",
    "bne put",
    "lda #2",
    "put:",
    "sta $c000",
    "end:",
    "jmp end",
    "find:",
    "lda $c010",
    "ldx #0",
    "loop:",
    "ldy $c101,x",
    "beq next",
    "cmp $c100,x",
    "beq yes",
    "next:",
    "inx",
    "inx",
    "inx",
    "cpx #30",
    "bne loop",
    "lda #0",
    "rts",
    "yes:",
    "lda #1",
    "rts",
  ],
  bytes: 41,
  clocks: [204, 237],
};

// Two stores per trip seven bytes apart, stepping by eight from $C0E0 across
// the page boundary at $C100. The index stays in X and in A:
//   ldx #0 / loop: txa / sta cells,x / sta cells+7,x / clc / adc #8 / tax
//   cmp #64 / bne loop / end: jmp end
// 20 bytes; 175 clocks to the last store. It leaves no room in `size`;
// `speed` may beat it by unrolling.
const TWO_STORES_ACROSS_A_PAGE: Limited = {
  name: "two stores per trip at a fixed distance across a page boundary",
  source: `module Game;
place(at: $C0E0) let cells: byte[64];
function main(): void {
  for (let i: byte = 0; i < 64; i += 8) {
    cells[i] = i;
    cells[i + 7] = i;
  }
  while (true) {}
}`,
  watched: [[0xc0e0, 0xc11f]],
  runs: [
    {
      label: "eight trips",
      memory: [],
      inputs: {},
      trace: Array.from({ length: 8 }, (_, trip) => [
        store(0xc0e0 + 8 * trip, 8 * trip),
        store(0xc0e7 + 8 * trip, 8 * trip),
      ]).flat(),
    },
  ],
  hand: [
    "ldx #0",
    "loop:",
    "txa",
    "sta $c0e0,x",
    "sta $c0e7,x",
    "clc",
    "adc #8",
    "tax",
    "cmp #64",
    "bne loop",
    "end:",
    "jmp end",
  ],
  bytes: 20,
  clocks: [175],
};

// Four character rows of a bitmap, 320 bytes apart, eight bytes each. The
// row start lives in a zero-page pointer advanced by 320 per row, the row
// number in zero page, and the value in X:
//   ldy #0 / sty ptr / sty row / lda #$40 / sta ptr+1
//   outer: ldx row / ldy #0 / inner: txa / sta (ptr),y / inx / iny / cpy #8 / bne inner
//   lda ptr / clc / adc #$40 / sta ptr / lda ptr+1 / adc #$01 / sta ptr+1
//   inc row / lda row / cmp #4 / bne outer / end: jmp end
// 47 bytes; 658 clocks to the last store. It leaves a little room: the row
// could be derived from X, and `speed` may unroll the inner loop.
const BITMAP_ROWS: Limited = {
  name: "a bitmap walked by rows of 320 bytes with a short inner loop",
  source: `module Game;
place(at: $4000) let bitmap: byte[1280];
function main(): void {
  for (let r: byte = 0; r < 4; r += 1) {
    for (let k: byte = 0; k < 8; k += 1) {
      bitmap[word(r) * 320 + word(k)] = r + k;
    }
  }
  while (true) {}
}`,
  watched: [[0x4000, 0x44ff]],
  runs: [
    {
      label: "four rows",
      memory: [],
      inputs: {},
      trace: Array.from({ length: 32 }, (_, index) => {
        const [r, k] = [Math.floor(index / 8), index % 8];
        return store(0x4000 + 320 * r + k, r + k);
      }),
    },
  ],
  hand: [
    "ldy #0",
    "sty $fb",
    "sty $fd",
    "lda #$40",
    "sta $fc",
    "outer:",
    "ldx $fd",
    "ldy #0",
    "inner:",
    "txa",
    "sta ($fb),y",
    "inx",
    "iny",
    "cpy #8",
    "bne inner",
    "lda $fb",
    "clc",
    "adc #$40",
    "sta $fb",
    "lda $fc",
    "adc #$01",
    "sta $fc",
    "inc $fd",
    "lda $fd",
    "cmp #4",
    "bne outer",
    "end:",
    "jmp end",
  ],
  bytes: 47,
  clocks: [658],
};

const GAINING = [UPDATE_LIVE_ENEMIES, FIND_LIVE_ENEMY, TWO_STORES_ACROSS_A_PAGE, BITMAP_ROWS];

// ---------------------------------------------------------------------------
// Counting bytes

/** True for the two code blocks that are not the program's: platform start-up and the BASIC stub. */
function launcherCode(owner: Record<string, unknown>): boolean {
  return (
    (owner.kind === "platform" && owner.id === "startup") ||
    (owner.kind === "compiler" && owner.id === "basic.stub")
  );
}

/**
 * Bytes of the program: every CPU block of code, helper code or padding
 * except those of start-up and the BASIC stub, plus every block of
 * initialized data the build generates. A helper shared by several callers
 * is one block and counts once; separately emitted copies are separate
 * blocks and each count; a call counts inside its caller's code block.
 */
function programBytes(memory: Record<string, unknown>): { bytes: number; owners: string } {
  const code = profileRecords(memory.intervals).filter(
    (block) =>
      block.addressSpaceId === "cpu16" &&
      !launcherCode(profileRecord(block.owner)) &&
      (block.kind === "code" ||
        block.kind === "helper" ||
        block.kind === "padding" ||
        (block.kind === "initializedData" && profileRecord(block.origin).kind === "generated")),
  );
  if (code.length === 0) throw new Error("The build reports no code for the program");
  let bytes = 0;
  for (const block of code) {
    const { start, end, size } = block;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      typeof size !== "number" ||
      !Number.isInteger(size) ||
      size <= 0 ||
      size !== end - start
    )
      throw new TypeError(`Block has no valid extent: ${JSON.stringify(block)}`);
    bytes += size;
  }
  return {
    bytes,
    owners: code.map((block) => `${String(block.id)}: ${String(block.size)}`).join(", "),
  };
}

// ---------------------------------------------------------------------------
// Checks

describe("walking loop addresses: the hand-written code", () => {
  it("should assemble branches, indexed and indirect operands", () => {
    expect([...assemble(["loop:", "sta ($fb),y", "lda $c101,x", "bne loop"], 0xc800)]).toEqual([
      0x00, 0xc8, 0x91, 0xfb, 0xbd, 0x01, 0xc1, 0xd0, 0xf9,
    ]);
  });

  for (const program of GAINING)
    it(`should do what the source does for ${program.name}`, () => {
      const prg = assemble(program.hand, HAND_ORIGIN);
      expect(prg.length - 2, "code bytes").toBe(program.bytes);
      const clocks = program.runs.map((run) => {
        const traced = trace(prg, HAND_ORIGIN, program.watched, run);
        expect(traced.events, run.label).toEqual(run.trace);
        return traced.lastStore;
      });
      expect(clocks, "clocks to the last store").toEqual(program.clocks);
    });
});

describe("walking loop addresses: stores and reads keep the source's order", () => {
  for (const program of GAINING)
    describe(program.name, () => {
      it.each(MODES)(
        "should make the source's reads and stores in %s",
        async (mode) => {
          await expectTraces(program, mode);
        },
        180_000,
      );
    });
});

describe("walking loop addresses: code bytes and clocks", () => {
  it("should count code, helpers, padding and generated tables, but not start-up or declared data", () => {
    const block = (kind: string, owner: string, origin: string, start: number, size: number) => ({
      addressSpaceId: "cpu16",
      kind,
      id: `${kind} ${owner} ${origin}`,
      owner: { kind: owner === "startup" ? "platform" : "compiler", id: owner },
      origin: { kind: origin },
      start,
      end: start + size,
      size,
    });
    const memory = {
      intervals: [
        block("code", "startup", "generated", 0x0801, 20),
        block("code", "main", "source", 0x0900, 30),
        block("initializedData", "table", "generated", 0x0a00, 8),
        block("initializedData", "levels", "source", 0x0b00, 50),
        block("helper", "multiply", "generated", 0x0c00, 12),
        block("helper", "multiply.copy", "generated", 0x0c10, 12),
        block("padding", "page", "generated", 0x0c1c, 3),
        block("padding", "startup", "generated", 0x0815, 2),
      ],
    };
    // 30 code + 8 table + 12 + 12 for two emitted helper copies + 3 padding.
    expect(programBytes(memory).bytes).toBe(65);
  });

  for (const program of GAINING)
    describe(program.name, () => {
      it("should need no more bytes than the hand-written code in size", async () => {
        const code = programBytes((await build(program, "size")).memory);
        expect
          .soft(code.bytes, `${program.name} in size: ${code.owners}`)
          .toBeLessThanOrEqual(program.bytes);
      }, 180_000);

      it("should reach every last store no later than the hand-written code in speed", async () => {
        const runs = await expectTraces(program, "speed");
        runs.forEach((run, index) =>
          expect
            .soft(run.lastStore, `${program.name} in speed, ${program.runs[index]?.label ?? ""}`)
            .toBeLessThanOrEqual(program.clocks[index] ?? 0),
        );
      }, 180_000);
    });
});

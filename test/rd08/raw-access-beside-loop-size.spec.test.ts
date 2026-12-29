import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * A function that holds both a raw hardware access and a loop must be
 * optimized like any other function. Built for `size` or `speed`, each
 * program's code must fit the bytes of hand-written assembly for the same
 * source, shown next to the program. Every code block the build reports
 * counts, including library and helper code the program calls, except
 * platform start-up and the BASIC stub that launches it. A raw access still
 * costs its full instruction, so the limits keep every `peek` and `poke` in
 * place and in order; only the code around them is tightened.
 *
 * These limits are the goal, not a description of any current build.
 *
 * The same eight programs run in the emulator in
 * `raw-access-beside-loop-vice.spec.test.ts`, which checks their behaviour;
 * a change to a program here belongs there too.
 */

type Profile = "c64-pal-prg-kernal-6581" | "c64-ntsc-prg-kernal-8580";
const PAL: Profile = "c64-pal-prg-kernal-6581";
const NTSC: Profile = "c64-ntsc-prg-kernal-8580";

interface Bounded {
  readonly name: string;
  readonly source: string;
  readonly profiles: readonly Profile[];
  /** Code bytes of the program, from hand-written assembly. */
  readonly limits: { readonly size: number; readonly speed: number };
}

// Hand-written, `size` (19 bytes):
//   lda #7 / sta $D400 / tax                5+1
//   loop: txa / sta data,x / dex / bpl loop  1+3+1+2
//   lda #7 / sta $C000 / rts                 5+1
// The array is ordinary memory, so filling it from the top is the same program.
// Hand-written, `speed` (42 bytes), the loop unrolled:
//   lda #7 / sta $D400                       5
//   ldx #0 / stx data / inx / stx data+1 ... / stx data+7   2+8*3+7*1 = 33
//   stx $C000 / rts                          3+1 (X is 7, the last element)
const ARRAY_FILL: Bounded = {
  name: "one SID write and a typed loop",
  source: `module Game;
let data: byte[8] = [; $EE];
function main(): void {
  poke($D400, 7);
  for (let i: byte = 0; i < 8; i += 1) {
    data[i] = i;
  }
  poke($C000, data[7]);
}`,
  profiles: [PAL],
  limits: { size: 19, speed: 42 },
};

// Hand-written, `size` (48 bytes), one subroutine (A = trips, Y = marker):
//   main: lda $C010 / ldy #1 / jsr play      3+2+3
//         lda $C011 / ldy #2 / jsr play      8
//         lda $C012 / ldy #3 / jmp play      8
//   play: sta limit / ldx #0                 2+2 (limit in zero page)
//         cpx limit / bcs done               2+2 (zero trips)
//   loop: txa / lsr / ora #$10 / sta $D404 / inx / cpx limit / bcc loop   1+1+2+3+1+2+2
//   done: sty $C030 / rts                    3+1
// Hand-written, `speed` (85 bytes): the three calls inlined, each
//   lda $C01n / sta limit / ldx #0 / cpx limit / bcs done / loop (12) /
//   done: lda #n / sta $C030                 3+2+2+4+12+5 = 28, times 3, plus rts.
// Each trip count is read once and kept, because reading it again would be
// a second raw access.
const RUNTIME_TRIPS: Bounded = {
  name: "a raw loop with a trip count known only at run time",
  source: `module Game;
function play(trips: byte, mark: byte): void {
  for (let i: byte = 0; i < trips; i += 1) {
    poke($D404, (i >> 1) | $10);
  }
  poke($C030, mark);
}
function main(): void {
  play(peek($C010), 1);
  play(peek($C011), 2);
  play(peek($C012), 3);
}`,
  profiles: [PAL],
  limits: { size: 48, speed: 85 },
};

// Hand-written, `size` (61 bytes):
//   ldx $C010 / ldy $C011                     3+3 (the reads come first in the source)
//   lda #$0F / sta $D418 / stx $D400 / sty $D401          5+3+3
//   lda #$00 / sta $D402 / lda #$08 / sta $D403           5+5
//   lda #$09 / sta $D405 / lda #$F0 / sta $D406           5+5
//   lda #$41 / sta $D404                      5
//   ldx #0 / loop: lda $C012,x / sta $D401 / inx / cpx #4 / bne loop   2+11
//   lda #$40 / sta $D404 / rts                5+1
// Hand-written, `speed` (72 bytes): the four sweep writes unrolled,
//   lda $C012 / sta $D401 ... lda $C015 / sta $D401      4*6 = 24 instead of 13.
const VOICE_SETUP: Bounded = {
  name: "a complete voice set-up",
  source: `module Game;
function main(): void {
  let low: byte = peek($C010);
  let high: byte = peek($C011);
  poke($D418, $0F);
  poke($D400, low);
  poke($D401, high);
  poke($D402, $00);
  poke($D403, $08);
  poke($D405, $09);
  poke($D406, $F0);
  poke($D404, $41);
  for (let step: byte = 0; step < 4; step += 1) {
    poke($D401, peek($C012 + step));
  }
  poke($D404, $40);
}`,
  profiles: [PAL],
  limits: { size: 61, speed: 72 },
};

// Hand-written, `size` and `speed` (28 bytes), the routine called once inlined:
//   sei                                       1
//   l1: lda $D012 / cmp #200 / beq l1         3+2+2
//   l2: lda $D012 / cmp #200 / bne l2         7
//   lda #1 / sta $D019 / lda #$A1 / sta $C000 5+5
//   jmp *                                     3
// Kept as a subroutine it would take 32 bytes: jsr 3 in place of the body,
// and rts 1 after it.
const RASTER_WAIT: Bounded = {
  name: "raster polling and VIC acknowledgement",
  source: `module Game;
const RASTER: word = $D012;
const VIC_IRQ: word = $D019;
const RESULT: word = $C000;

function waitLine(): void {
  while (peek(RASTER) == 200) {}
  while (peek(RASTER) != 200) {}
  poke(VIC_IRQ, 1);
  poke(RESULT, $A1);
}

function main(): void {
  asm_sei();
  waitLine();
  while (true) {}
}`,
  profiles: [PAL, NTSC],
  limits: { size: 28, speed: 28 },
};

// Hand-written, `size` and `speed` (53 bytes):
//   sei / lda #0 / sta $DC0E / sta $DC0F      1+2+3+3
//   lda #$7F / sta $DC0D / lda $DC0D          5+3
//   lda #$A0 / sta $DC04 / lda #$0F / sta $DC05 / lda #$19 / sta $DC0E   15
//   poll: lda $DC0D / and #1 / beq poll       7 (one read per source read)
//   sta $C000                                 3 (A is 1)
//   lda $DC0D / and #1 / sta $C001 / jmp *    8+3
// The first read's value is never used, but the read itself must happen.
const TIMER_FLAG: Bounded = {
  name: "a CIA flag that is cleared by reading it",
  source: `module Game;
const TIMER_A: word = $DC04;
const ICR: word = $DC0D;
const CRA: word = $DC0E;
const CRB: word = $DC0F;
const RESULT: word = $C000;

function main(): void {
  asm_sei();
  poke(CRA, 0);
  poke(CRB, 0);
  poke(ICR, $7F);
  let status: byte = peek(ICR);
  pokew(TIMER_A, 4000);
  poke(CRA, $19);

  status = peek(ICR);
  while ((status & 1) == 0) {
    status = peek(ICR);
  }

  poke(RESULT, status & 1);
  poke(RESULT + 1, peek(ICR) & 1);
  while (true) {}
}`,
  profiles: [PAL],
  limits: { size: 53, speed: 53 },
};

// Hand-written, `size` and `speed` (68 bytes), globals in absolute RAM
// initialized by the program image. The handler keeps the chained form the
// platform gives `setIRQ`: `PHP; CLD` before the body, `PLP` after it, then
// a jump through the saved previous vector.
//   handler: php / cld / lda $C002 / asl / sta payload /
//     lda #1 / sta ready / plp / jmp (link)   1+1+3+1+3+2+3+1+3 = 18
//   main: sei / lda $0314 / sta link / lda $0315 / sta link+1          1+12
//     lda #<handler / sta $0314 / lda #>handler / sta $0315 / cli      10+1
//     wait: lda ready / beq wait / lda payload / sta $C000             5+6
//     sei / lda link / sta $0314 / lda link+1 / sta $0315 / cli / rts  1+12+1+1
// Interrupts are already masked around installing and restoring, so both
// are atomic without another mask of their own. The two-byte link is data.
const INTERRUPT_PUBLICATION: Bounded = {
  name: "an interrupt publishes a value and a flag",
  source: `module Game;
import {setIRQ, restoreIRQ} from c64.system;

let ready: byte = 0;
let payload: byte = 0;

interrupt function handler(): void {
  let value: byte = peek($C002);
  payload = value + value;
  ready = 1;
}

function waitReady(): void {
  while (ready == 0) {}
  poke($C000, payload);
}

function main(): void {
  asm_sei();
  setIRQ(&handler);
  asm_cli();
  waitReady();
  asm_sei();
  restoreIRQ();
  asm_cli();
}`,
  profiles: [PAL],
  limits: { size: 68, speed: 68 },
};

// Hand-written, `size` (56 bytes):
//   sei / lda #0 / sta $D015                  1+5
//   sta $D010 / sta $D017 / sta $D01C / sta $D01D            4*3 = 12 (A is 0)
//   lda #$C0 / sta $07F8 / lda #160 / sta $D000              5+5
//   lda #140 / sta $D001 / lda #1 / sta $D027                5+5
//   ldx #62 / lda #$A5                        2+2
//   loop: sta $3000,x / dex / bpl loop        3+1+2
//   lda #1 / sta $D015 / jmp *                5+3
// The sprite is ordinary memory, so filling it from the top is the same program.
// Hand-written, `speed` (237 bytes), the fill unrolled:
//   sei, the nine set-up writes and lda #$A5  1+5+12+20+2 = 40
//   sta $3000 / sta $3001 ... / sta $303E     63*3 = 189
//   lda #1 / sta $D015 / jmp *                5+3
const SPRITE_FILL: Bounded = {
  name: "a sprite is completely filled before it is switched on",
  source: `module Game;
const SPRITE_ENABLE: word = $D015;
const SPRITE_X_HIGH: word = $D010;
const SPRITE_TALL: word = $D017;
const SPRITE_MULTICOLOR: word = $D01C;
const SPRITE_WIDE: word = $D01D;
const SPRITE0_POINTER: word = $07F8;
const SPRITE0_X: word = $D000;
const SPRITE0_Y: word = $D001;
const SPRITE0_COLOR: word = $D027;
place(at: $3000) let sprite: byte[64] = [;0];

function main(): void {
  asm_sei();
  poke(SPRITE_ENABLE, 0);
  poke(SPRITE_X_HIGH, 0);
  poke(SPRITE_TALL, 0);
  poke(SPRITE_MULTICOLOR, 0);
  poke(SPRITE_WIDE, 0);
  poke(SPRITE0_POINTER, $C0);
  poke(SPRITE0_X, 160);
  poke(SPRITE0_Y, 140);
  poke(SPRITE0_COLOR, 1);

  let i: byte = 0;
  while (i < 63) {
    sprite[i] = $A5;
    i = i + 1;
  }

  poke(SPRITE_ENABLE, 1);
  while (true) {}
}`,
  profiles: [PAL],
  limits: { size: 56, speed: 237 },
};

// Hand-written, `size` (25 bytes):
//   ldx #0                                    2
//   l1: txa / eor #$5A / sta $C0F8,x / inx / cpx #16 / bne l1   1+2+3+1+2+2
//   lda #0 / tax                              2+1
//   l2: sta $D400,x / inx / cpx #25 / bne l2  3+1+2+2
//   rts                                       1
// Both loops count up, because raw writes keep their rising source order.
// Hand-written, `speed` (158 bytes), both loops unrolled:
//   lda #$5A / sta $C0F8 ... lda #$55 / sta $C107            16*5 = 80
//   lda #0 / sta $D400 ... sta $D418          2+25*3 = 77
//   rts                                       1
const RAW_RANGES: Bounded = {
  name: "raw writes through counted loops",
  source: `module Game;
function main(): void {
  for (let i: byte = 0; i < 16; i += 1) {
    poke($C0F8 + i, i ^ $5A);
  }
  for (let r: byte = 0; r < 25; r += 1) {
    poke($D400 + r, 0);
  }
}`,
  profiles: [PAL],
  limits: { size: 25, speed: 158 },
};

const PROGRAMS = [
  ARRAY_FILL,
  RUNTIME_TRIPS,
  VOICE_SETUP,
  RASTER_WAIT,
  TIMER_FLAG,
  INTERRUPT_PUBLICATION,
  SPRITE_FILL,
  RAW_RANGES,
] as const;

/** True for the two code blocks that are not the program's: platform start-up and the BASIC stub. */
function launcherCode(owner: Record<string, unknown>): boolean {
  return (
    (owner.kind === "platform" && owner.id === "startup") ||
    (owner.kind === "compiler" && owner.id === "basic.stub")
  );
}

/**
 * Code bytes of the program: every CPU code block except start-up and the
 * BASIC stub, with a per-block breakdown for messages. Each counted block
 * must have whole addresses inside the 64 KiB space and a positive whole
 * size equal to its extent; anything else is refused instead of counted.
 */
function programCode(memory: Record<string, unknown>): { bytes: number; owners: string } {
  const code = profileRecords(memory.intervals).filter(
    (interval) =>
      interval.addressSpaceId === "cpu16" &&
      interval.kind === "code" &&
      !launcherCode(profileRecord(interval.owner)),
  );
  if (code.length === 0) throw new Error("The build reports no code for the program");
  let bytes = 0;
  for (const interval of code) {
    const { start, end, size } = interval;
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
      throw new TypeError(`Code block has no valid extent: ${JSON.stringify(interval)}`);
    bytes += size;
  }
  return {
    bytes,
    owners: code
      .map((interval) => `${String(profileRecord(interval.owner).id)}: ${String(interval.size)}`)
      .join(", "),
  };
}

/** A made-up code block for the counting controls. */
function block(
  owner: Record<string, unknown>,
  extent: Record<string, unknown>,
): Record<string, unknown> {
  return { addressSpaceId: "cpu16", kind: "code", owner, ...extent };
}

const STARTUP = { kind: "platform", id: "startup" };
const STUB = { kind: "compiler", id: "basic.stub" };
const MAIN = { kind: "function", id: "src/game.blend::Game.main" };
const HELPER = { kind: "library", id: "c64.system.setIRQ" };

describe("raw access beside a loop: counting code", () => {
  it("should count the program and any helper code, but not start-up or the BASIC stub", () => {
    expect(
      programCode({
        intervals: [
          block(STUB, { start: 0x801, end: 0x80d, size: 12 }),
          block(STARTUP, { start: 0x80d, end: 0x900, size: 0xf3 }),
          block(MAIN, { start: 0x900, end: 0x920, size: 0x20 }),
          block(HELPER, { start: 0x920, end: 0x928, size: 8 }),
          { addressSpaceId: "cpu16", kind: "data", owner: MAIN, start: 0x928, end: 0x930, size: 8 },
        ],
      }).bytes,
    ).toBe(0x28);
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
  ])("should refuse a code block with %s", (_, extent) => {
    expect(() => programCode({ intervals: [block(MAIN, extent)] })).toThrow(TypeError);
  });

  it("should refuse a build that reports no program code", () => {
    expect(() =>
      programCode({ intervals: [block(STARTUP, { start: 0x80d, end: 0x900, size: 0xf3 })] }),
    ).toThrow("no code");
  });
});

describe("raw access beside a loop: code size", () => {
  for (const program of PROGRAMS)
    for (const profile of program.profiles)
      for (const mode of ["size", "speed"] as const)
        it(`should fit ${program.name} on ${profile} in ${mode} into ${program.limits[mode]} bytes`, async () => {
          await withProfileProject(program.source, profile, async (project) => {
            const built = await buildProject({ project, optimization: mode });
            if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
            const { bytes, owners } = programCode((await readProfileArtifacts(built)).memory);
            expect(bytes, owners).toBeLessThanOrEqual(program.limits[mode]);
          });
        }, 120_000);
});

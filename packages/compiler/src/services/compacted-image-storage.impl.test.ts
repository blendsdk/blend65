import { describe, expect, it } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import { buildSource } from "./boing-ball-output-test-support.js";

/**
 * Layout folds some constant pairs only after code is placed, such as
 * `lda #c / eor #$80` or `lda #$10 / ora #field`, and then shortens the body.
 * When that body is the last piece of code, the bytes it frees sit at the end
 * of the loaded image. They must not go to function storage: the next layout
 * places the same body at its unfolded size again, and storage there would
 * push the body behind it. Each program puts such a body last (`count`, with
 * `idle` placed directly after `main`) and must build and run in every mode.
 */
const MODES = ["none", "size", "speed", "balanced"] as const;
const TARGET = "c64-pal-prg-kernal-6581";
/** The start-up code follows the BASIC `SYS 2061` line of every C64 program. */
const ENTRY = 0x080d;

/** Inputs: a signed word at $C020/$C021 and a byte at $C016. */
interface Input {
  readonly word: number;
  readonly byte: number;
}

const INPUTS: readonly Input[] = [-32768, -1, 0, 1, 2, 3, 4, 300, 32767].map((word, index) => ({
  word,
  byte: (index * 37 + 5) & 0xff,
}));

/** One program and the bytes it must leave at the given addresses. */
interface Program {
  readonly name: string;
  readonly source: string;
  readonly expected: (input: Input) => Readonly<Record<number, number>>;
}

const IDLE = "function idle(): void { poke($C014, peek($C016) + 1); }";

const PROGRAMS: readonly Program[] = [
  {
    name: "a sword loop counter compared with a word input",
    source: `module Game;
let s: sword;
function count(): void {
  let n: byte = 0;
  for (let j: sword = 0; j < 3; j += 1) { if (j < s) { n += 1; } }
  poke($C013, n);
}
${IDLE}
function main(): void { s = sword(peekw($C020)); count(); idle(); }
`,
    expected: ({ word, byte }) => ({
      0xc013: Math.min(Math.max(word, 0), 3),
      0xc014: (byte + 1) & 0xff,
    }),
  },
  {
    name: "an sbyte loop counter followed by a write",
    source: `module Game;
function count(): void {
  let n: byte = 0;
  for (let j: sbyte = -2; j < 3; j += 1) { n += 1; }
  poke($C013, n);
}
function main(): void { count(); poke($C014, peek($C016) + 1); }
`,
    expected: ({ byte }) => ({ 0xc013: 5, 0xc014: (byte + 1) & 0xff }),
  },
  {
    name: "a sword compared with a constant, without a loop",
    source: `module Game;
function count(): void {
  let j: sword = 5;
  if (sword(peekw($C020)) > 3) { j = 2; }
  if (j < 3) { poke($C013, 1); } else { poke($C013, 2); }
}
${IDLE}
function main(): void { count(); idle(); }
`,
    expected: ({ word, byte }) => ({ 0xc013: word > 3 ? 1 : 2, 0xc014: (byte + 1) & 0xff }),
  },
  // The start-up code restores $D018 on return, so only the other bytes are checked here.
  {
    name: "a VIC charset field combined with a constant",
    source: `module Game;
let chars: byte[2048];
function count(): void {
  let w: word = peekw($C020);
  poke($C013, byte(w + 1));
  poke($D018, $10 | c64.vic.vicCharsetSelect(&chars));
}
${IDLE}
function main(): void { count(); idle(); }
`,
    expected: ({ word, byte }) => ({ 0xc013: (word + 1) & 0xff, 0xc014: (byte + 1) & 0xff }),
  },
];

describe("code shortened after placement at the end of the image", () => {
  it.each(
    PROGRAMS.flatMap((program) => MODES.map((mode) => [program.name, mode, program] as const)),
  )("builds and runs %s in %s", async (_name, mode, program) => {
    const { prg } = await buildSource(program.source, TARGET, mode);
    for (const input of INPUTS) {
      const run = runPrg(new Uint8Array(prg), ENTRY, {
        0xc020: input.word & 0xff,
        0xc021: (input.word >> 8) & 0xff,
        0xc016: input.byte,
      });
      for (const [address, want] of Object.entries(program.expected(input)))
        expect(run.memory[Number(address)], `${address} for ${JSON.stringify(input)}`).toBe(want);
    }
  });
});

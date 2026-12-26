import { describe, expect, it } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import { buildSource } from "./boing-ball-output-test-support.js";

/**
 * A word whose high byte is known to be zero, such as `w & 15`, is kept as its low byte alone.
 * That byte may still be in A at the moment the whole word is needed.
 */

const TARGET = "c64-pal-prg-kernal-6581";
const INPUT = 0x9abc;

const SOURCE = `module Game;
let table: word[4] = [$1234, $5678, $9ABC, $DEF1];
let kept: word = 0;
function low(w: word): word { return w & 15; }
function left(w: word): word { return $F0 & w; }
function whole(w: word): word { return w & 255; }
function entry(i: byte): word { return table[i] & $7F; }
function signedLow(w: word): sword { return sword(w & 63); }
function narrow(w: word): byte { return byte(w & 60); }
function either(w: word): word { if (hi(w) > 200) { return w & 3; } return w & 12; }
function show(at: byte, w: word): void {
  poke($C100 + word(at), lo(w));
  poke($C120 + word(at), hi(w));
}
function main(): void {
  let w: word = peekw($C000);
  show(0, low(w));
  show(1, left(w));
  show(2, whole(w));
  show(3, entry(byte(w & 3) + 1));
  show(4, word(signedLow(w)));
  show(5, word(narrow(w)));
  show(6, either(w));
  show(7, w & 31);
  kept = w & 15;
  show(8, kept);
  show(9, low(w) + (w & 7));
  if ((w & 15) == 12) { show(10, 1); } else { show(10, 2); }
  if ((w & 15) < 300) { show(11, 1); } else { show(11, 2); }
  while (true) {}
}`;

/** Every result worked out from the source for the input $9ABC. */
const EXPECTED = [
  INPUT & 15,
  INPUT & 0xf0,
  INPUT & 255,
  0x5678 & 0x7f,
  INPUT & 63,
  INPUT & 60,
  INPUT & 12,
  INPUT & 31,
  INPUT & 15,
  (INPUT & 15) + (INPUT & 7),
  1,
  1,
];

describe("a word with a zero high byte", () => {
  it.each(["none", "size", "speed", "balanced"] as const)(
    "keeps its low byte wherever the whole word is used in %s",
    async (optimization) => {
      const { prg } = await buildSource(SOURCE, TARGET, optimization);
      const { memory } = runPrg(
        prg,
        0x080d,
        { 0xc000: INPUT & 0xff, 0xc001: INPUT >> 8 },
        undefined,
        { until: 20_000 },
      );
      const results = EXPECTED.map((_, at) => memory[0xc100 + at]! | (memory[0xc120 + at]! << 8));
      expect(results).toEqual(EXPECTED);
    },
    400_000,
  );
});

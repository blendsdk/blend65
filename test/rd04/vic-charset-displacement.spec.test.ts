import { describe, expect, test } from "vitest";
import { libraryGlobalAddress, withLibraryBuild } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const CHARSET_DECLARATION = "let charset: byte[2][2048]";
const CHARSET_BYTES = 2048;
const VIC_BANK_END = 0x4000;
const VIC_CHAR_ROM_START = 0x1000;
const VIC_CHAR_ROM_END = 0x2000;

/** In VIC bank 0, the entire aligned glyph run must be visible as RAM, not character ROM. */
function expectVisibleCharset(start: number, slot: number): void {
  const end = start + CHARSET_BYTES;
  const location = `charset[${slot}] at $${start.toString(16)}`;
  expect(start % CHARSET_BYTES, `${location}: 2048-byte alignment`).toBe(0);
  expect(start, `${location}: first byte in bank 0`).toBeGreaterThanOrEqual(0);
  expect(end, `${location}: complete run in bank 0`).toBeLessThanOrEqual(VIC_BANK_END);
  expect(
    start < VIC_CHAR_ROM_END && end > VIC_CHAR_ROM_START,
    `${location}: overlaps VIC character ROM`,
  ).toBe(false);
}

describe("C64 placement of automatically placed character memory", () => {
  // The Blend65 4.0 C64 appendix makes vicCharsetSelect a checked, positioned
  // D018 field. Ordinary byte arithmetic moves that field by one 2 KiB slot
  // per two units. The OR contributes only screen bits, so both the operand
  // of the capability and the run selected by the final write must be visible.
  test.each([
    {
      name: "direct selection of the first slot",
      selector: "c64.vic.vicCharsetSelect(&charset[0])",
      visibleSlots: [0],
    },
    {
      name: "one slot back from the second slot",
      selector: "c64.vic.vicCharsetSelect(&charset[1]) - 2",
      visibleSlots: [0, 1],
    },
    {
      name: "one slot forward from the first slot",
      selector: "c64.vic.vicCharsetSelect(&charset[0]) + 2",
      visibleSlots: [0, 1],
    },
  ])(
    "$name",
    async ({ selector, visibleSlots }) => {
      const source = `module Game;
${CHARSET_DECLARATION};
function main(): void {
  poke($D011, $1B);
  poke($D018, $10 | (${selector}));
}
`;
      await withLibraryBuild(source, "module Library;\n", PROFILE, async (artifacts) => {
        const base = libraryGlobalAddress(
          artifacts,
          source,
          CHARSET_DECLARATION,
          2 * CHARSET_BYTES,
          "src/game.blend",
        );
        for (const slot of visibleSlots) {
          expectVisibleCharset(base + slot * CHARSET_BYTES, slot);
        }
      });
    },
    30_000,
  );
});

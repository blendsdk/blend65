import { describe, expect, test } from "vitest";
import { libraryGlobalAddress, withLibraryBuild } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const CHARSET_DECLARATION = "let charset: byte[2][2048]";
const CHARSET_BYTES = 2048;

describe("C64 charset placement accounts for intervening memory writes", () => {
  test("builds when an unchecked indexed store can change the VIC mode", async () => {
    // The C64 appendix of Blend65 4.0 defines unchecked array addressing:
    // the runtime index can reach $D011, so the earlier text-mode write
    // cannot establish the mode at the later $D018 publication.
    const source = `module Game;
place(at: $2800) let guard: byte[6144];
${CHARSET_DECLARATION};
function main(): void {
  guard[0] = 1;
  poke($D011,$1B);
  guard[peekw($C000)] = $20;
  poke($D018,$10 | (c64.vic.vicCharsetSelect(&charset[1]) - 2));
  poke($D018,$14);
}
`;
    await withLibraryBuild(source, "module Library;\n", PROFILE, async (artifacts) => {
      expect(artifacts.prg.length, "PRG contains payload beyond its load address").toBeGreaterThan(
        2,
      );
    });
  }, 30_000);

  test("places both charset slots when a widened byte address leaves the processor port unchanged", async () => {
    // The inner cast makes $FF unsigned before it widens. The two bytes
    // written by pokew are at $00FF and $0100, not $FFFF and $0000.
    const source = `module Game;
const n: sbyte = sbyte($FF);
${CHARSET_DECLARATION};
function main(): void {
  pokew(word(byte(n)), peekw($00FF));
  poke($D011,$1B);
  poke($D018,$10 | (c64.vic.vicCharsetSelect(&charset[1]) - 2));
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
      for (const slot of [0, 1]) {
        const start = base + slot * CHARSET_BYTES;
        const end = start + CHARSET_BYTES;
        const location = `charset[${slot}] at $${start.toString(16)}`;
        expect(start % CHARSET_BYTES, `${location}: 2048-byte alignment`).toBe(0);
        expect(start, `${location}: starts in VIC bank 0`).toBeGreaterThanOrEqual(0);
        expect(end, `${location}: complete run in VIC bank 0`).toBeLessThanOrEqual(0x4000);
        expect(end <= 0x1000 || start >= 0x2000, `${location}: outside VIC character ROM`).toBe(
          true,
        );
      }
    });
  }, 30_000);
});

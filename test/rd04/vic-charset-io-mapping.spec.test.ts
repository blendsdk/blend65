import { describe, expect, test } from "vitest";
import { withLibraryBuild } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";

describe("C64 charset placement respects CPU I/O mapping and VIC bank selection", () => {
  // The Blend65 4.0 C64 appendix distinguishes CPU I/O mapping from VIC bank
  // selection. Writing the numeric address $D011 does not prove a bank-0
  // text fetch if the write can go to RAM or the VIC bank has changed.
  test.each([
    { name: "I/O registers replaced by RAM", setup: "poke($0001,$34);" },
    {
      name: "I/O mapping depends on a runtime branch",
      setup: "if (peek($C000) == 1) { poke($0001,$34); }",
    },
    { name: "explicit VIC bank selection", setup: "poke($DD00, $02); poke($DD02, $03);" },
    {
      name: "a cast address writes bitmap mode after the text marker",
      setup: "",
      controlDeclaration: "const control: sword = sword($D011);\n",
      afterTextMarker: "  poke(word(control), $20);\n",
    },
  ])(
    "$name",
    async ({ setup, controlDeclaration = "", afterTextMarker = "" }) => {
      // The fixed guard leaves room to validate slot 1, but not to place both
      // slots in VIC-visible bank-0 RAM. Only slot 1 is passed to the capability.
      const source = `module Game;
place(at: $2800) let guard: byte[6144];
let charset: byte[2][2048];
${controlDeclaration}function main(): void {
  guard[0] = 1;
  ${setup}
  poke($D011,$1B);
${afterTextMarker}  poke($D018,$10 | (c64.vic.vicCharsetSelect(&charset[1]) - 2));
  poke($D018,$14);
}
`;
      await withLibraryBuild(source, "module Library;\n", PROFILE, async (artifacts) => {
        expect(
          artifacts.prg.length,
          "PRG contains payload beyond its load address",
        ).toBeGreaterThan(2);
      });
    },
    30_000,
  );
});

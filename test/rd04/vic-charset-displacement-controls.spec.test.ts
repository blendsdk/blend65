import { describe, expect, test } from "vitest";
import { withLibraryBuild } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";

describe("C64 placement preserves legal uses of charset fields", () => {
  // The Blend65 4.0 C64 appendix checks the address passed to vicCharsetSelect.
  // The resulting byte still follows ordinary arithmetic, and a D018 write in
  // bitmap mode does not select a charset for the VIC-II to fetch.
  test.each([
    {
      name: "byte addition that reaches beyond the charset field",
      declarations: "let charset: byte[9][2048];",
      body: "poke($D018, $10 | (c64.vic.vicCharsetSelect(&charset[1]) + 14));",
    },
    {
      name: "byte addition without a separate screen field",
      declarations: "let charset: byte[7][2048];",
      body: "poke($D018, c64.vic.vicCharsetSelect(&charset[5]) + 2);",
    },
    {
      name: "bitmap mode with a derived field followed by a raw write",
      declarations: "let charset: byte[5][2048];",
      body: "poke($D011, $20); poke($D018, $10 | (c64.vic.vicCharsetSelect(&charset[4]) - 8)); poke($D018, $14);",
    },
    {
      name: "forward step alongside a large ordinary array",
      declarations: "let pad: byte[10000]; let charset: byte[2][2048];",
      body: "pad[0] = 1; poke($D018, $10 | (c64.vic.vicCharsetSelect(&charset[0]) + 2));",
    },
    {
      // The fixed guard leaves room to validate slot 1, but not to place both
      // slots in VIC-visible RAM. In bitmap mode slot 0 need not be visible.
      name: "bitmap mode with room for only the originally addressed slot",
      declarations: "place(at: $2800) let guard: byte[6144]; let charset: byte[2][2048];",
      body: "guard[0] = 1; poke($D011, $20); poke($D018, $10 | (c64.vic.vicCharsetSelect(&charset[1]) - 2)); poke($D018, $14);",
    },
  ])(
    "$name",
    async ({ declarations, body }) => {
      const source = `module Game;
${declarations}
function main(): void {
  ${body}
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

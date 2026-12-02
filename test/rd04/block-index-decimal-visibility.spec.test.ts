import { expect, test } from "vitest";
import { libraryGlobalAddress, withLibraryBuild } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const LIBRARY = "module Library;";
const BUFFER_DECLARATION = "let buffer: byte[64];";
const SPRITE_BLOCK_BYTES = 64;

/** Match instructions in the main routine only, regardless of operands or intervening loads. */
function expectOwnedDecimalSubtraction(assembly: string): void {
  const header = /^[ \t]*;[ \t]*routine "Game\.main"[ \t]*$/mu.exec(assembly);
  if (header === null) throw new Error("Missing emitted assembly for Game.main");
  const afterHeader = assembly.slice(header.index + header[0].length);
  const nextSection = afterHeader.search(/^[ \t]*\*[ \t]*=/mu);
  const routine = nextSection === -1 ? afterHeader : afterHeader.slice(0, nextSection);
  const mnemonics = [...routine.matchAll(/^[ \t]*(sed|sec|sbc|cld)(?=[ \t;]|$)/gimu)].map((match) =>
    match[1]!.toLowerCase(),
  );
  const sed = mnemonics.indexOf("sed");
  expect(sed, "SED starts the decimal region").toBeGreaterThanOrEqual(0);
  const cld = mnemonics.indexOf("cld", sed + 1);
  expect(cld, "CLD ends the decimal region").toBeGreaterThan(sed);
  const decimalRegion = mnemonics.slice(sed + 1, cld);
  const sec = decimalRegion.indexOf("sec");
  expect(sec, "SEC owns the no-borrow input").toBeGreaterThanOrEqual(0);
  expect(decimalRegion.indexOf("sbc"), "SBC follows SEC with decimal mode active").toBeGreaterThan(
    sec,
  );
}

// A bank-0 sprite pointer must identify the entire block in VIC-visible RAM.
// On this CPU, decimal subtraction by zero with no incoming borrow preserves even
// invalid packed digits; the typed consumer needs the same placement in both forms.
test.each([
  { form: "plain block selector", selector: "lo(&buffer / 64)", decimal: false },
  {
    form: "block selector through decimal subtraction",
    selector: "bcd_sub(lo(&buffer / 64), byte(0))",
    decimal: true,
  },
])(
  "$form places the complete sprite block in VIC-visible bank-0 RAM",
  async ({ selector, decimal }) => {
    const source = `module Game;
let pad: byte[2400];
${BUFFER_DECLARATION}
function main(): void {
  pad[0] = 1;
  c64.vic.setSpritePointer(0, ${selector});
}
`;
    await withLibraryBuild(source, LIBRARY, PROFILE, async (artifacts) => {
      if (decimal) expectOwnedDecimalSubtraction(artifacts.assembly);

      const start = libraryGlobalAddress(
        artifacts,
        source,
        BUFFER_DECLARATION,
        SPRITE_BLOCK_BYTES,
        "src/game.blend",
      );
      const end = start + SPRITE_BLOCK_BYTES;
      expect(start % SPRITE_BLOCK_BYTES, "sprite block alignment").toBe(0);
      expect(start, "start of VIC bank 0").toBeGreaterThanOrEqual(0);
      expect(end, "exclusive end in VIC bank 0").toBeLessThanOrEqual(0x4000);
      expect(
        end <= 0x1000 || start >= 0x2000,
        "no part of the block may be hidden by VIC character ROM",
      ).toBe(true);
    });
  },
  60_000,
);

test("a decimal block index used as ordinary RAM data still publishes a program", async () => {
  const source = `module Game;
let sheet: byte[9000];
function main(): void {
  sheet[0] = 1;
  poke($C000, bcd_sub(lo(&sheet / 64), byte(0)) + peek($DC00));
}
`;
  await withLibraryBuild(source, LIBRARY, PROFILE, async (artifacts) => {
    // This ordinary RAM write does not make the sheet a VIC object.
    expect(artifacts.prg.length, "published PRG has a payload").toBeGreaterThan(2);
  });
}, 60_000);

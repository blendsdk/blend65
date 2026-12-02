import { describe, expect, it } from "vitest";
import { libraryGlobalAddress, withLibraryBuild } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SPRITE_BYTES = 64;
const BUFFER_DECLARATION = `let buffer: byte[${SPRITE_BYTES}];`;
const VIC_BANK_0_END = 0x4000;
const CHARACTER_ROM_START = 0x1000;
const CHARACTER_ROM_END = 0x2000;

/** Build an unoptimized PRG and check the assembled home of the complete sprite block. */
async function expectVisibleSprite(helper: string, mainBody: string): Promise<void> {
  const source = `module Game;
let pad: byte[2400];
${BUFFER_DECLARATION}
${helper}
function main(): void {
  pad[0] = 1;
  ${mainBody}
}`;
  await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts) => {
    const start = libraryGlobalAddress(
      artifacts,
      source,
      BUFFER_DECLARATION,
      SPRITE_BYTES,
      "src/game.blend",
    );
    const endExclusive = start + SPRITE_BYTES;

    expect(start % SPRITE_BYTES, "sprite block alignment").toBe(0);
    expect(start, "first byte of the sprite must be in VIC bank 0").toBeGreaterThanOrEqual(0);
    expect(endExclusive, "sprite must fit in VIC bank 0").toBeLessThanOrEqual(VIC_BANK_0_END);
    expect(
      start < CHARACTER_ROM_END && endExclusive > CHARACTER_ROM_START,
      `sprite at $${start.toString(16)} overlaps VIC character ROM`,
    ).toBe(false);
  });
}

describe(`${PROFILE} sprite placement when a helper preserves its selector`, () => {
  it("places the complete sprite for a plain byte-parameter helper", async () => {
    await expectVisibleSprite(
      `function publish(block: byte): void {
  c64.vic.setSpritePointer(0, block);
}`,
      "publish(lo(&buffer / 64));",
    );
  }, 120_000);

  it("places the complete sprite after decimal subtraction and RAM read-back", async () => {
    // On the 6510, subtracting decimal zero with no incoming borrow leaves both
    // nibbles unchanged. Reading back the byte just written to RAM still selects the buffer.
    await expectVisibleSprite(
      `function publish(block: byte): void {
  poke($C000, bcd_sub(block, byte(0)));
  c64.vic.setSpritePointer(0, peek($C000));
}`,
      "publish(lo(&buffer / 64));",
    );
  }, 120_000);

  it("places the complete sprite after a conditional helper return and cancelling XORs", async () => {
    // Both branches leave the same selector, and applying the same saved mask twice
    // cancels out regardless of the byte read from RAM.
    await expectVisibleSprite(
      `function restore(block: byte): byte {
  return bcd_sub(block, byte(0));
}`,
      `let base: byte = lo(&buffer / 64);
  let selector: byte = base;
  if (peek($C000) == 1) {
    selector = restore(base);
  }
  let mask: byte = peek($C001);
  c64.vic.setSpritePointer(0, (selector ^ mask) ^ mask);`,
    );
  }, 120_000);
});

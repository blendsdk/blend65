import { describe, expect, it } from "vitest";
import { libraryGlobalAddress, withLibraryBuild } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const BUFFER_BYTES = 9000;
const BUFFER_DECLARATION = `let buffer: byte[${BUFFER_BYTES}];`;
const BLOCK_BYTES = 64;

/** Leave placement to the compiler and resolve the complete object in the assembled build. */
async function buildBuffer(helper: string, call: string): Promise<number> {
  const source = `module Game;
let pad: byte[2400];
${BUFFER_DECLARATION}
${helper}
function main(): void {
  pad[0] = 1;
  ${call}
}`;
  return withLibraryBuild(source, "module Library;", PROFILE, async (artifacts) =>
    libraryGlobalAddress(artifacts, source, BUFFER_DECLARATION, BUFFER_BYTES, "src/game.blend"),
  );
}

describe(`${PROFILE} block selectors across ordinary helper calls`, () => {
  // Decimal subtraction of zero preserves the byte. The VIC needs the first block,
  // not the rest of the buffer, which is too large for either contiguous visible RAM window.
  it.each([
    { form: "plain helper (control)", value: "block" },
    { form: "decimal subtraction by zero in the helper", value: "bcd_sub(block, byte(0))" },
  ])(
    "$form builds the complete buffer with its first sprite block visible",
    async ({ value }) => {
      const start = await buildBuffer(
        `function publish(block: byte): void { c64.vic.setSpritePointer(0, ${value}); }`,
        "publish(lo(&buffer / 64));",
      );
      const end = start + BLOCK_BYTES - 1;
      expect(start % BLOCK_BYTES, "sprite block alignment").toBe(0);
      expect(start, "start of VIC bank 0").toBeGreaterThanOrEqual(0);
      expect(end, "end of VIC bank 0").toBeLessThanOrEqual(0x3fff);
      expect(start <= 0x1fff && end >= 0x1000, "sprite block overlaps character ROM").toBe(false);
    },
    120_000,
  );

  // A store to CPU RAM must not move this data merely because the value looks like
  // a sprite pointer. Compare with the ordinary store in the same source shape.
  it("does not change the buffer's CPU-only placement when the helper subtracts decimal zero", async () => {
    const call = "record(lo(&buffer / 64));";
    const plain = await buildBuffer(
      "function record(block: byte): void { poke($C000, block); }",
      call,
    );
    const decimal = await buildBuffer(
      "function record(block: byte): void { poke($C000, bcd_sub(block, byte(0))); }",
      call,
    );
    expect(decimal, "CPU-only decimal use must not impose VIC placement").toBe(plain);
  }, 120_000);
});

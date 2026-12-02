import { expect, test } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const PAD_DECLARATION = "let pad: byte[2400];";
const BUFFER_DECLARATION = "let buffer: byte[64];";
const SPRITE_BLOCK_BYTES = 64;

/** Leave both globals under ordinary automatic placement, with no loaded pad image. */
function sourceWith(statement: string): string {
  return `module Game;
${PAD_DECLARATION}
${BUFFER_DECLARATION}

function main(): void {
    pad[0] = 1;
    ${statement}
}
`;
}

/** Resolve the entire object from its source declaration and final assembled labels. */
async function buildAndLocateBuffer(statement: string): Promise<number> {
  const source = sourceWith(statement);
  const artifacts = await buildProfileSource(source, PROFILE);
  expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
  libraryGlobalAddress(artifacts, source, PAD_DECLARATION, 2400, "src/game.blend");
  return libraryGlobalAddress(
    artifacts,
    source,
    BUFFER_DECLARATION,
    SPRITE_BLOCK_BYTES,
    "src/game.blend",
  );
}

test.each([
  ["plain typed selector", "lo(&buffer / 64)"],
  ["selector restored by XOR", "(lo(&buffer / 64) ^ byte(1)) ^ byte(1)"],
])("%s places its buffer in sprite-readable VIC bank-0 RAM", async (_name, selector) => {
  const start = await buildAndLocateBuffer(`c64.vic.setSpritePointer(0, ${selector});`);
  const end = start + SPRITE_BLOCK_BYTES;

  // In bank 0 the VIC reads character ROM at $1000–$1FFF, regardless of what the CPU
  // writes to the corresponding RAM. The entire sprite block must lie outside that aperture.
  expect(start, "buffer start in VIC bank 0").toBeGreaterThanOrEqual(0);
  expect(end, "buffer end in VIC bank 0").toBeLessThanOrEqual(0x4000);
  expect(
    end <= 0x1000 || start >= 0x2000,
    `buffer at $${start.toString(16)} must not intersect VIC character ROM`,
  ).toBe(true);
  expect(start % SPRITE_BLOCK_BYTES, "buffer start on a sprite block boundary").toBe(0);
});

test("an ordinary RAM write does not require the source buffer to be VIC-visible", async () => {
  const source = `module Game;
let sheet: byte[9000];

function main(): void {
    poke($C000, ((lo(&sheet / 64) ^ byte(1)) ^ byte(1)) + peek($DC00));
}
`;
  // The sheet is larger than either contiguous VIC-visible RAM range in bank 0.
  const artifacts = await buildProfileSource(source, PROFILE, "none");
  expect(artifacts.prg.byteLength, "published PRG includes a payload").toBeGreaterThan(2);
});

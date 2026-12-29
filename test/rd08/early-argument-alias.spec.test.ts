import { expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { libraryBytes, libraryEntry } from "../rd05/source-library-fixture.js";
import { expectOnlyClosingJumpGone } from "./closing-jump-support.js";

const SOURCE = `
module Game;

function deliver(first: byte, second: byte): void {
  poke($C120, first);
  poke($C121, second);
}

function adjust(value: byte): byte {
  return value + 1;
}

function main(): void {
  deliver(byte(peek($C100)), byte(peek($0002)));
}
`;

it.each(["size", "speed", "balanced"] as const)(
  "%s samples the second argument before overwriting its source byte",
  async (optimization) => {
    const artifacts = await buildProfileSource(SOURCE, "c64-pal-prg-kernal-6581", optimization);
    const entry = libraryEntry(artifacts, "src/game.blend::Game.main");

    // Start at the linked instruction boundary, never at an operand that
    // happens to contain the same bytes as LDA $C100.
    expect(libraryBytes(artifacts, entry, 3)).toEqual([0xad, 0x00, 0xc1]);

    let pc = entry + 3;
    const [opcode] = libraryBytes(artifacts, pc, 1);

    // A single direct STA may preserve the first argument, but its destination
    // must not alias the byte that the second argument still needs to read.
    if (opcode === 0x85 || opcode === 0x8d) {
      const aliasingStore = opcode === 0x85 ? [0x85, 0x02] : [0x8d, 0x02, 0x00];
      const store = libraryBytes(artifacts, pc, aliasingStore.length);
      expect(store).toHaveLength(aliasingStore.length);
      expect(store).not.toEqual(aliasingStore);
      pc += aliasingStore.length;
    }

    // Only LDA $02 or LDA $0002 is valid at this instruction boundary.
    const [loadOpcode] = libraryBytes(artifacts, pc, 1);
    const expectedLoad = loadOpcode === 0xa5 ? [0xa5, 0x02] : [0xad, 0x02, 0x00];
    expect(libraryBytes(artifacts, pc, expectedLoad.length)).toEqual(expectedLoad);

    // Size and speed can choose the smaller, faster form despite its extra zero page.
    if (optimization !== "balanced") expect(artifacts.prg.byteLength).toBeLessThanOrEqual(656);
  },
);

it("retains direct argument capture in balanced mode when the faster form needs more zero page", async () => {
  const balanced = await buildProfileSource(SOURCE, "c64-pal-prg-kernal-6581", "balanced");
  const reference = await buildProfileSource(SOURCE, "c64-pal-prg-kernal-6581", "none");
  // Balanced leaves out the jump to the next address that ends main in the reference; the capture and
  // delivery of both arguments, and all other code, are the same.
  expectOnlyClosingJumpGone(balanced, reference);
});

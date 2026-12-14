import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";
import { libraryFunctionBytes } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";

/**
 * A private local array lives in compiler-owned storage that is addressed by
 * request and offset. A raw word read that starts at its last element touches
 * one byte past that storage, so it must keep the pointer form instead of
 * naming a byte outside the home. A read that stays inside the array, and any
 * read of a module array, keeps the direct form.
 */
const SOURCE = `module Game;
let shared: byte[2];
function edge(): word {
  let local: byte[2];
  local[0] = peek($C000);
  local[1] = peek($C001);
  return peekw(&local[1]);
}
function inside(): word {
  let local: byte[2];
  local[0] = peek($C000);
  local[1] = peek($C001);
  return peekw(&local[0]);
}
function sharedEdge(): word { return peekw(&shared[1]); }
function main(): void {
  pokew($C010, edge());
  pokew($C012, inside());
  pokew($C014, sharedEdge());
}`;

/** Report whether a routine reads memory through an indirect `(zp),Y` form. */
function usesIndirectRead(artifacts: LibraryArtifacts, name: string): boolean {
  return libraryFunctionBytes(artifacts, `src/game.blend::Game.${name}`).includes(0xb1);
}

describe("constant element addresses that reach past their object", () => {
  for (const mode of ["none", "size"] as const)
    it(`should build a word read from a local array's last element with ${mode}`, async () => {
      const artifacts = await buildProfileSource(SOURCE, PROFILE, mode);
      expect(artifacts.memory.acmeReconciled).toBe(true);
      expect(usesIndirectRead(artifacts, "edge"), "past-the-home read keeps the pointer").toBe(
        true,
      );
      expect(usesIndirectRead(artifacts, "inside"), "in-home read is direct").toBe(false);
      expect(usesIndirectRead(artifacts, "sharedEdge"), "module array read is direct").toBe(false);
    }, 60_000);
});

import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

import { buildProfileSource } from "./profile-fixture.js";
import { libraryBytes, libraryEntry, libraryGlobalAddress } from "./source-library-fixture.js";

it("clears the unavailable snapshot before masking interrupts within the payload budget", async () => {
  const source = await readFile(new URL("./fixtures/input-caller.blend", import.meta.url), "utf8");
  const artifacts = await buildProfileSource(source, "c64-pal-prg-kernal-6581", "size");

  // The PRG load address is a two-byte header, not part of the loaded payload.
  expect
    .soft(artifacts.prg.length - 2, "complete loaded payload in bytes")
    .toBeLessThanOrEqual(914);

  const entry = libraryEntry(
    artifacts,
    "@blend65/stdlib/c64/input.blend::c64.input.readInputSnapshot",
  );
  const saved = libraryGlobalAddress(
    artifacts,
    source,
    "let saved: InputSnapshot;",
    11,
    "src/game.blend",
  );
  const indexedBase = saved - 0xf6;
  const quality = saved + 10;

  // Y runs from $F6 through $FF, producing ten ascending stores without
  // changing carry. The separate quality write follows after Y is restored.
  expect(libraryBytes(artifacts, entry, 19)).toEqual([
    0xa9,
    0x00, // LDA #0
    0xa0,
    0xf6, // LDY #$F6
    0x99,
    indexedBase & 0xff,
    indexedBase >> 8, // STA indexedBase,Y
    0xc8, // INY
    0xd0,
    0xfa, // BNE to the indexed store at entry + 4
    0xa0,
    0x07, // LDY #7
    0xa9,
    0x02, // LDA #UNAVAILABLE
    0x8d,
    quality & 0xff,
    quality >> 8, // STA quality
    0x08,
    0x78, // PHP; SEI
  ]);
  expect((entry + 10) >> 8, "branch fallthrough page").toBe((entry + 4) >> 8);
}, 180_000);

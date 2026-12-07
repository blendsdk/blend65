import { describe, expect, it } from "vitest";
import { buildProfileSource, profileRecords } from "./profile-fixture.js";

const profile = "c64-pal-prg-kernal-6581";

/** Leave enough code to crowd out a four-frame sheet below character ROM. */
const source = (placement: string) => `module Game;
${placement}const SPRITES: byte[256] = [; $5A];
function prepare(): void {
${"    asm_nop();\n".repeat(1_650)}
}
function main(): void {
  prepare();
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&SPRITES));
}`;

describe("resident PRG packing around the VIC character-ROM window", () => {
  it("keeps the automatic sprite sheet low without padding a PRG through character ROM", async () => {
    const { memory, prg } = await buildProfileSource(source(""), profile, "size");
    const sheet = profileRecords(memory.intervals).find(
      (row) => row.kind === "initializedData" && row.payloadBytes === 256,
    );
    expect(sheet?.start).toBeGreaterThanOrEqual(0x080d);
    expect(sheet?.end).toBeLessThanOrEqual(0x1000);
    expect(prg.length).toBeLessThan(0x1000);
  });

  it("keeps an explicit visible sprite address even when that means loading padding", async () => {
    const { memory } = await buildProfileSource(source("place(at: $2000) "), profile, "size");
    const sheet = profileRecords(memory.intervals).find(
      (row) => row.kind === "initializedData" && row.payloadBytes === 256,
    );
    expect(sheet).toMatchObject({ start: 0x2000, end: 0x2100 });
  });
});

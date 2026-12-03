import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { buildProfileSource, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILES = ["c64-pal-prg-kernal-6581", "c64-ntsc-prg-kernal-8580"] as const;
const PAD_BYTES = 2400;
const SHEET_BYTES = 9000;
const BLOCK_BYTES = 64;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const SHEET = `let sheet: byte[${SHEET_BYTES}];`;
const BORROW = `let xs: byte[1];
  xs[0] = lo(&sheet / 64);
  consume(xs);`;
const CPU_READER = "function consume(xs: byte[]): void { poke($C000, xs[0]); }";
const SPRITE_READER = "function consume(xs: byte[]): void { c64.vic.setSpritePointer(0, xs[0]); }";

/** Leave the sheet and the live padding automatic in every witness. */
function program(reader: string, use: string): string {
  return `module Game;
${PAD}
${SHEET}
${reader}
function main(): void {
  pad[0] = 1;
  ${use}
}
`;
}

describe.each(PROFILES)("block selectors read through a borrowed byte array on %s", (profile) => {
  it.each([
    { form: "borrowed byte read to ordinary RAM", reader: CPU_READER, use: BORROW, sprite: false },
    { form: "borrowed byte read to a sprite", reader: SPRITE_READER, use: BORROW, sprite: true },
    {
      form: "borrowed byte publication before the caller overwrites the element",
      reader: SPRITE_READER,
      use: `${BORROW}
  xs[0] = 0;`,
      sprite: true,
    },
    {
      form: "borrowed byte publication followed by a distinct wider borrow at the same index",
      reader: SPRITE_READER,
      use: `${BORROW}
  let wider: byte[257];
  wider[0] = $A0;
  consume(wider);`,
      sprite: true,
    },
    {
      form: "direct write to ordinary RAM",
      reader: "",
      use: "poke($C000, lo(&sheet / 64));",
      sprite: false,
    },
    {
      form: "direct sprite publication",
      reader: "",
      use: "c64.vic.setSpritePointer(0, lo(&sheet / 64));",
      sprite: true,
    },
  ])(
    "$form keeps the complete sheet resident and satisfies only its consumer's visibility needs",
    async ({ reader, use, sprite }) => {
      const source = program(reader, use);
      const artifacts = await buildProfileSource(source, profile, "none");
      expect(artifacts.memory).toMatchObject({ profileId: profile, acmeReconciled: true });
      libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
      const start = libraryGlobalAddress(artifacts, source, SHEET, SHEET_BYTES, "src/game.blend");
      expect(start, "start of resident writable RAM").toBeGreaterThanOrEqual(0x0801);
      expect(start + SHEET_BYTES, "complete sheet in resident writable RAM").toBeLessThanOrEqual(
        0xd000,
      );

      if (sprite) {
        const end = start + BLOCK_BYTES;
        expect(start % BLOCK_BYTES, "sprite block alignment").toBe(0);
        expect(end, "whole first block in VIC bank zero").toBeLessThanOrEqual(0x4000);
        expect(end <= 0x1000 || start >= 0x2000, "block is not hidden by character ROM").toBe(true);
      }
    },
    120_000,
  );

  it("retains the placement refusal when raw pointer readback can select another sprite block", async () => {
    // The second sprite adds an unrestricted byte to the first pointer. The
    // borrowed read proves which block sprite 0 fetches, not sprite 1.
    const source = program(
      SPRITE_READER,
      `${BORROW}
  c64.vic.setSpritePointer(1, peek($07F8) + peek($0400));`,
    );
    await withProfileProject(source, profile, async (project) => {
      const built = await buildProject({ project, optimization: "none" });
      expect(built.kind, JSON.stringify(built.diagnostics)).toBe("failure");
      expect(built.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "E10273",
          severity: "error",
          message: expect.stringMatching(/\bsheet\b/u),
        }),
      );
    });
  }, 120_000);

  it("retains the placement refusal when the common index is outside one actual array", async () => {
    // The second unchecked call does not prove a valid [1] read just because
    // the first actual has two elements.
    const source = program(
      "function consume(xs: byte[]): void { c64.vic.setSpritePointer(0, xs[1]); }",
      `let pair: byte[2];
  pair[1] = lo(&sheet / 64);
  consume(pair);
  let single: byte[1];
  single[0] = $A0;
  consume(single);`,
    );
    await withProfileProject(source, profile, async (project) => {
      const built = await buildProject({ project, optimization: "none" });
      expect(built.kind, JSON.stringify(built.diagnostics)).toBe("failure");
      expect(built.diagnostics.filter(({ severity }) => severity === "error")).toEqual([
        expect.objectContaining({
          code: "E10273",
          severity: "error",
          message: expect.stringMatching(/\bsheet\b/u),
        }),
      ]);
    });
  }, 120_000);
});

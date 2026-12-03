import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { buildProfileSource, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SHEET_BYTES = 9000;
const SHEET = `let sheet: byte[${SHEET_BYTES}];`;
const READ_INDEX = "  let i: byte = peek($0400);";

/** Keep the same live sheet while varying where the address-derived byte can go. */
function program(body: string): string {
  return `module Game;
${SHEET}
function main(): void {
${body}
}
`;
}

describe("bounded CPU writes of an address-derived block number", () => {
  it.each([
    {
      name: "computed byte write to ordinary RAM",
      body: `${READ_INDEX}\n  poke($C000 + word(i), lo(&sheet / 64));`,
    },
    { name: "fixed byte write to ordinary RAM", body: "  poke($C000, lo(&sheet / 64));" },
    {
      // Even at index 255, the second byte is at $C100, still ordinary RAM.
      name: "computed word write wholly inside ordinary RAM",
      body: `${READ_INDEX}\n  pokew($C000 + word(i), word(lo(&sheet / 64)));`,
    },
    {
      // The byte footprint ends at $C3F7, immediately before the possible pointer slot.
      name: "computed byte write that ends just before a possible pointer slot",
      body: `${READ_INDEX}\n  poke($C2F8 + word(i), lo(&sheet / 64));`,
    },
  ])("keeps the complete sheet resident for a $name", async ({ body }) => {
    const source = program(body);
    const artifacts = await buildProfileSource(source, PROFILE, "none");
    expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
    const start = libraryGlobalAddress(artifacts, source, SHEET, SHEET_BYTES, "src/game.blend");
    expect(start, "sheet starts in ordinary writable RAM").toBeGreaterThanOrEqual(0x0801);
    expect(start + SHEET_BYTES, "sheet ends in ordinary writable RAM").toBeLessThanOrEqual(0xd000);
  });

  it.each([
    {
      name: "the destination can reach the sprite-pointer table",
      source: program(`${READ_INDEX}\n  poke($0700 + word(i), lo(&sheet / 64));`),
    },
    {
      name: "the stored byte is read back and published to a sprite",
      source: program(`${READ_INDEX}
  poke($C000 + word(i), lo(&sheet / 64));
  c64.vic.setSpritePointer(0, peek($C000 + word(i)));`),
    },
    {
      // The same last start, $C3F7, writes a second byte at $C3F8.
      name: "the high byte of a computed word write can reach a pointer slot",
      source: program(`${READ_INDEX}\n  pokew($C2F8 + word(i), word(lo(&sheet / 64)));`),
    },
    {
      name: "the computed destination can wrap at the end of CPU memory",
      source: program(`${READ_INDEX}\n  poke($FF80 + word(i), lo(&sheet / 64));`),
    },
    {
      name: "the index is sign-extended and can address bytes below $C000",
      source: program(`  let i: sbyte = sbyte(peek($0400));
  poke($C000 + word(sword(i)), lo(&sheet / 64));`),
    },
    {
      name: "a typed store copies the RAM readback into the selected screen's pointer tail",
      source:
        "module Game; place(align: 4096) let sheet: byte[9000]; place(align: 1024) let screen: byte[1024]; " +
        "function main(): void { let i: byte = peek($0400); poke($C000 + word(i), lo(&sheet / 64)); " +
        "screen[1016] = peek($C000 + word(i)); poke($D018, (lo(&screen / 1024) << 4) | byte(4)); }",
    },
  ])("retains the whole-sheet placement refusal when $name", async ({ source }) => {
    await withProfileProject(source, PROFILE, async (project) => {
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
  });
});

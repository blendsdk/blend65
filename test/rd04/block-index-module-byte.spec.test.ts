import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { buildProfileSource, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILES = ["c64-pal-prg-kernal-6581", "c64-ntsc-prg-kernal-8580"] as const;
const PAD_BYTES = 2400;
const BUFFER_BYTES = 9000;
const BLOCK_BYTES = 64;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const BUFFER = `let buffer: byte[${BUFFER_BYTES}];`;
const SAVE_HELPER = `let slot: byte;
function save(): void { slot = lo(&buffer / 64); }`;

/** Keep the same sprite setup for reads that can carry bits from prior VIC bus activity. */
function busReadUse(selector: string): string {
  return (
    "poke($D015,0); slot=lo(&buffer/64); c64.vic.setSpritePointer(0,slot); " +
    `c64.vic.setSpritePointer(1, ${selector}); poke($D003,114); poke($D015,2);`
  );
}

/** Leave both objects automatic and keep the pressure from the earlier declaration. */
async function buildBuffer(declarations: string, use: string, profile: string): Promise<number> {
  const source = `module Game;
${PAD}
${BUFFER}
${declarations}
function main(): void {
  pad[0] = 1;
  ${use}
}
`;
  const artifacts = await buildProfileSource(source, profile, "none");
  expect(artifacts.memory).toMatchObject({ profileId: profile, acmeReconciled: true });
  libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
  const start = libraryGlobalAddress(artifacts, source, BUFFER, BUFFER_BYTES, "src/game.blend");
  expect(start, "start of resident writable RAM").toBeGreaterThanOrEqual(0x0801);
  expect(start + BUFFER_BYTES, "complete buffer in resident writable RAM").toBeLessThanOrEqual(
    0xd000,
  );
  return start;
}

describe.each(PROFILES)("module-byte block selectors on %s", (profile) => {
  it.each([
    {
      form: "module initializer",
      declarations: "let slot: byte = lo(&buffer / 64);",
      use: "c64.vic.setSpritePointer(0, slot);",
    },
    {
      form: "assignment in a named helper",
      declarations: SAVE_HELPER,
      use: "save();\n  c64.vic.setSpritePointer(0, slot);",
    },
    {
      form: "direct publication",
      declarations: "",
      use: "c64.vic.setSpritePointer(0, lo(&buffer / 64));",
    },
  ])(
    "$form keeps the complete 9,000-byte buffer resident and its first sprite block visible",
    async ({ declarations, use }) => {
      const start = await buildBuffer(declarations, use, profile);
      const end = start + BLOCK_BYTES;
      expect(start % BLOCK_BYTES, "sprite block alignment").toBe(0);
      expect(end, "whole first block in VIC bank zero").toBeLessThanOrEqual(0x4000);
      expect(end <= 0x1000 || start >= 0x2000, "block is not hidden by character ROM").toBe(true);
    },
    120_000,
  );

  it("accepts a typed module-byte read that only feeds an ordinary RAM write", async () => {
    // Nothing publishes a sprite pointer; the full buffer is ordinary CPU storage.
    await buildBuffer(SAVE_HELPER, "save();\n  poke($C000, slot);", profile);
  }, 120_000);

  it.each([
    {
      form: "the module byte is read through its raw address",
      declarations: SAVE_HELPER,
      use: "save();\n  c64.vic.setSpritePointer(0, peek(&slot));",
    },
    {
      form: "the byte is relayed through ordinary RAM before reaching the sprite",
      declarations: SAVE_HELPER,
      use: "save();\n  poke($C000, slot);\n  c64.vic.setSpritePointer(0, peek($C000));",
    },
    {
      form: "a second sprite can select another block from raw pointer readback",
      declarations: SAVE_HELPER,
      use: `save();
  c64.vic.setSpritePointer(0, slot);
  c64.vic.setSpritePointer(1, peek($07F8) + peek($0400));`,
    },
    {
      form: "an unmapped expansion I/O read feeds the second sprite",
      buffer: `place(align: 8192) ${BUFFER}`,
      declarations: "let slot: byte;",
      use: busReadUse("peek($DE00)+byte(128)"),
    },
    {
      form: "the high nibble from a Color RAM read feeds the second sprite",
      buffer: `place(align: 8192) ${BUFFER}`,
      declarations: "let slot: byte;",
      use: busReadUse("(peek($D800) & byte($F0)) + byte(128)"),
    },
    {
      form: "color-register readback recovers the first block after publishing a displaced block",
      declarations: "let slot: byte;",
      use: `let b: byte = lo(&buffer / 64);
  slot = b + byte(32);
  c64.vic.setSpritePointer(0, slot);
  poke($D020, b & byte($0F));
  poke($D021, b >> byte(4));
  c64.vic.setSpritePointer(1, (peek($D020) & byte($0F)) | ((peek($D021) & byte($0F)) << byte(4)));`,
    },
    {
      form: "sprite X readback recovers the first block after publishing a displaced block",
      declarations: "let slot: byte;",
      use: `let b: byte = lo(&buffer / 64);
  slot = b + byte(32);
  c64.vic.setSpritePointer(0, slot);
  poke($D000, b);
  c64.vic.setSpritePointer(1, peek($D000));`,
    },
  ])(
    "retains the whole-buffer placement refusal when $form",
    async ({ buffer = BUFFER, declarations, use }) => {
      const source = `module Game;
${PAD}
${buffer}
${declarations}
function main(): void {
  pad[0] = 1;
  ${use}
}
`;
      await withProfileProject(source, profile, async (project) => {
        const built = await buildProject({ project, optimization: "none" });
        expect(built.kind, JSON.stringify(built.diagnostics)).toBe("failure");
        expect(built.diagnostics).toContainEqual(
          expect.objectContaining({
            code: "E10273",
            severity: "error",
            message: expect.stringMatching(/\bbuffer\b/u),
          }),
        );
      });
    },
    120_000,
  );
});

import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { buildProfileSource, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const PAD_BYTES = 2400;
const BUFFER_BYTES = 9000;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const BUFFER = `let buffer: byte[${BUFFER_BYTES}];`;
const BLOCK_BYTES = 64;

/** Compare the same sprite selector with either spelling of the preceding border write. */
function borderProgram(borderWrite: string, selector = "flip(lo(&buffer / 64) ^ byte(1))"): string {
  return `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function main(): void {
  pad[0] = 1;
  ${borderWrite}
  c64.vic.setSpritePointer(0, ${selector});
}
`;
}

/** The observed address is a literal in the source, not a required ABI address. */
const observerProgram = `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function publish(b: byte): void {
  c64.vic.setSpritePointer(0, flip(flip(b)));
  c64.vic.setSpritePointer(1, peek($1417) + byte(128));
  poke($D021, b);
}
function main(): void {
  pad[0] = 1;
  publish(lo(&buffer / 64));
}
`;

/** Require complete resident storage and a sprite-visible first block in the assembled layout. */
async function expectVisibleResidentBuffer(source: string): Promise<void> {
  const artifacts = await buildProfileSource(source, PROFILE, "none");
  expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
  libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
  const start = libraryGlobalAddress(artifacts, source, BUFFER, BUFFER_BYTES, "src/game.blend");
  expect(start, "start of resident writable RAM").toBeGreaterThanOrEqual(0x0801);
  expect(start + BUFFER_BYTES, "complete buffer in resident writable RAM").toBeLessThanOrEqual(
    0xd000,
  );

  const end = start + BLOCK_BYTES;
  expect(start % BLOCK_BYTES, "sprite block alignment").toBe(0);
  expect(end, "whole first block in VIC bank zero").toBeLessThanOrEqual(0x4000);
  expect(
    end <= 0x1000 || start >= 0x2000,
    `first sprite block at $${start.toString(16)} is not hidden by character ROM`,
  ).toBe(true);
}

describe("sprite block visibility when other operations observe the selector", () => {
  it.each([
    { form: "typed border write", borderWrite: "c64.vic.setBorderColor(6);" },
    { form: "raw border write", borderWrite: "poke($D020, 6);" },
  ])(
    "$form before a mixed XOR identity keeps the whole buffer resident and its first block visible",
    async ({ borderWrite }) => {
      const source = borderProgram(borderWrite);
      await expectVisibleResidentBuffer(source);
    },
    120_000,
  );

  it("retains the placement refusal when a second sprite can observe the live selector through RAM", async () => {
    // At the measured placement, $1417 holds b. For a buffer at $2000, b is
    // 128, so the byte addition wraps to 0 and sprite 1 fetches block 0.
    // Proving sprite 0's identity alone says nothing about that second fetch.
    await withProfileProject(observerProgram, PROFILE, async (project) => {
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
  }, 120_000);

  it.each([
    {
      form: "typed sprite publication",
      secondWrite: "c64.vic.setSpritePointer(1, peek($07F8) + byte(128));",
    },
    { form: "raw sprite publication", secondWrite: "poke($07F9, peek($07F8) + byte(128));" },
  ])(
    "retains the placement refusal when $form reads and transforms sprite 0's pointer",
    async ({ secondWrite }) => {
      // Restoring the first selector proves only sprite 0's fetch. Reading the
      // pointer table and adding 128 can select a different block for sprite 1.
      const source = `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function main(): void {
  pad[0] = 1;
  c64.vic.setSpritePointer(0, flip(lo(&buffer / 64) ^ byte(1)));
  ${secondWrite}
}
`;
      await withProfileProject(source, PROFILE, async (project) => {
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

  it.each([
    {
      form: "one store site runs twice and the second call reads the first pointer",
      source: `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function publish(i: byte): void {
  c64.vic.setSpritePointer(i, flip((i == 0 ? lo(&buffer / 64) : (peek($07F8) + byte(128))) ^ byte(1)));
}
function main(): void {
  pad[0] = 1;
  publish(0);
  publish(1);
}
`,
    },
    {
      form: "a relocated screen supplies the pointer read by the second sprite",
      source: `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function main(): void {
  pad[0] = 1;
  poke($D018, c64.vic.vicScreenSelect($0000) | 4);
  c64.vic.setSpritePointer(0, flip(lo(&buffer / 64) ^ byte(1)));
  c64.vic.setSpritePointer(1, peek($03F8) + byte(128));
}
`,
    },
    {
      form: "mirrored VIC color registers reconstruct the first pointer for sprite 1",
      source: `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function main(): void {
  pad[0] = 1;
  c64.vic.setSpritePointer(0, flip(lo(&buffer / 64) ^ byte(1)));
  poke($D021, peek($07F8) & byte($0F));
  poke($D022, (peek($07F8) >> 4) & byte($0F));
  let saved: byte = (peek($D061) & byte($0F)) | ((peek($D062) & byte($0F)) << 4);
  c64.vic.setSpritePointer(1, saved + byte(128));
}
`,
    },
  ])(
    "retains the placement refusal when $form",
    async ({ source }) => {
      await withProfileProject(source, PROFILE, async (project) => {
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

  it("keeps the first block visible when the only pointer readback changes background color", async () => {
    // The byte read from the table becomes a color value, not another fetch address.
    const source = `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function main(): void {
  pad[0] = 1;
  c64.vic.setSpritePointer(0, flip(lo(&buffer / 64) ^ byte(1)));
  poke($D021, peek($07F8));
}
`;
    await expectVisibleResidentBuffer(source);
  }, 120_000);

  it.each([
    {
      form: "a discarded RAM read followed by a raster-derived second selector",
      source: `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function main(): void {
  pad[0] = 1;
  c64.vic.setSpritePointer(0, flip(lo(&buffer / 64) ^ byte(1)));
  peek($0900);
  c64.vic.setSpritePointer(1, peek($D012) & byte(1));
}
`,
    },
    {
      form: "a typed border write before nested XOR helper calls",
      source: borderProgram("c64.vic.setBorderColor(6);", "flip(flip(lo(&buffer / 64)))"),
    },
    {
      form: "a raw border write before nested XOR helper calls",
      source: borderProgram("poke($D020, 6);", "flip(flip(lo(&buffer / 64)))"),
    },
  ])(
    "keeps the full buffer resident and its first sprite block visible with $form",
    async ({ source }) => {
      await expectVisibleResidentBuffer(source);
    },
    120_000,
  );

  it.each([
    {
      title:
        "keeps the first block visible when an unrelated RAM read feeds only the background color after helper publication",
      discardedRead: "",
    },
    {
      title: "keeps the first block visible when a later mirrored color read is discarded",
      discardedRead: "\n  peek($D061);",
    },
  ])(
    "$title",
    async ({ discardedRead }) => {
      // The only sprite publication uses the restored selector. The later raw
      // read supplies a color byte and cannot contribute a second sprite fetch.
      const source = `module Game;
${PAD}
${BUFFER}
function flip(b: byte): byte { return b ^ 1; }
function publish(b: byte): void {
  c64.vic.setSpritePointer(0, flip(flip(b)));
}
function main(): void {
  pad[0] = 1;
  publish(lo(&buffer / 64));
  poke($D021, peek($0900));${discardedRead}
}
`;
      await expectVisibleResidentBuffer(source);
    },
    120_000,
  );
});

import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { buildProfileSource, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILES = ["c64-pal-prg-kernal-6581", "c64-ntsc-prg-kernal-8580"] as const;
const SHEET = "place(align: 8192) let sheet: byte[9000];";

/** Leave the saved status on the hardware stack while the second selector reads page one. */
const STACK_PUBLICATION = `asm_php();
  c64.vic.setSpritePointer(1, (peek($01F7) & byte($80)) ^ byte($80));
  asm_plp();`;

const cases = [
  {
    form: "the first sprite receives the module byte",
    source: `module Game;
${SHEET}
let slot: byte;
function main(): void {
  slot = lo(&sheet / 64);
  c64.vic.setSpritePointer(0, slot);
  ${STACK_PUBLICATION}
}
`,
  },
  {
    form: "the first sprite receives a byte through a direct borrow",
    source: `module Game;
${SHEET}
function consume(xs: byte[]): void {
  c64.vic.setSpritePointer(0, xs[0]);
  ${STACK_PUBLICATION}
}
function main(): void {
  let xs: byte[1];
  xs[0] = lo(&sheet / 64);
  consume(xs);
}
`,
  },
];

describe.each(PROFILES)("sprite selector readback from page one on %s", (profile) => {
  // Compile only: the fixed read address is not proof of disjointness from a
  // status save for every caller stack pointer. No execution or SP value is assumed.
  it.each(cases)(
    "retains the whole-sheet placement refusal when $form",
    async ({ source }) => {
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
    },
    120_000,
  );

  it.each([
    {
      form: "the first sprite receives the module byte",
      source: `module Game;
${SHEET}
let slot: byte;
function main(): void {
  slot = lo(&sheet / 64);
  c64.vic.setSpritePointer(0, slot);
  peek($0100);
}
`,
    },
    {
      form: "the first sprite receives a byte through a direct borrow",
      source: `module Game;
${SHEET}
function consume(xs: byte[]): void {
  c64.vic.setSpritePointer(0, xs[0]);
  peek($0100);
}
function main(): void {
  let xs: byte[1];
  xs[0] = lo(&sheet / 64);
  consume(xs);
}
`,
    },
  ])(
    "keeps the first block visible when $form and the later stack read is discarded",
    async ({ source }) => {
      // The volatile read still happens, but its result cannot reach a sprite selector.
      const artifacts = await buildProfileSource(source, profile, "none");
      expect(artifacts.memory).toMatchObject({ profileId: profile, acmeReconciled: true });
      const start = libraryGlobalAddress(
        artifacts,
        source,
        "let sheet: byte[9000];",
        9000,
        "src/game.blend",
      );
      expect(start, "start of resident writable RAM").toBeGreaterThanOrEqual(0x0801);
      expect(start + 9000, "complete sheet in resident writable RAM").toBeLessThanOrEqual(0xd000);
      expect(start % 8192, "declared sheet alignment").toBe(0);
      const end = start + 64;
      expect(end, "whole first block in VIC bank zero").toBeLessThanOrEqual(0x4000);
      expect(end <= 0x1000 || start >= 0x2000, "block is not hidden by character ROM").toBe(true);
    },
    120_000,
  );
});

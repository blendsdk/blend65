import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { buildProfileSource, profileRecords, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryBytes, libraryGlobalAddress } from "../rd05/source-library-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const PAD_BYTES = 14_500;
const CHARSET_BYTES = 2048;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const CHARSET = `let charset: byte[${CHARSET_BYTES}];`;
const PUBLISH_CHARSET = "poke($D018, $10 | c64.vic.vicCharsetSelect(&charset));";
const LOADED_TAIL = 0x4100;

/** Declare the pad first when present and make its first byte contribute a glyph row. */
function charsetProgram(pad: string, charset: string): string {
  const preparePad = pad === "" ? "" : "  pad[0] = $A6;\n";
  const firstRow = pad === "" ? "$A6" : "pad[0]";
  return `module Game;
${pad}
${charset}
function main(): void {
${preparePad}  charset[9] = ${firstRow};
  charset[14] = $59;
  poke($D011, $1B);
  ${PUBLISH_CHARSET}
}
`;
}

/** Keep the placed tail observable through a real read even without a charset publication. */
function loadedTailProgram(publish: boolean): string {
  return `module Game;
${CHARSET}
place(at: $4100) const tail: byte[1] = [17];
function main(): void {
  charset[9] = $A6;
  poke($C000, peek(&tail[0]));
  poke($D011, $1B);
  ${publish ? PUBLISH_CHARSET : ""}
}
`;
}

/** The PRG's two-byte load address is metadata; all remaining bytes, including fill, are loaded. */
function emittedEnd(artifacts: LibraryArtifacts): number {
  expect(artifacts.prg.length, "PRG with a load address and a nonempty payload").toBeGreaterThan(2);
  return artifacts.prg.readUInt16LE(0) + artifacts.prg.length - 2;
}

/** Resolve the entire source-owned object and require a non-emitted interval in writable RAM. */
function expectTrailingBss(
  artifacts: LibraryArtifacts,
  source: string,
  declaration: string,
  bytes: number,
): { start: number; end: number } {
  const start = libraryGlobalAddress(artifacts, source, declaration, bytes, "src/game.blend");
  const end = start + bytes;
  expect(start, `${declaration} starts after the loaded prefix`).toBeGreaterThanOrEqual(
    emittedEnd(artifacts),
  );
  expect(end, `${declaration} fits in ordinary writable RAM`).toBeLessThanOrEqual(0xd000);
  expect(profileRecords(artifacts.memory.intervals)).toContainEqual(
    expect.objectContaining({ addressSpaceId: "cpu16", kind: "bss", start, end }),
  );
  return { start, end };
}

describe("bank-zero character memory in trailing BSS", () => {
  it.each([
    { name: "automatic charset after a live padding declaration", pad: PAD, charset: CHARSET },
    { name: "automatic charset without the pad", pad: "", charset: CHARSET },
    {
      name: "charset pinned at $2000 with an automatic pad",
      pad: PAD,
      charset: `place(at: $2000) ${CHARSET}`,
      charsetAt: 0x2000,
    },
    {
      name: "charset pinned at $2000 and pad pinned at $2800",
      pad: `place(at: $2800) ${PAD}`,
      charset: `place(at: $2000) ${CHARSET}`,
      charsetAt: 0x2000,
      padAt: 0x2800,
    },
  ])(
    "keeps the complete charset visible without loading either mutable object: $name",
    async ({ pad, charset, charsetAt, padAt }) => {
      const source = charsetProgram(pad, charset);
      const artifacts = await buildProfileSource(source, PROFILE, "none");
      expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
      const glyphs = expectTrailingBss(artifacts, source, CHARSET, CHARSET_BYTES);
      if (charsetAt !== undefined) expect(glyphs.start).toBe(charsetAt);
      expect(glyphs.start % CHARSET_BYTES, "charset alignment").toBe(0);
      expect(glyphs.end, "entire charset is in VIC bank zero").toBeLessThanOrEqual(0x4000);
      expect(
        glyphs.end <= 0x1000 || glyphs.start >= 0x2000,
        "no part of the charset is hidden by character ROM",
      ).toBe(true);

      if (pad !== "") {
        const storage = expectTrailingBss(artifacts, source, PAD, PAD_BYTES);
        if (padAt !== undefined) expect(storage.start).toBe(padAt);
        expect(
          storage.end <= glyphs.start || glyphs.end <= storage.start,
          "pad and charset are disjoint",
        ).toBe(true);
      }
    },
    120_000,
  );

  it("refuses a bank-zero charset when a live loaded tail forces trailing BSS out of the bank", async () => {
    // Without a VIC consumer this same mutable object can follow the tail. The
    // bytes before the tail are part of the loaded prefix, not free BSS.
    const ordinary = loadedTailProgram(false);
    const artifacts = await buildProfileSource(ordinary, PROFILE, "none");
    expect(libraryBytes(artifacts, LOADED_TAIL, 1)).toEqual([17]);
    expectTrailingBss(artifacts, ordinary, CHARSET, CHARSET_BYTES);

    await withProfileProject(loadedTailProgram(true), PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: "none" });
      expect(built.kind, JSON.stringify(built.diagnostics)).toBe("failure");
      expect(built.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "E10273",
          severity: "error",
          message: expect.stringMatching(/\bcharset\b/u),
        }),
      );
    });
  }, 120_000);
});

import { describe, expect, test } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SOURCE_ID = "src/game.blend";
const CHARSET_DECLARATION = "let charset: byte[2][2048]";
const PAD_DECLARATION = "let pad: byte[10000]";
const GUARD_DECLARATION = "let guard: byte[6144]";
const SLOT_BYTES = 2048;
const CHARSET_BYTES = 2 * SLOT_BYTES;
const FIRST_FIELD = "c64.vic.vicCharsetSelect(&charset[0])";
const DIRECT_SECOND_FIELD = "c64.vic.vicCharsetSelect(&charset[1])";
const FORWARD_FIELD = `${FIRST_FIELD} + 2`;
const MODES = ["none", "balanced", "speed", "size"] as const;

/** Both programs demand the same pair; only the second field's spelling changes. */
function paddedProgram(secondField: string): string {
  return `module Game;
${PAD_DECLARATION};
${CHARSET_DECLARATION};
function main(): void {
  pad[0] = $59;
  pad[9999] = $A6;
  charset[0][8] = $CA;
  charset[1][8] = $35;
  poke($D011, $1B);
  poke($D018, $10 | ${FIRST_FIELD});
  poke($D018, $10 | (${secondField}));
}
`;
}

describe("C64 automatic placement for a forward charset selector", () => {
  test.each(MODES)(
    "%s places both slots like a direct selection",
    async (mode) => {
      for (const [name, field] of [
        ["direct", DIRECT_SECOND_FIELD],
        ["forward", FORWARD_FIELD],
      ] as const) {
        const source = paddedProgram(field);
        const artifacts = await buildProfileSource(source, PROFILE, mode);
        const pad = libraryGlobalAddress(artifacts, source, PAD_DECLARATION, 10000, SOURCE_ID);
        const first = libraryGlobalAddress(
          artifacts,
          source,
          CHARSET_DECLARATION,
          CHARSET_BYTES,
          SOURCE_ID,
        );

        // Bank 0 has character ROM at $1000-$1FFF. Both linked slots must
        // instead be in VIC-visible RAM, and the live pad cannot overlap them.
        expect([first, first + SLOT_BYTES], `${name} charset bases`).toEqual([0x2000, 0x2800]);
        expect(
          pad + 10000 <= first || first + CHARSET_BYTES <= pad,
          `${name} pad and charset are separate storage`,
        ).toBe(true);
      }
    },
    120_000,
  );

  test.each(MODES)(
    "%s still builds when only the original charset slot can be placed",
    async (mode) => {
      const source = `module Game;
place(at: $2000) ${GUARD_DECLARATION};
${CHARSET_DECLARATION};
function main(): void {
  guard[0] = $59;
  guard[6143] = $A6;
  charset[0][8] = $CA;
  charset[1][8] = $35;
  poke($D011, $1B);
  poke($D018, $10 | (${FORWARD_FIELD}));
}
`;
      const artifacts = await buildProfileSource(source, PROFILE, mode);
      const guard = libraryGlobalAddress(artifacts, source, GUARD_DECLARATION, 6144, SOURCE_ID);
      const first = libraryGlobalAddress(
        artifacts,
        source,
        CHARSET_DECLARATION,
        CHARSET_BYTES,
        SOURCE_ID,
      );

      // The guard covers the candidate pairs above character ROM. The last
      // bank-0 slot is still legal for the original selection, even though
      // the second half of the CPU array lies beyond the VIC bank.
      expect(guard).toBe(0x2000);
      expect(first).toBe(0x3800);
      expect(first + SLOT_BYTES).toBe(0x4000);
    },
    120_000,
  );
});

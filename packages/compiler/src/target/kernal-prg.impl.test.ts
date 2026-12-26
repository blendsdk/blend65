import { describe, expect, it } from "vitest";
import { C64_RESIDENT_PROFILES } from "../profile/c64-kernal.js";
import { isKernalPrg, isPalKernalPrg } from "./profile.js";

/** What each profile is, written out by hand: KERNAL PRG, and KERNAL PRG with PAL timing. */
const EXPECTED = {
  "c64-pal-prg-kernal-6581": [true, true],
  "c64-pal-prg-kernal-8580": [true, true],
  "c64-ntsc-prg-kernal-6581": [true, false],
  "c64-ntsc-prg-kernal-8580": [true, false],
  "c64-pal-prg-takeover-6581": [false, false],
  "c64-pal-prg-takeover-8580": [false, false],
  "c64-ntsc-prg-takeover-6581": [false, false],
  "c64-ntsc-prg-takeover-8580": [false, false],
  "c64-pal-d64-kernal-6581": [false, false],
} as const;

describe("machine facts that admit optimizations", () => {
  it("should decide for every profile, so a new one must be added here", () => {
    expect(C64_RESIDENT_PROFILES.map(({ id }) => id).sort()).toEqual(Object.keys(EXPECTED).sort());
    expect(
      Object.fromEntries(
        C64_RESIDENT_PROFILES.map((profile) => [
          profile.id,
          [isKernalPrg(profile), isPalKernalPrg(profile)],
        ]),
      ),
    ).toEqual(EXPECTED);
  });

  it.each(["c64-pal-prg-kernal-9999", "c64-pal", ""])("should refuse the unknown id '%s'", (id) => {
    expect(isKernalPrg({ id })).toBe(false);
    expect(isPalKernalPrg({ id })).toBe(false);
  });
});

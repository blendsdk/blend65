import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";

/** Hash the exact published PRG bytes so a payload-only regression cannot pass. */
function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fixture(name: string): Promise<string> {
  return await readFile(new URL(`../rd05/fixtures/${name}`, import.meta.url), "utf8");
}

describe("measured optimizer output identity", () => {
  it("pins the saved size and direct-lowering artifacts byte-for-byte", async () => {
    const source = await fixture("input-saved-caller.blend");
    const size = await buildProfileSource(source, PROFILE, "size");
    expect(size.prg.length - 2, "saved size payload").toBe(701);
    // The optimized baseline is a validated candidate recipe, never the raw
    // canonical reference that bypasses the final-observer gate.
    const decision = (size.costs.decisions as readonly Record<string, unknown>[])[0]!;
    expect(decision.baselineCandidateId).not.toBe("reference");
    const candidates = decision.candidates as readonly Record<string, unknown>[];
    const baseline = candidates.find((candidate) => candidate.id === decision.baselineCandidateId)!;
    expect((baseline.feasibility as Record<string, unknown>).kind).toBe("feasible");
    expect(digest(size.prg), "saved size PRG").toBe(
      "bf0700569e4069a69f2b4e63fe9afcf0bc6403844c6d0e3bf8965abc4b375257",
    );
    const none = await buildProfileSource(source, PROFILE, "none");
    expect(none.prg.length - 2, "saved none payload").toBe(2056);
    expect(digest(none.prg), "saved none PRG").toBe(
      "0bcc0dd25d5d7a6a333007ec38cb3e7afa528e12132ea5b7bade755910f4600f",
    );
  }, 180_000);

  it.each([
    {
      label: "saved",
      sourceFile: "input-saved-caller.blend",
      balancedBytes: 2056,
      balancedSha256: "0bcc0dd25d5d7a6a333007ec38cb3e7afa528e12132ea5b7bade755910f4600f",
      speedBytes: 701,
    },
    {
      label: "acquisition",
      sourceFile: "input-caller.blend",
      balancedBytes: 2303,
      balancedSha256: "f23ca207ae33f3ab98e5ba79535db179ccd1be636ac27912822bf9d6fa3e3714",
      speedBytes: 922,
    },
  ])(
    "keeps the direct fallback and speed output for $label",
    async ({ sourceFile, balancedBytes, balancedSha256, speedBytes }) => {
      const source = await fixture(sourceFile);
      const balanced = await buildProfileSource(source, PROFILE, "balanced");
      expect(balanced.prg.length - 2, "balanced payload").toBe(balancedBytes);
      expect(digest(balanced.prg), "balanced PRG").toBe(balancedSha256);
      const speed = await buildProfileSource(source, PROFILE, "speed");
      expect(speed.prg.length - 2, "speed payload").toBe(speedBytes);
    },
    600_000,
  );

  it("pins the acquisition size artifact byte-for-byte", async () => {
    const source = await fixture("input-caller.blend");
    const size = await buildProfileSource(source, PROFILE, "size");
    expect(size.prg.length - 2, "acquisition size payload").toBe(875);
    expect(digest(size.prg), "acquisition size PRG").toBe(
      "572cd40016e4b681c2396bbf8f5a4e179a6ae8495035315d6c582b4a70b0336c",
    );
  }, 180_000);
});

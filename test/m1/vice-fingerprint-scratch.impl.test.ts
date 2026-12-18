import { afterEach, expect, it, vi } from "vitest";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";
import { fingerprintDirectory } from "./vice-fingerprint-store.mjs";

afterEach(() => vi.unstubAllEnvs());

it.each([undefined, ""])(
  "should create self-contained test fixtures without runtime scratch (%s)",
  async (scratch) => {
    vi.stubEnv("CODEOPS_TMPDIR", scratch);
    expect(await fingerprintFixture()).toMatch(/fingerprint-unit-/u);
  },
);

it("should report persistence unavailable rather than create a shared fallback", async () => {
  const root = await fingerprintFixture();
  vi.stubEnv("CODEOPS_TMPDIR", undefined);
  await expect(fingerprintDirectory(root)).rejects.toThrow("unavailable");
});

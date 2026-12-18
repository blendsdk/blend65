import { buildProject } from "@blend65/compiler";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type * as Inputs from "./vice-fingerprint-inputs.js";
import type * as Store from "./vice-fingerprint-store.mjs";
import { applyGenerationObservation } from "./vice-fingerprint-inputs.js";
import { reportLibraryJourney } from "./vice-fingerprint-journey.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";

vi.mock("./vice-fingerprint-inputs.js", async (original) => {
  const actual = await original<typeof Inputs>();
  return { ...actual, applyGenerationObservation: vi.fn(actual.applyGenerationObservation) };
});
vi.mock("./vice-fingerprint-store.mjs", async (original) => {
  const actual = await original<typeof Store>();
  return {
    ...actual,
    fingerprintDirectory: vi.fn(async () => "/unused-report-directory"),
    loadEnvironmentSalt: vi.fn(async () => Buffer.alloc(32, 1)),
    writeRecord: vi.fn(async () => {}),
  };
});

it.each(["throw", "never"] as const)(
  "should keep the enclosing test green when its reporting finish callback will %s",
  async (failure) => {
    vi.mocked(applyGenerationObservation).mockImplementation(() => {
      if (failure === "throw") throw new Error("report observation unavailable");
      return new Promise<void>(() => {});
    });
    const profile = "c64-pal-prg-kernal-8580";
    await withProfileProject("module Game; function main(): void {}", profile, async (project) => {
      const built = await buildProject({ project, optimization: "none" });
      if (built.kind !== "success") throw new Error("Expected a complete preparation");
      const artifacts = await readProfileArtifacts(built);
      let executed = false;
      await reportLibraryJourney(
        join(built.generation.directory, built.generation.primaryArtifact),
        artifacts,
        profile,
        [false, false],
        async () => {
          executed = true;
        },
      );
      expect(executed).toBe(true);
    });
  },
  60_000,
);

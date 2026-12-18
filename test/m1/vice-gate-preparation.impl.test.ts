import { buildProject } from "@blend65/compiler";
import { afterEach, expect, it, vi } from "vitest";
import { activateViceGate } from "./vice-gate-mode.js";
import type * as Runtime from "./vice-runtime.js";
import type * as Store from "./vice-fingerprint-store.mjs";
import type * as Session from "./vice-fingerprint-session.js";
import { startVice } from "./vice-runtime.js";
import { publishJourney } from "./vice-fingerprint-session.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

vi.mock("./vice-runtime.js", async (original) => {
  const actual = await original<typeof Runtime>();
  return {
    ...actual,
    startVice: vi.fn(async () => {
      throw new Error("original launch failure");
    }),
    viceRuntimeIdentity: vi.fn(async () => ({
      executable: "/ordinary/x64sc",
      executableSha256: "a".repeat(64),
      roms: ["kernal", "basic", "chargen"].map((name) => ({
        name,
        path: `/ordinary/${name}`,
        bytes: 8192,
        sha256: "b".repeat(64),
      })),
    })),
  };
});
vi.mock("./vice-fingerprint-store.mjs", async (original) => ({
  ...(await original<typeof Store>()),
  fingerprintDirectory: vi.fn(async () => "/unused-report-directory"),
  loadEnvironmentSalt: vi.fn(async () => Buffer.alloc(32, 1)),
  writeRecord: vi.fn(async () => {}),
}));
vi.mock("./vice-fingerprint-session.js", async (original) => ({
  ...(await original<typeof Session>()),
  publishJourney: vi.fn(),
}));

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.clearAllMocks();
});

it("should discover successive prepared journeys without launching or inspecting", async () => {
  restore = activateViceGate(true);
  const inspect = vi.fn(async () => {
    throw new Error("inspection must not run");
  });
  const profile = "c64-pal-prg-kernal-8580";
  await withProfileProject("module Game; function main(): void {}", profile, async (project) => {
    const built = await buildProject({ project, optimization: "none" });
    if (built.kind !== "success") throw new Error("Expected complete build");
    const artifacts = await readProfileArtifacts(built);
    for (let i = 0; i < 2; i++) await withLibraryVice(built, artifacts, profile, inspect);
    expect(inspect).not.toHaveBeenCalled();
    expect(startVice).not.toHaveBeenCalled();
    const records = vi.mocked(publishJourney).mock.calls.map(([record]) => record);
    expect(records).toHaveLength(2);
    expect(new Set(records.map((record) => record.journey)).size).toBe(2);
    expect(
      records.every(
        (record) =>
          record.phase === "prepare" &&
          record.execution === "not-run" &&
          record.outcome === "unknown",
      ),
    ).toBe(true);
    // This test imports mock/host capabilities and therefore cannot be reused.
    expect(records.every((record) => record.eligibility === "ineligible")).toBe(true);
  });
});

it("should preserve a normal withLibraryVice launch failure", async () => {
  restore = activateViceGate(false);
  const profile = "c64-pal-prg-kernal-8580";
  await withProfileProject("module Game; function main(): void {}", profile, async (project) => {
    const built = await buildProject({ project, optimization: "none" });
    if (built.kind !== "success") throw new Error("Expected complete build");
    const artifacts = await readProfileArtifacts(built);
    await expect(withLibraryVice(built, artifacts, profile, async () => {})).rejects.toThrow(
      "original launch failure",
    );
    expect(startVice).toHaveBeenCalledOnce();
  });
});

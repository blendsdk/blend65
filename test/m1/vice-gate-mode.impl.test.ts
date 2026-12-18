import { afterEach, expect, it, vi } from "vitest";
import { activateViceGate, isVicePreparation, runJourneyInspection } from "./vice-gate-mode.js";

afterEach(() => vi.unstubAllEnvs());

it("should ignore the preparation environment flag outside the new entry point", async () => {
  vi.stubEnv("VICE_PREPARE_ONLY", "1");
  expect(isVicePreparation()).toBe(false);
  const inspect = vi.fn(async () => {});
  await runJourneyInspection(inspect);
  expect(inspect).toHaveBeenCalledOnce();
});

it("should return without invoking inspection only in explicitly activated preparation", async () => {
  const restore = activateViceGate(true);
  const inspect = vi.fn(async () => {
    throw new Error("must not execute");
  });
  try {
    await runJourneyInspection(inspect);
  } finally {
    restore();
  }
  expect(inspect).not.toHaveBeenCalled();
});

it("should preserve normal inspection failures", async () => {
  const failure = new Error("original");
  await expect(
    runJourneyInspection(async () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
});

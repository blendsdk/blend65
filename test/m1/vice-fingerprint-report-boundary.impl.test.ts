import { expect, it, vi } from "vitest";
import type * as Store from "./vice-fingerprint-store.mjs";
import { newJourneyRecord, publishJourney } from "./vice-fingerprint-session.js";
import { writeRecord } from "./vice-fingerprint-store.mjs";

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
  "should not expose a storage promise to a timed test when the writer will %s",
  (failure) => {
    vi.mocked(writeRecord).mockImplementation(() => {
      if (failure === "throw") throw new Error("storage unavailable");
      return new Promise<void>(() => {});
    });
    expect(publishJourney(newJourneyRecord("passing test"))).toBeUndefined();
  },
);

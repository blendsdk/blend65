import { expect, it, vi } from "vitest";
import type * as Store from "./vice-fingerprint-store.mjs";
import {
  boundedReport,
  createDeferredReporter,
  guardReport,
} from "./vice-fingerprint-persistence.js";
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

it("should never return a storage promise to a timed test or finish hook", () => {
  vi.mocked(writeRecord).mockImplementation(() => new Promise<void>(() => {}));
  expect(publishJourney(newJourneyRecord("passing test"))).toBeUndefined();
});

it("should preserve a passing result when persistence throws", async () => {
  const writer = vi.fn(() => {
    throw new Error("storage unavailable");
  });
  const reports = createDeferredReporter(writer);
  expect(reports.publish(newJourneyRecord("passing test"))).toBeUndefined();
  await reports.flush(20);
  expect(writer).toHaveBeenCalledOnce();
});

it("should bound flush time when persistence never settles", async () => {
  const reports = createDeferredReporter(() => new Promise<void>(() => {}));
  const started = performance.now();
  reports.publish(newJourneyRecord("passing test"));
  await reports.flush(20);
  expect(performance.now() - started).toBeLessThan(500);
});

it("should guard thrown and never-settling reporting callbacks without awaiting them", () => {
  expect(() =>
    guardReport(() => {
      throw new Error("observation failed");
    }),
  ).not.toThrow();
  expect(guardReport(() => new Promise<void>(() => {}))).toBeUndefined();
});

it("should bound optional artifact capture when its read operation never settles", async () => {
  const started = performance.now();
  expect(await boundedReport(() => new Promise<Uint8Array>(() => {}), 20)).toBeUndefined();
  expect(performance.now() - started).toBeLessThan(500);
});

it("should preserve the final outcome when an earlier snapshot is still being written", async () => {
  let release: (() => void) | undefined;
  const outcomes: string[] = [];
  const reports = createDeferredReporter(async (record) => {
    outcomes.push(record.outcome);
    if (outcomes.length === 1)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
  });
  const record = newJourneyRecord("same journey");
  reports.publish(record);
  await new Promise<void>((resolve) => setImmediate(resolve));
  record.outcome = "pass";
  reports.publish(record);
  release?.();
  await reports.flush(100);
  expect(outcomes).toEqual(["unknown", "pass"]);
});

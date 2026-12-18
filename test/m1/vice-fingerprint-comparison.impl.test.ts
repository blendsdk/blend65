import { expect, it } from "vitest";
import { explainNonReusable } from "./vice-fingerprint-comparison.mjs";
import { monitorFingerprint } from "./vice-fingerprint-monitor.js";
import { fingerprint, summarize } from "./vice-fingerprint-store.mjs";
import { newJourneyRecord } from "./vice-fingerprint-session.js";

/** Represent one passing lifecycle without launching an emulator. */
function record(run: string, start: number, method: string, args: unknown[]) {
  const monitor = monitorFingerprint();
  monitor.record(method, args);
  const captured = monitor.finish();
  const components = { monitorInputs: captured.all, ...captured.methods };
  return {
    ...newJourneyRecord("same journey"),
    run,
    startedAt: start,
    eligibility: "eligible",
    reason: "",
    outcome: "pass",
    components,
    fingerprint: fingerprint(components),
  };
}

it("should keep different emulator feedback bytes unmatched and report the reason", () => {
  const first = record("first", 1, "writeMemory", [0xc200, Uint8Array.of(0xff)]);
  const second = record("second", 2, "writeMemory", [0xc200, Uint8Array.of(0xfe)]);
  expect(summarize([first, second]).identical).toBe(0);
  expect(explainNonReusable([first, second])).toEqual([
    {
      journey: "same journey",
      reason: "different emulator input bytes (writeMemory payload)",
    },
  ]);
  // Explaining the mismatch must not normalize or mutate either captured value.
  expect(first.fingerprint).not.toBe(second.fingerprint);
});

it("should retain different checkpoints instead of treating them as timing noise", () => {
  const first = record("first", 1, "setExecuteCheckpoint", [0x1234]);
  const second = record("second", 2, "setExecuteCheckpoint", [0x1235]);
  expect(explainNonReusable([first, second])[0]?.reason).toBe(
    "different emulator checkpoint addresses (setExecuteCheckpoint)",
  );
});

it("should report no mismatch for identical requests across independent runs", () => {
  const first = record("first", 1, "writeMemory", [0xc200, Uint8Array.of(7)]);
  const second = record("second", 2, "writeMemory", [0xc200, Uint8Array.of(7)]);
  expect(summarize([first, second]).identical).toBe(1);
  expect(explainNonReusable([first, second])).toEqual([]);
});

it("should explain missing passing evidence and existing ineligibility honestly", () => {
  const only = record("only", 1, "resume", []);
  expect(explainNonReusable([only])[0]?.reason).toBe("no previous passing journey");
  const excluded = {
    ...only,
    eligibility: "ineligible",
    fingerprint: null,
    reason: "timing/interrupt-sensitive journey",
  };
  expect(explainNonReusable([excluded])[0]?.reason).toBe("timing/interrupt-sensitive journey");
});

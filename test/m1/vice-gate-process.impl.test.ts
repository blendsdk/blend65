import { afterEach, expect, it, vi } from "vitest";
import { activateViceGate } from "./vice-gate-mode.js";
import { guardPreparationProcess } from "./vice-gate-process.js";
import { publishJourney } from "./vice-fingerprint-session.js";
import type * as Session from "./vice-fingerprint-session.js";
import { startVice } from "./vice-runtime.js";
import { startGdbVice } from "../rd05/gdb-vice-fixture.js";

vi.mock("./vice-fingerprint-session.js", async (original) => ({
  ...(await original<typeof Session>()),
  publishJourney: vi.fn(),
}));
afterEach(() => vi.clearAllMocks());

it.each(["x64sc", "/usr/bin/x64sc", "gdb", "bash", process.execPath])(
  "should refuse and record unowned preparation subprocess %s",
  (command) => {
    const restore = activateViceGate(true);
    try {
      expect(() => guardPreparationProcess(command, false)).toThrow("direct subprocess");
      expect(vi.mocked(publishJourney).mock.calls[0]?.[0].eligibility).toBe("not-fingerprinted");
    } finally {
      restore();
    }
  },
);

it("should allow only direct assembler preparation and leave normal launch policy unchanged", () => {
  const restore = activateViceGate(true);
  try {
    expect(() => guardPreparationProcess("acme", false)).not.toThrow();
    expect(() => guardPreparationProcess("/usr/bin/acme", false)).not.toThrow();
    expect(() => guardPreparationProcess("acme", true)).toThrow();
  } finally {
    restore();
  }
  expect(() => guardPreparationProcess("x64sc", false)).not.toThrow();
});

it("should record direct monitor and debugger launches without starting either in preparation", async () => {
  const restore = activateViceGate(true);
  try {
    expect(await startVice("/unused/program.prg")).toMatchObject({ kind: "unknown" });
    await expect(
      startGdbVice(
        "/unused/program.prg",
        "c64-pal-prg-kernal-8580",
        {
          injection: "/unused/injection",
          script: "/unused/script",
          log: "/unused/log",
        },
        false,
      ),
    ).rejects.toThrow("not fingerprinted");
    const records = vi.mocked(publishJourney).mock.calls.map(([record]) => record);
    expect(records).toHaveLength(2);
    expect(
      records.every(
        (record) =>
          record.eligibility === "not-fingerprinted" &&
          record.execution === "not-run" &&
          record.outcome === "unknown",
      ),
    ).toBe(true);
  } finally {
    restore();
  }
});

it("should preserve normal launch argument validation with the new setup inactive", async () => {
  await expect(startVice("/unused/program.prg", 0)).rejects.toThrow(RangeError);
});

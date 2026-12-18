import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";
import { gateStateName, readFileState, writeGateJson } from "./vice-gate-store.mjs";
import { updateFileState } from "./vice-gate-selection.mjs";

it("should ignore corrupt state and retain only reporter-qualified full passes", async () => {
  const root = await fingerprintFixture();
  const file = "test/example.spec.test.ts";
  await writeFile(join(root, gateStateName(file)), "{");
  expect(await readFileState(root, file)).toBeNull();
  const run = {
    version: 2,
    closure: "d".repeat(64),
    fileKey: "e".repeat(64),
    compiler: { version: 1, complete: true, calls: [], digest: "f".repeat(64), reasons: [] },
    file,
    run: "live",
    date: new Date().toISOString(),
    mode: "execute",
    fileOutcome: "pass",
    complete: true,
    tests: [{ id: "test1", outcome: "pass" }],
    journeys: [
      {
        id: "one",
        testId: "test1",
        prelaunch: "a".repeat(64),
        runtime: "b".repeat(64),
        eligibility: "eligible",
        reason: "",
        execution: "completed",
      },
    ],
  };
  await writeGateJson(root, gateStateName(file), updateFileState(null, run));
  expect((await readFileState(root, file))?.lastPass?.run).toBe("live");
  await writeGateJson(
    root,
    gateStateName(file),
    updateFileState(await readFileState(root, file), {
      ...run,
      run: "failed",
      fileOutcome: "fail",
    }),
  );
  const saved = await readFileState(root, file);
  expect(saved?.lastPass?.run).toBe("live");
  expect(saved?.lastAttempt?.run).toBe("failed");
  await expect(writeGateJson(root, "../escape", {})).rejects.toThrow();
});

import { writeFile, symlink, lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  fingerprintDirectory,
  readRecords,
  safePath,
  validRecord,
  writeRecord,
} from "./vice-fingerprint-store.mjs";
import { directJourneyRecord, newJourneyRecord } from "./vice-fingerprint-session.js";
import { fingerprintFixture as fixture } from "./vice-fingerprint-test-fixture.js";
import { journeyDependencies } from "./vice-fingerprint-dependencies.js";

it("should atomically store strict records and ignore corrupt, oversized and symlink records", async () => {
  const root = await fixture();
  const directory = await fingerprintDirectory(root, join(root, "codeops/tmp"));
  expect((await lstat(directory)).mode & 0o077).toBe(0);
  const record = newJourneyRecord("unit");
  await writeRecord(directory, record);
  expect(await readRecords(directory)).toEqual([record]);
  await writeRecord(directory, { ...record, outcome: "fail" });
  await writeFile(join(directory, "record-corrupt.json"), "{");
  await writeFile(join(directory, "record-oversize.json"), " ".repeat(70_000));
  await writeFile(
    join(directory, "record-schema.json"),
    JSON.stringify({ ...record, version: 99 }),
  );
  await symlink(join(directory, `record-${record.id}.json`), join(directory, "record-link.json"));
  expect(await readRecords(directory)).toEqual([{ ...record, outcome: "fail" }]);
  expect(validRecord({ ...record, extra: true })).toBe(false);
  expect(validRecord({ ...record, milliseconds: -1 })).toBe(false);
  expect(validRecord({ ...record, run: "../escape" })).toBe(false);
  expect(validRecord({ ...record, components: { evidence: "not-a-hash" } })).toBe(false);
  await expect(writeRecord(directory, { ...record, id: "../escape" })).rejects.toThrow();
});

it("should reject protected paths, aliases and scratch outside the worktree without reading them", async () => {
  const root = await fixture();
  await expect(safePath(join(root, ".unread"), true)).rejects.toThrow();
  await expect(safePath(join(root, "secret.key"), true)).rejects.toThrow();
  await symlink(root, join(root, "alias"));
  await expect(safePath(join(root, "alias"), true)).rejects.toThrow();
  await expect(fingerprintDirectory(root, "/tmp")).rejects.toThrow();
});

it("should mark the interrupt-sensitive direct-launch journey ineligible", () => {
  const sensitive = directJourneyRecord(
    "at inspect (/repo/test/rd04/word-bitmap-stride.spec.test.ts:234:12)",
  );
  expect(sensitive.eligibility).toBe("ineligible");
  expect(sensitive.reason).toBe("timing/interrupt-sensitive journey");
  expect(sensitive.fingerprint).toBeNull();
  expect(sensitive.outcome).toBe("unknown");
  expect(directJourneyRecord("").eligibility).toBe("not-fingerprinted");
});

it("should not substitute TypeScript for an existing symlinked JavaScript helper", async () => {
  const root = await fixture();
  await mkdir(join(root, "test"));
  await writeFile(join(root, "test/setup-matchers.ts"), "");
  await writeFile(join(root, "test/journey.ts"), 'import "./helper.js";');
  await writeFile(join(root, "test/helper.ts"), "export const wrong = 1;");
  await writeFile(join(root, "test/real.js"), "export const actual = 2;");
  await symlink(join(root, "test/real.js"), join(root, "test/helper.js"));
  expect(journeyDependencies(root, join(root, "test/journey.ts")).reasons).toContain(
    "unresolved module",
  );
});

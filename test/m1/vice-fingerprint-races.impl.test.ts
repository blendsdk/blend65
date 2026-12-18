import type * as SyncFs from "node:fs";
import type * as AsyncFs from "node:fs/promises";
import * as sync from "node:fs";
import * as asyncFs from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readFingerprintInput, readRecords, writeRecord } from "./vice-fingerprint-store.mjs";
import { fingerprintInput, journeyDependencies } from "./vice-fingerprint-dependencies.js";
import { newJourneyRecord } from "./vice-fingerprint-session.js";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof SyncFs>();
  return { ...actual, openSync: vi.fn(actual.openSync), lstatSync: vi.fn(actual.lstatSync) };
});
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof AsyncFs>();
  return { ...actual, open: vi.fn(actual.open), lstat: vi.fn(actual.lstat) };
});

it.each(["symlink", "regular"] as const)(
  "should ignore a record replaced with a %s between its path check and open",
  async (replacement) => {
    const root = await fingerprintFixture();
    const record = newJourneyRecord("original");
    const forged = { ...record, journey: "replacement" };
    await writeRecord(root, record);
    const path = join(root, `record-${record.id}.json`);
    const other = join(root, "replacement.json");
    await asyncFs.writeFile(other, JSON.stringify(forged));
    const actual = await vi.importActual<typeof AsyncFs>("node:fs/promises");
    let replaced = false;
    vi.mocked(asyncFs.open).mockImplementation(async (...args) => {
      if (!replaced && String(args[0]).endsWith(`/record-${record.id}.json`)) {
        replaced = true;
        await actual.unlink(path);
        if (replacement === "symlink") await actual.symlink(other, path);
        else await actual.rename(other, path);
      }
      return actual.open(...args);
    });
    try {
      expect(await readRecords(root)).toEqual([]);
    } finally {
      vi.mocked(asyncFs.open).mockImplementation(actual.open);
    }
    expect(replaced).toBe(true);
  },
);

it("should keep reads anchored when an ancestor is replaced after its check", async () => {
  const root = await fingerprintFixture();
  const parent = join(root, "parent");
  const moved = join(root, "moved-parent");
  const other = join(root, "other");
  await asyncFs.mkdir(parent);
  await asyncFs.mkdir(other);
  const path = join(parent, "input.bin");
  await asyncFs.writeFile(path, "original trusted input");
  await asyncFs.writeFile(join(other, "input.bin"), "redirected input");
  const actual = await vi.importActual<typeof AsyncFs>("node:fs/promises");
  let absoluteChecks = 0;
  let replaced = false;
  vi.mocked(asyncFs.lstat).mockImplementation(async (...args) => {
    const name = String(args[0]);
    if (name === path) absoluteChecks += 1;
    const pinnedLeaf = name.startsWith("/proc/self/fd/") && name.endsWith("/input.bin");
    if (!replaced && ((name === path && absoluteChecks === 2) || pinnedLeaf)) {
      replaced = true;
      await actual.rename(parent, moved);
      await actual.symlink(other, parent);
    }
    return actual.lstat(...args);
  });
  let bytes: Uint8Array;
  try {
    bytes = await readFingerprintInput(path, 1024);
  } finally {
    vi.mocked(asyncFs.lstat).mockImplementation(actual.lstat);
  }
  expect(replaced).toBe(true);
  expect(Buffer.from(bytes).toString("utf8")).toBe("original trusted input");
});

it("should refuse an ancestor replaced with a symlink before its descriptor is opened", async () => {
  const root = await fingerprintFixture();
  const parent = join(root, "parent");
  const other = join(root, "other");
  await asyncFs.mkdir(parent);
  await asyncFs.mkdir(other);
  await asyncFs.writeFile(join(parent, "input.bin"), "original");
  await asyncFs.writeFile(join(other, "input.bin"), "redirected");
  const actual = await vi.importActual<typeof AsyncFs>("node:fs/promises");
  let replaced = false;
  vi.mocked(asyncFs.open).mockImplementation(async (...args) => {
    if (!replaced && String(args[0]).endsWith("/parent")) {
      replaced = true;
      await actual.rename(parent, join(root, "moved"));
      await actual.symlink(other, parent);
    }
    return actual.open(...args);
  });
  try {
    await expect(readFingerprintInput(join(parent, "input.bin"), 1024)).rejects.toThrow();
  } finally {
    vi.mocked(asyncFs.open).mockImplementation(actual.open);
  }
  expect(replaced).toBe(true);
});

it("should not capture redirected helper bytes after an ancestor replacement", async () => {
  const root = await fingerprintFixture();
  const parent = join(root, "test");
  const other = join(root, "other");
  await asyncFs.mkdir(parent);
  await asyncFs.mkdir(other);
  await asyncFs.writeFile(join(parent, "setup-matchers.ts"), "");
  const path = join(parent, "journey.ts");
  const redirected = "export const redirected = 2;";
  await asyncFs.writeFile(path, "export const original = 1;");
  await asyncFs.writeFile(join(other, "journey.ts"), redirected);
  const actual = await vi.importActual<typeof SyncFs>("node:fs");
  let replaced = false;
  vi.mocked(sync.lstatSync).mockImplementation((...args) => {
    const name = String(args[0]);
    if (!replaced && name.startsWith("/proc/self/fd/") && name.endsWith("/journey.ts")) {
      replaced = true;
      actual.renameSync(parent, join(root, "moved"));
      actual.symlinkSync(other, parent);
    }
    return actual.lstatSync(...args);
  });
  let result: ReturnType<typeof journeyDependencies>;
  try {
    result = journeyDependencies(root, path);
  } finally {
    vi.mocked(sync.lstatSync).mockImplementation(actual.lstatSync);
  }
  expect(replaced).toBe(true);
  expect(result.inputs.find((entry) => entry.name === "test/journey.ts")?.sha256).not.toBe(
    fingerprintInput("test/journey.ts", redirected).sha256,
  );
});

it.each(["symlink", "regular"] as const)(
  "should refuse a helper swapped to a %s immediately before opening",
  async (replacement) => {
    const root = await fingerprintFixture();
    await asyncFs.mkdir(join(root, "test"));
    await asyncFs.writeFile(join(root, "test/setup-matchers.ts"), "");
    const path = join(root, "test/journey.ts");
    const other = join(root, "test/replacement.ts");
    await asyncFs.writeFile(path, "export const original = 1;");
    await asyncFs.writeFile(other, "export const alteredx = 2;");
    const actual = await vi.importActual<typeof SyncFs>("node:fs");
    let replaced = false;
    const swap = () => {
      if (replaced) return;
      replaced = true;
      actual.unlinkSync(path);
      if (replacement === "symlink") actual.symlinkSync(other, path);
      else actual.renameSync(other, path);
    };
    // The old reader opened internally via readFileSync; the guarded reader opens
    // explicitly. Inject at either entry so the same race witnesses both versions.
    const oldRead = vi.spyOn(sync, "readFileSync");
    oldRead.mockImplementationOnce((...args) => {
      swap();
      return actual.readFileSync(...args);
    });
    vi.mocked(sync.openSync).mockImplementation((...args) => {
      if (String(args[0]).endsWith("/journey.ts")) swap();
      return actual.openSync(...args);
    });
    const result = journeyDependencies(root, path);
    oldRead.mockRestore();
    vi.mocked(sync.openSync).mockImplementation(actual.openSync);
    expect(replaced).toBe(true);
    expect(result.reasons).toContain("unreadable or protected dependency");
    expect(result.inputs.map((input) => input.name)).not.toContain("test/journey.ts");
  },
);

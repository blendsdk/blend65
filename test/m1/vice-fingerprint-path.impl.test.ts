import { randomInt } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { normalizeCapturedPath } from "./vice-fingerprint-path.js";
import { captureEnvironment } from "./vice-fingerprint-environment.mjs";
import { environmentIdentity } from "./vice-fingerprint-environment-policy.mjs";
import { fingerprint } from "./vice-fingerprint-store.mjs";

const owned: string[] = [];

/** Create only this test's ordinary directory in the exact Yarn temporary-name form. */
async function shim() {
  const path = join(tmpdir(), `yarn--${Date.now()}-0.${randomInt(1_000_000_000)}`);
  await mkdir(path, { mode: 0o700 });
  owned.push(path);
  return path;
}

afterEach(async () => {
  for (const path of owned.splice(0)) await rm(path, { recursive: true, force: true });
});

/** Exercise the real variable capture, not merely a string-replacement helper. */
async function digest(path: string) {
  return captureEnvironment({ PATH: path }, Buffer.alloc(32, 9), await normalizeCapturedPath(path))
    .fingerprint;
}

it("should give different empty Yarn invocation directories the same digest at the same position", async () => {
  const a = await shim();
  const b = await shim();
  expect((await digest(`/usr/bin:${a}:/bin`)) === (await digest(`/usr/bin:${b}:/bin`))).toBe(true);
});

it.each(["x64sc", "x64sc.exe"])("should retain a shim directory containing %s", async (name) => {
  const a = await shim();
  const b = await shim();
  await writeFile(join(a, name), "synthetic executable", { mode: 0o700 });
  expect((await normalizeCapturedPath(a)).entries).toBeUndefined();
  expect((await digest(a)) === (await digest(b))).toBe(false);
});

it("should retain every other PATH change, including entry order and empty entries", async () => {
  const a = await shim();
  const b = await shim();
  expect((await digest(`/usr/bin:${a}`)) === (await digest(`/other/bin:${b}`))).toBe(false);
  expect((await digest(`/usr/bin:${a}`)) === (await digest(`${b}:/usr/bin`))).toBe(false);
  expect((await digest(`:${a}::`)) === (await digest(`${b}::`))).toBe(false);
});

it("should not normalize malformed names, non-directories or a literal placeholder", async () => {
  for (const name of ["yarn--bad-0.1", "yarn--123-1", "other--123-0.1"]) {
    const path = join(tmpdir(), name);
    expect((await normalizeCapturedPath(path)).entries).toBeUndefined();
  }
  const directory = await shim();
  const file = await shim();
  await rm(file, { recursive: true });
  await writeFile(file, "not a directory");
  expect((await normalizeCapturedPath(file)).entries).toBeUndefined();
  expect((await digest(directory)) === (await digest("<yarn-invocation-shims>"))).toBe(false);
});

it("should preserve raw diagnostics while comparing only the proved shim-normalized PATH", async () => {
  const a = await shim();
  const b = await shim();
  const salt = Buffer.alloc(32, 8);
  const first = captureEnvironment({ PATH: a }, salt, await normalizeCapturedPath(a)).diagnostics;
  const second = captureEnvironment({ PATH: b }, salt, await normalizeCapturedPath(b)).diagnostics;
  if (!first || !second) throw new Error("Expected complete diagnostics");
  expect(first.variables.PATH === second.variables.PATH).toBe(false);
  expect(JSON.stringify(first).includes(a)).toBe(false);
  expect(fingerprint(environmentIdentity(first)) === fingerprint(environmentIdentity(second))).toBe(
    true,
  );
  const stale = captureEnvironment(
    { PATH: `/different:${b}` },
    salt,
    await normalizeCapturedPath(a),
  );
  expect(stale.diagnostics && Object.hasOwn(stale.diagnostics.normalized, "PATH")).toBe(false);
});

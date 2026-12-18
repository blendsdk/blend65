import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { journeyDependencies } from "./vice-fingerprint-dependencies.js";
import { journeyEnvironment as captureEnvironment } from "./vice-fingerprint-session.js";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";

/** Use a test-local salt so these pure capture tests require no runtime scratch. */
function journeyEnvironment(environment: NodeJS.ProcessEnv) {
  return captureEnvironment(environment, Buffer.alloc(32, 7));
}

it.each([
  'import { env } from "node:process"; export const input = env.X;',
  'import * as host from "node:process"; export const input = host.env.X;',
  'export const input = process["env"].X;',
  "const host = process; export const input = host.env.X;",
  'export const input = globalThis["process"]["env"].X;',
  'export const input = globalThis["pro" + "cess"]["env"].X;',
])("should make unsupported host access ineligible: %s", async (source) => {
  const root = await fingerprintFixture();
  await mkdir(join(root, "test"));
  await writeFile(join(root, "test/setup-matchers.ts"), "");
  const path = join(root, "test/journey.ts");
  await writeFile(path, source);
  expect(journeyDependencies(root, path).reasons).toContain("uncaptured mutable host input");
});

it("should capture inherited loader settings and unknown variables without publishing their values", () => {
  const first = journeyEnvironment({ LD_LIBRARY_PATH: "/loader/first", OTHER_INPUT: "first" });
  const second = journeyEnvironment({ LD_LIBRARY_PATH: "/loader/second", OTHER_INPUT: "first" });
  const third = journeyEnvironment({ LD_LIBRARY_PATH: "/loader/first", OTHER_INPUT: "second" });
  expect(first).not.toEqual(second);
  expect(first).not.toEqual(third);
  expect(JSON.stringify(first)).not.toContain("/loader/first");
  expect(journeyEnvironment({ X: "" })).not.toEqual(journeyEnvironment({}));
});

it("should ignore only documented report and runner bookkeeping variables", () => {
  const first = journeyEnvironment({
    VICE_FINGERPRINT_RUN_ID: "first",
    CODEOPS_TMPDIR: "/report/one",
    VITEST_POOL_ID: "1",
    VITEST_WORKER_ID: "1",
  });
  const second = journeyEnvironment({
    VICE_FINGERPRINT_RUN_ID: "second",
    CODEOPS_TMPDIR: "/report/two",
    VITEST_POOL_ID: "2",
    VITEST_WORKER_ID: "2",
  });
  expect(first.fingerprint === second.fingerprint).toBe(true);
  expect(JSON.stringify(first.diagnostics) === JSON.stringify(second.diagnostics)).toBe(false);
});

it("should declare runtime closure unproved when environment capture fails", () => {
  const environment = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("unavailable");
      },
    },
  );
  expect(journeyEnvironment(environment)).toEqual({
    fingerprint: null,
    reason: "runtime environment not closed",
    diagnostics: null,
  });
});

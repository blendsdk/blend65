import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { journeyDependencies } from "./vice-fingerprint-dependencies.js";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";

it.each([
  "export const input = new Date().getTime();",
  "export const input = Date.now();",
  "export const input = performance.now();",
  'export const input = Math["random"]();',
  "export const input = crypto.randomUUID();",
  "export const input = crypto.getRandomValues(new Uint8Array(4));",
  "export const input = process.hrtime();",
  "const Clock = Date; export const input = new Clock().getTime();",
  "const { now: clock } = Date; export const input = clock();",
  'const clock = performance; export const input = clock["now"]();',
  'const random = Math["random"]; export const input = random();',
  "const { randomUUID: random } = crypto; export const input = random();",
  'const rng = crypto; export const input = rng["getRandomValues"](new Uint8Array(4));',
  'const host = process; export const input = host["hrtime"]();',
  'export const input = Math["ran" + "dom"]();',
  'import { performance as timer } from "node:perf_hooks"; export const input = timer.now();',
  'import { randomUUID as random } from "node:crypto"; export const input = random();',
])("should make clock or random observation capability ineligible: %s", async (source) => {
  const root = await fingerprintFixture();
  await mkdir(join(root, "test"));
  await writeFile(join(root, "test/setup-matchers.ts"), "");
  const path = join(root, "test/journey.ts");
  await writeFile(path, source);
  const reasons = journeyDependencies(root, path).reasons;
  expect(
    reasons.some((reason) =>
      ["uncaptured clock or random input", "uncaptured mutable host input"].includes(reason),
    ),
  ).toBe(true);
});

it("should reject a clock capability introduced by a transitive observation helper", async () => {
  const root = await fingerprintFixture();
  await mkdir(join(root, "test"));
  await writeFile(join(root, "test/setup-matchers.ts"), "");
  const path = join(root, "test/journey.ts");
  await writeFile(path, 'export { sampled } from "./clock.js";');
  await writeFile(
    join(root, "test/clock.ts"),
    "const Clock = Date; export const sampled = new Clock().getTime();",
  );
  expect(journeyDependencies(root, path).reasons).toContain("uncaptured clock or random input");
});

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { canonical, fingerprint, summarize } from "./vice-fingerprint-store.mjs";
import { journeyDependencies } from "./vice-fingerprint-dependencies.js";
import { newJourneyRecord } from "./vice-fingerprint-session.js";
import { fingerprintFixture as fixture } from "./vice-fingerprint-test-fixture.js";

/** Independent representative input inventory for the mutation table. */
function inputs() {
  return {
    artifacts: {
      prg: { name: "program.prg", bytes: Uint8Array.of(1, 2) },
      labels: { name: ".labels", bytes: "entry=$1234" },
      debug: { name: ".debug.json", bytes: '{"entry":4660}' },
      memory: { name: ".memory.json", bytes: '{"start":4096}' },
      disk: { name: "data.d64", bytes: Uint8Array.of(3) },
    },
    dependencies: { test: "test bytes", helper: "helper bytes", reexport: "export bytes" },
    externalData: { name: "sample.bin", bytes: Uint8Array.of(4) },
    runtime: { executable: "vice-hash", rom: "rom-hash" },
    launch: { profile: "pal-6581", model: "c64", cycles: 100, joysticks: [false, true] },
    environment: { TZ: undefined as string | undefined },
    implementationVersion: 1,
    schema: 1,
    requests: [
      ["setExecuteCheckpoint", [4660]],
      ["writeMemory", [49152, [1]]],
    ],
  };
}

it.each([
  [
    "PRG bytes",
    (v: ReturnType<typeof inputs>) => {
      v.artifacts.prg.bytes[0] = 9;
    },
  ],
  [
    "logical artifact name",
    (v: ReturnType<typeof inputs>) => {
      v.artifacts.prg.name = "other.prg";
    },
  ],
  [
    "labels",
    (v: ReturnType<typeof inputs>) => {
      v.artifacts.labels.bytes += "other=$2345";
    },
  ],
  [
    "debug",
    (v: ReturnType<typeof inputs>) => {
      v.artifacts.debug.bytes += " ";
    },
  ],
  [
    "memory",
    (v: ReturnType<typeof inputs>) => {
      v.artifacts.memory.bytes += " ";
    },
  ],
  [
    "disk",
    (v: ReturnType<typeof inputs>) => {
      v.artifacts.disk.bytes[0] = 8;
    },
  ],
  [
    "test code",
    (v: ReturnType<typeof inputs>) => {
      v.dependencies.test += "changed";
    },
  ],
  [
    "helper code",
    (v: ReturnType<typeof inputs>) => {
      v.dependencies.helper += "changed";
    },
  ],
  [
    "re-export",
    (v: ReturnType<typeof inputs>) => {
      v.dependencies.reexport += "changed";
    },
  ],
  [
    "external data",
    (v: ReturnType<typeof inputs>) => {
      v.externalData.bytes[0] = 8;
    },
  ],
  [
    "executable",
    (v: ReturnType<typeof inputs>) => {
      v.runtime.executable += "changed";
    },
  ],
  [
    "ROM",
    (v: ReturnType<typeof inputs>) => {
      v.runtime.rom += "changed";
    },
  ],
  [
    "profile",
    (v: ReturnType<typeof inputs>) => {
      v.launch.profile = "ntsc-8580";
    },
  ],
  [
    "model",
    (v: ReturnType<typeof inputs>) => {
      v.launch.model = "ntsc";
    },
  ],
  [
    "cycle limit",
    (v: ReturnType<typeof inputs>) => {
      v.launch.cycles++;
    },
  ],
  [
    "joystick",
    (v: ReturnType<typeof inputs>) => {
      v.launch.joysticks[0] = true;
    },
  ],
  [
    "unset vs empty",
    (v: ReturnType<typeof inputs>) => {
      v.environment.TZ = "";
    },
  ],
  [
    "schema",
    (v: ReturnType<typeof inputs>) => {
      v.schema++;
    },
  ],
  [
    "implementation",
    (v: ReturnType<typeof inputs>) => {
      v.implementationVersion++;
    },
  ],
  [
    "checkpoint address",
    (v: ReturnType<typeof inputs>) => {
      v.requests[0] = ["setExecuteCheckpoint", [4661]];
    },
  ],
  [
    "monitor write",
    (v: ReturnType<typeof inputs>) => {
      v.requests[1] = ["writeMemory", [49152, [2]]];
    },
  ],
] as const)("should change the fingerprint when %s changes", (_name, mutate) => {
  const value = inputs();
  const original = fingerprint(value);
  mutate(value);
  expect(fingerprint(value)).not.toBe(original);
});

it("should ignore object key ordering but retain array order and value types", () => {
  expect(fingerprint({ a: 1, b: 2 })).toBe(fingerprint({ b: 2, a: 1 }));
  expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
  expect(fingerprint(undefined)).not.toBe(fingerprint(""));
  expect(fingerprint("1")).not.toBe(fingerprint(1));
  expect(() => canonical(Infinity)).toThrow();
});

it("should resolve additions, removals, re-exports and literal dynamic imports", async () => {
  const root = await fixture();
  await mkdir(join(root, "test"));
  await writeFile(join(root, "test/setup-matchers.ts"), "");
  const test = join(root, "test/journey.ts");
  await writeFile(test, 'export { x } from "./barrel.js";');
  await writeFile(join(root, "test/barrel.ts"), 'export { x } from "./helper.js";');
  await writeFile(join(root, "test/helper.ts"), "export const x = 1;");
  const before = journeyDependencies(root, test);
  expect(before.reasons).toEqual([]);
  expect(before.inputs.map((v) => v.name)).toContain("test/helper.ts");
  await writeFile(join(root, "test/helper.ts"), "export const x = 2;");
  expect(fingerprint(journeyDependencies(root, test).inputs)).not.toBe(fingerprint(before.inputs));
  const previous = fingerprint(journeyDependencies(root, test).inputs);
  await writeFile(join(root, "test/extra.ts"), "export const y = 3;");
  await writeFile(test, 'export { x } from "./barrel.js"; void import("./extra.js");');
  expect(journeyDependencies(root, test).reasons).toEqual([]);
  expect(fingerprint(journeyDependencies(root, test).inputs)).not.toBe(previous);
  await writeFile(test, "");
  expect(journeyDependencies(root, test).inputs).toHaveLength(2);
});

it("should refuse unresolved modules, computed imports and dynamic external reads", async () => {
  const root = await fixture();
  await mkdir(join(root, "test"));
  await writeFile(join(root, "test/setup-matchers.ts"), "");
  const test = join(root, "test/journey.ts");
  await writeFile(test, 'import "./missing.js"; void import(variable); readFile(variable);');
  expect(journeyDependencies(root, test).reasons).toEqual([
    "computed module dependency",
    "uncaptured external data",
    "unresolved module",
  ]);
});

it("should include literal external data bytes but not compiler implementation", async () => {
  const root = await fixture();
  await mkdir(join(root, "test"));
  await writeFile(join(root, "test/setup-matchers.ts"), "");
  await writeFile(join(root, "sample.bin"), "one");
  const test = join(root, "test/journey.ts");
  await writeFile(
    test,
    'import { buildProject } from "@blend65/compiler"; readFile("sample.bin");',
  );
  const first = journeyDependencies(root, test);
  expect(first.reasons).toEqual([]);
  expect(first.inputs.map((v) => v.name)).toEqual([
    "sample.bin",
    "test/journey.ts",
    "test/setup-matchers.ts",
  ]);
  await writeFile(join(root, "sample.bin"), "two");
  expect(fingerprint(journeyDependencies(root, test).inputs)).not.toBe(fingerprint(first.inputs));
});

it("should inventory the clock pilot without inferring journey independence", () => {
  const graph = journeyDependencies(
    process.cwd(),
    join(process.cwd(), "test/rd08/decimal-region-cycles-vice.spec.test.ts"),
  );
  expect(graph.reasons).toEqual([]);
  expect(graph.inputs.map((input) => input.name)).toContain("test/rd08/calibrated-clock.ts");
  expect(graph.inputs.map((input) => input.name)).toContain("test/m1/vice-runtime.ts");
  expect(graph.inputs.some((input) => input.name.startsWith("packages/compiler/"))).toBe(false);
});

it("should compare only eligible fingerprints against earlier passes and sum live time", () => {
  const previous = {
    ...newJourneyRecord("previous"),
    run: "first",
    startedAt: 1,
    eligibility: "eligible",
    reason: "",
    fingerprint: fingerprint("a"),
    outcome: "pass",
  };
  const current = { ...previous, id: "current", run: "second", startedAt: 2, milliseconds: 123 };
  const unknown = { ...previous, id: "unknown", fingerprint: fingerprint("b"), outcome: "unknown" };
  const other = { ...current, id: "other", fingerprint: fingerprint("b") };
  const excluded = {
    ...current,
    id: "excluded",
    eligibility: "ineligible",
    fingerprint: null,
    reason: "timing/interrupt-sensitive journey",
  };
  const direct = { ...excluded, id: "direct", eligibility: "not-fingerprinted" };
  expect(summarize([previous, current, unknown, other, excluded, direct])).toEqual({
    run: "second",
    total: 4,
    fingerprinted: 2,
    ineligible: 1,
    notFingerprinted: 1,
    identical: 1,
    identicalMilliseconds: 123,
  });
  expect(summarize([current]).identical).toBe(0);
});

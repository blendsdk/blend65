import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";
import { gateStateName, readGateJson } from "./vice-gate-store.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

it.each([
  "pass",
  "failed-test",
  "failed-file",
  "failed-journey",
  "prepare",
  "missing-record",
] as const)(
  "should qualify native Vitest outcomes correctly for %s",
  async (scenario) => {
    const scratch = await fingerprintFixture();
    const file = "test/example.impl.test.ts";
    await mkdir(join(scratch, "test"));
    const runtime = join(scratch, "codeops", "tmp", "reporter-test");
    await mkdir(runtime, { recursive: true });
    const config = join(scratch, "vitest.config.mjs");
    // Framework imports resolve from the installed public package entry points,
    // not copied node_modules or aliases into protected directories.
    const runner = JSON.stringify(join(root, "node_modules/@vitest/runner/dist/index.js"));
    const vitest = JSON.stringify(join(root, "node_modules/vitest/dist/index.js"));
    const store = JSON.stringify(join(root, "test/m1/vice-fingerprint-store.mjs"));
    await writeFile(
      config,
      `
      import Reporter from ${JSON.stringify(join(root, "test/m1/vice-gate-reporter.ts"))};
      export default { test: { include: ["${file}"], fileParallelism: false, maxWorkers: 1,
        minWorkers: 1, setupFiles: [${JSON.stringify(join(root, "test/m1/vice-gate-setup.ts"))}],
        reporters: [new Reporter()] } };
    `,
    );
    await writeFile(
      join(scratch, file),
      `
      import { it, afterAll } from ${vitest};
      import { getCurrentTest } from ${runner};
      import { writeRecord, fingerprintDirectory, FINGERPRINT_VERSION } from ${store};
      import { compilerCapture } from ${JSON.stringify(join(root, "test/m1/vice-gate-compiler-capture.ts"))};
      it("native outcome", async () => {
        compilerCapture()?.wrap("@blend65/compiler", {});
        const task = getCurrentTest();
        task.meta.viceJourneys = 1;
        if (${JSON.stringify(scenario)} !== "missing-record") {
          await writeRecord(await fingerprintDirectory(process.cwd()), {
            version: FINGERPRINT_VERSION, id: "record-one", run: "reporter-test",
            journey: "one", startedAt: Date.now(), milliseconds: 1, eligibility: "eligible",
            reason: "", fingerprint: "a".repeat(64),
            components: {monitorInputs: "b".repeat(64), dependencies: "d".repeat(64)},
            environment: null, outcome: "pass", file: "${file}", testId: task.id,
            phase: ${JSON.stringify(scenario === "prepare" ? "prepare" : "execute")},
            execution: ${JSON.stringify(scenario === "failed-journey" ? "failed" : "completed")},
            prelaunch: "c".repeat(64),
          });
        }
        if (${JSON.stringify(scenario)} === "failed-test" ||
            ${JSON.stringify(scenario)} === "failed-journey") throw new Error("test failure");
      });
      afterAll(() => {
        if (${JSON.stringify(scenario)} === "failed-file") throw new Error("file hook failure");
      });
    `,
    );
    const result = spawnSync(
      process.execPath,
      [join(root, "node_modules/vitest/vitest.mjs"), "run", "--config", config],
      {
        cwd: scratch,
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          CODEOPS_TMPDIR: runtime,
          VICE_FINGERPRINT_RUN_ID: "reporter-test",
          VICE_PREPARE_ONLY: scenario === "prepare" ? "1" : "0",
        },
      },
    );
    expect(result.error).toBeUndefined();
    const directory = join(runtime, "vice-fingerprints");
    const manifest = await readGateJson(directory, "gate-run-reporter-test.json");
    expect(manifest, result.stderr).not.toBeNull();
    const state = await readGateJson(directory, gateStateName(file));
    if (scenario === "pass") {
      expect(result.status).toBe(0);
      expect(state?.lastPass?.fileOutcome).toBe("pass");
    } else {
      expect(state?.lastPass ?? null).toBeNull();
      if (scenario.startsWith("failed-"))
        expect(state?.observations).toEqual([
          {
            id: "one",
            prelaunch: "c".repeat(64),
            runtime: "b".repeat(64),
          },
        ]);
      if (scenario === "prepare") {
        expect(manifest.files[0].tests[0].outcome).toBe("prepared");
        expect(manifest.files[0].fileOutcome).toBe("prepared");
      }
    }
  },
  45_000,
);

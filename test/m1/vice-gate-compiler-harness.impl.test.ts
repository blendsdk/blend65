import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";

const root = fileURLToPath(new URL("../../", import.meta.url));

it.each(["observed", "original-api-bypass"] as const)(
  "should capture escaping other.debug or deny an unobservable route: %s",
  async (scenario) => {
    const scratch = await fingerprintFixture();
    await mkdir(join(scratch, "test"));
    const report = join(scratch, "compiler-evidence.json");
    await writeFile(
      join(scratch, "vitest.config.mjs"),
      `
    import { writeFileSync } from "node:fs";
    export default {test:{include:["test/escape.impl.test.ts"],fileParallelism:false,
      maxWorkers:1,minWorkers:1,
      setupFiles:[${JSON.stringify(join(root, "test/m1/vice-gate-setup.ts"))}],
      reporters:[{onFinished(files){
        writeFileSync(${JSON.stringify(report)}, JSON.stringify({
          compiler: files[0]?.meta.viceCompiler,
          expected: files[0]?.tasks[0]?.meta.expectedArtifact
        }));
      }}]}};
  `,
    );
    await writeFile(
      join(scratch, "test/escape.impl.test.ts"),
      `
    import { it, expect, vi } from ${JSON.stringify(join(root, "node_modules/vitest/dist/index.js"))};
    import { getCurrentTest } from ${JSON.stringify(join(root, "node_modules/@vitest/runner/dist/index.js"))};
    import { withLibraryBuild } from ${JSON.stringify(join(root, "test/rd05/source-library-fixture.ts"))};
    import { profileGenerationCapture, profileFingerprintInputs } from ${JSON.stringify(join(root, "test/rd05/profile-fixture.ts"))};
    import { compilerCapture, digestCompilerResult, compilerArtifactSnapshot } from ${JSON.stringify(join(root, "test/m1/vice-gate-compiler-capture.ts"))};
    it("captures a compiler result exported from another build's continuation", async () => {
      let escaped;
      let expected;
      await withLibraryBuild(
        "module Game; function other7(): byte { return 7; } function main(): void { poke($C001, other7()); }",
        "module Library;", "c64-pal-prg-kernal-8580", async (other) => {
          escaped = other.debug;
          const publication = profileGenerationCapture(other.build);
          expect(publication.observed()).toBe(false);
          expected = digestCompilerResult(compilerArtifactSnapshot(
            {...other, build: publication.value}, profileFingerprintInputs(other)));
        });
      expect(escaped).toBeDefined();
      expect(compilerCapture().snapshot().calls.some(call =>
        call.api === "helper:readProfileArtifacts" && call.digest === expected)).toBe(true);
      if (${JSON.stringify(scenario)} === "original-api-bypass") await vi.importActual("node:path");
      getCurrentTest().meta.expectedArtifact = expected;
    }, 30000);
  `,
    );
    const result = spawnSync(
      process.execPath,
      [join(root, "node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.config.mjs"],
      {
        cwd: scratch,
        encoding: "utf8",
        timeout: 45_000,
        env: { ...process.env, VICE_PREPARE_ONLY: "1" },
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const saved = JSON.parse(await readFile(report, "utf8"));
    expect(saved.compiler.complete, JSON.stringify(saved.compiler)).toBe(scenario === "observed");
    if (scenario === "original-api-bypass")
      expect(saved.compiler.reasons).toContain("compiler observer bypass requested");
    expect(saved.compiler.calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ api: "@blend65/compiler.checkProject" }),
        expect.objectContaining({ api: "helper:cachedBuildProject" }),
        expect.objectContaining({ api: "helper:withLibraryBuild" }),
        expect.objectContaining({ api: "helper:readProfileArtifacts", digest: saved.expected }),
      ]),
    );
  },
  60_000,
);

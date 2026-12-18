import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";

const root = fileURLToPath(new URL("../../", import.meta.url));

it("should guard default and named process APIs through the real preparation setup", async () => {
  const scratch = await fingerprintFixture();
  await mkdir(join(scratch, "test"));
  await writeFile(
    join(scratch, "vitest.config.mjs"),
    `
    export default {test:{include:["test/process.impl.test.ts"],fileParallelism:false,
      maxWorkers:1,minWorkers:1,setupFiles:[
        ${JSON.stringify(join(root, "test/m1/vice-gate-setup.ts"))}
      ]}};
  `,
  );
  await writeFile(
    join(scratch, "test/process.impl.test.ts"),
    `
    import childProcess, * as named from "node:child_process";
    import { promisify } from "node:util";
    import { it, expect } from ${JSON.stringify(join(root, "node_modules/vitest/dist/index.js"))};
    for (const [style, api] of [["default", childProcess], ["named", named]]) {
      for (const entry of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork", "exec:promise", "execFile:promise"]) {
        it(style + ":" + entry, async () => {
          const method = entry.split(":")[0];
          let failure;
          let child;
          try {
            const args = method === "exec" || method === "execSync"
              ? [JSON.stringify(process.execPath) + ' -e ""']
              : method === "fork" ? [process.execPath, [], {silent:true}]
              : [process.execPath, ["-e", ""]];
            const fn = entry.endsWith(":promise") ? promisify(api[method]) : api[method];
            const result = Reflect.apply(fn, api, args);
            child = result?.child ?? result;
            if (result && typeof result.then === "function") await result;
          } catch (error) { failure = error; }
          finally { if (child && typeof child.kill === "function") child.kill(); }
          expect(failure, style + ":" + method).toBeInstanceOf(Error);
          expect(failure.message).toContain("direct subprocess launch");
        });
      }
    }
  `,
  );
  const result = spawnSync(
    process.execPath,
    [join(root, "node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.config.mjs"],
    {
      cwd: scratch,
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, VICE_PREPARE_ONLY: "1" },
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain("18 skipped");
}, 45_000);

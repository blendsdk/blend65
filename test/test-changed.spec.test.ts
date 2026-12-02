import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const SELECTOR = "scripts/test-changed.mjs";
const FRONTEND_SOURCE = "packages/compiler/src/frontend/diagnostics.ts";
const EXPRESSIONS_SOURCE = "packages/compiler/src/frontend/expressions.ts";
const MACHINE_SOURCE = "packages/compiler/src/machine/emit.ts";
const MANIFEST_SOURCE = "packages/compiler/src/project/manifest.ts";
const CLI_EVIDENCE_SOURCE = "packages/cli/src/evidence.ts";
const DECLARATION_WITNESS = "test/rd04/declaration-scope.spec.test.ts";
const INTEGRATION_WITNESS = "test/fixture-build.spec.test.ts";
const VICE_WITNESS = "test/fixture-vice.spec.test.ts";
const FAST_WITNESS = "test/fixture-fast.spec.test.ts";
const OPT_IN_VICE_WITNESS = "test/rd07/d64-vice.spec.test.ts";
const CLI_EVIDENCE_WITNESS = "test/rd09/cli-evidence.spec.test.ts";
const QUALIFICATION_README = "examples/m1/qualification/README.md";
const QUALIFICATION_WITNESS = "test/m1/behavior.spec.test.ts";
const MALFORMED_INCLUDE = "test/not-a-test.ts";
const FULL_GATE = "▶ yarn test:full";

interface Fixture {
  root: string;
  base: string;
  env: NodeJS.ProcessEnv;
  trace: string;
}

function write(root: string, path: string, source: string): void {
  const destination = join(root, path);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, source);
}

/** Git failures are fixture setup errors, not selector rejections. */
function git(root: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, env, encoding: "utf8", timeout: 5000 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not prepare fixture with git ${args[0]}: ${result.stderr}`);
  }
  return result.stdout.trim();
}

/** Record each launch without running Yarn, Vitest, or any of their consumers. */
function runnerSource(node: string, runner: string, trace: string): string {
  return `#!${node}
import("node:fs").then(({ appendFileSync }) => {
  const args = [${JSON.stringify(runner)}, ...process.argv.slice(2)];
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify(args) + "\\n");
  if (process.env.FIXTURE_FAIL_BUILD === "1" && args.includes("build")) {
    process.exitCode = 23;
  }
});
`;
}

/**
 * Give each case a committed baseline and a private executable directory. The two
 * test runners only record attempts to launch a command; they never run real tests.
 */
function withFixture(exercise: (fixture: Fixture) => void): void {
  const scratch = mkdtempSync(
    join(process.env.CODEOPS_TMPDIR || tmpdir(), "blend65-test-changed-"),
  );
  try {
    const root = join(scratch, "checkout");
    const bin = join(scratch, "bin");
    const trace = join(scratch, "runner-calls");
    const excludes = join(scratch, "git-excludes");
    mkdirSync(root);
    mkdirSync(bin);
    writeFileSync(excludes, "/node_modules/\n");
    for (const runner of ["yarn", "vitest"]) {
      writeFileSync(join(bin, runner), runnerSource(process.execPath, runner, trace), {
        mode: 0o700,
      });
    }
    // Cover direct Node launches of Vitest as well as launches through PATH.
    write(root, "node_modules/vitest/vitest.mjs", runnerSource(process.execPath, "vitest", trace));

    for (const path of [SELECTOR, "test/test-tiers.ts"]) {
      const source = fileURLToPath(new URL(`../${path}`, import.meta.url));
      if (lstatSync(dirname(source)).isSymbolicLink() || !lstatSync(source).isFile()) {
        throw new Error(`Expected a regular fixture input at ${path}`);
      }
      const destination = join(root, path);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination);
    }

    // Keep the tier marker imports in the fixture, not in this host-only test.
    const buildEntry = "build" + "Project";
    const emulatorEntry = "start" + "Vice";
    const buildImport = `import { ${buildEntry} } from '@blend65/compiler';\nvoid ${buildEntry};\n`;
    const emulatorImport = `import { ${emulatorEntry} } from './vice-harness.js';\nvoid ${emulatorEntry};\n`;
    write(root, DECLARATION_WITNESS, buildImport);
    write(root, INTEGRATION_WITNESS, buildImport);
    write(root, CLI_EVIDENCE_WITNESS, buildImport);
    write(root, VICE_WITNESS, emulatorImport);
    write(root, QUALIFICATION_WITNESS, emulatorImport);
    write(
      root,
      OPT_IN_VICE_WITNESS,
      `${emulatorImport}import { test } from 'vitest';\ntest.runIf(process.env.RD07_VICE === '1')('opt-in witness', () => {});\n`,
    );
    write(root, FAST_WITNESS, "export {};\n");
    write(root, MALFORMED_INCLUDE, "export {};\n");
    write(root, FRONTEND_SOURCE, "export const value = 0;\n");
    write(root, EXPRESSIONS_SOURCE, "export const value = 0;\n");
    write(root, MACHINE_SOURCE, "export const value = 0;\n");
    write(root, MANIFEST_SOURCE, "export const value = 0;\n");
    write(root, CLI_EVIDENCE_SOURCE, "export const value = 0;\n");
    write(root, QUALIFICATION_README, "# Fixture baseline\n");
    write(root, "docs/guide.md", "# Fixture baseline\n");
    write(root, "yarn.lock", "# Fixture baseline\n");

    // Keep Git independent of the user's config, templates, identity and repository.
    const env: NodeJS.ProcessEnv = {
      PATH: [bin, "/usr/bin", "/bin"].join(delimiter),
      HOME: scratch,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(scratch, "unused-git-config"),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.excludesFile",
      GIT_CONFIG_VALUE_0: excludes,
      GIT_TERMINAL_PROMPT: "0",
    };
    git(root, env, "init", "--quiet", "--template=");
    git(root, env, "add", "--", ".");
    git(
      root,
      env,
      "-c",
      "user.name=Selector Fixture",
      "-c",
      "user.email=selector@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "Fixture baseline",
    );
    exercise({ root, base: git(root, env, "rev-parse", "HEAD"), env, trace });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Read the announced commands separately from diagnostics and detect runner launches. */
function runSelector(fixture: Fixture, flags: string[] = [], dryRun = true) {
  const args = ["--experimental-strip-types", SELECTOR, "--base", fixture.base, ...flags];
  if (dryRun) args.push("--dry-run");
  const result = spawnSync(process.execPath, args, {
    cwd: fixture.root,
    env: fixture.env,
    encoding: "utf8",
    timeout: 5000,
  });
  if (result.error) throw result.error;
  const output = `${result.stdout}\n${result.stderr}`;
  expect(result.signal, output).toBeNull();
  if (dryRun) {
    expect(existsSync(fixture.trace), `Dry run launched a test runner:\n${output}`).toBe(false);
  }
  return {
    status: result.status,
    output,
    commands: output.split(/\r?\n/).filter((line) => line.startsWith("▶ ")),
  };
}

/** Accept quoted arguments so an absolute fixture path can contain spaces. */
function commandArgs(command: string): string[] {
  return (command.slice(2).match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((arg) =>
    arg.replace(/^(['"])(.*)\1$/, "$2"),
  );
}

function fileArguments(commands: string[], root: string, path: string): string[] {
  return commands.flatMap(commandArgs).filter((arg) => namesFile(arg, root, path));
}

function namesFile(arg: string, root: string, path: string): boolean {
  return arg === path || arg === `./${path}` || arg === join(root, path);
}

function workspaceArgs(args: string[]): string[] {
  const workspace = args.indexOf("workspace");
  return workspace < 0 ? [] : args.slice(workspace + 1);
}

/** A compiler slice must name the area directory, not just a similarly named prefix. */
function compilerArea(command: string, area: "frontend" | "machine"): boolean {
  const [name, runner, verb, ...filters] = workspaceArgs(commandArgs(command));
  const dir = `src/${area}`;
  return (
    name === "@blend65/compiler" &&
    runner === "vitest" &&
    verb === "run" &&
    (filters.includes(dir) || filters.includes(`${dir}/`))
  );
}

function workspaceSuite(args: string[], name: string): boolean {
  const [selected, runner, verb] = workspaceArgs(args);
  return selected === name && (runner === "test" || (runner === "vitest" && verb === "run"));
}

/** A root config can run a whole tier or named files. Only the former is a full tier. */
function wholeRootTier(
  command: string,
  root: string,
  tier: "fast" | "integration" | "host" | "vice",
): boolean {
  const args = commandArgs(command);
  if (args.some((arg) => /(?:^|\/)test\/.+\.test\.ts$/.test(arg))) return false;
  const config = `vitest.${tier}.config.ts`;
  return (
    (args[0] === "yarn" && args[1] === `test:${tier}`) ||
    (args.includes("scripts/run-root-tests.mjs") && args.includes(`--${tier}`)) ||
    args.some((arg) => [config, join(root, config)].includes(arg.replace(/^--config=/, "")))
  );
}

/** Read actual subprocess arguments, not just commands the selector announced. */
function recordedCalls(trace: string): string[][] {
  if (!existsSync(trace)) return [];
  return readFileSync(trace, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const args: unknown = JSON.parse(line);
      if (
        !Array.isArray(args) ||
        !args.every((arg: unknown): arg is string => typeof arg === "string")
      ) {
        throw new Error("The fixture runner did not record an argument array");
      }
      return args;
    });
}

function isBuild(args: string[]): boolean {
  return args[0] === "yarn" && args.includes("build");
}

/** Accept a workspace build or a repository build that prepares the compiler. */
function buildsCompiler(args: string[]): boolean {
  if (!isBuild(args)) return false;
  const workspace = args.indexOf("workspace");
  if (workspace !== -1) return args[workspace + 1] === "@blend65/compiler";
  const filters = args.filter((arg) => arg.startsWith("--filter"));
  return (
    filters.length === 0 ||
    args.includes("--filter=@blend65/compiler") ||
    args.includes("@blend65/compiler")
  );
}

/** A build prepares the full gate; it must not add another test invocation. */
function expectOnlyFullGate(commands: string[], output: string): void {
  const prerequisiteCount = commands[0] === "▶ yarn build" ? 1 : 0;
  expect(commands.slice(prerequisiteCount), output).toEqual([FULL_GATE]);
}

describe("changed-test selection", () => {
  test("a frontend change selects the compiler slice, build witness, and dependent suites", () => {
    withFixture((fixture) => {
      write(fixture.root, FRONTEND_SOURCE, "export const value = 1;\n");
      const { commands, output, status } = runSelector(fixture);

      expect(status, output).toBe(0);
      expect(
        commands.filter((command) => compilerArea(command, "frontend")),
        output,
      ).toHaveLength(1);
      expect(
        commands.some((command) => compilerArea(command, "machine")),
        output,
      ).toBe(false);
      expect(fileArguments(commands, fixture.root, DECLARATION_WITNESS), output).toHaveLength(1);
      for (const name of ["@blend65/language-server", "@blend65/vscode"]) {
        expect(
          commands.filter((command) => workspaceSuite(commandArgs(command), name)),
          output,
        ).toHaveLength(1);
      }
      expect(commands, output).not.toContain(FULL_GATE);
      for (const tier of ["host", "integration", "vice"] as const) {
        expect(
          commands.some((command) => wholeRootTier(command, fixture.root, tier)),
          output,
        ).toBe(false);
      }
      expect(fileArguments(commands, fixture.root, VICE_WITNESS), output).toHaveLength(0);

      const real = runSelector(fixture, [], false);
      expect(real.status, real.output).toBe(0);
      expect(real.commands, real.output).toEqual(commands);
    });
  });

  test("a real directed run prepares a fresh compiler build before its consumers", () => {
    withFixture((fixture) => {
      write(fixture.root, FRONTEND_SOURCE, "export const value = 1;\n");
      const { status, output } = runSelector(fixture, [], false);
      const calls = recordedCalls(fixture.trace);
      const buildIndex = calls.findIndex(buildsCompiler);
      const declarationIndex = calls.findIndex((call) =>
        call.some((arg) => namesFile(arg, fixture.root, DECLARATION_WITNESS)),
      );
      const consumerIndexes = [
        declarationIndex,
        calls.findIndex((call) => workspaceSuite(call, "@blend65/language-server")),
        calls.findIndex((call) => workspaceSuite(call, "@blend65/vscode")),
      ];

      expect(status, output).toBe(0);
      expect(buildIndex, output).toBeGreaterThanOrEqual(0);
      for (const index of consumerIndexes) {
        expect(index, output).toBeGreaterThan(buildIndex);
      }
      expect(calls.slice(Math.min(...consumerIndexes)).some(isBuild), output).toBe(false);
    });
  });

  test("a failed prerequisite build stops before launching any test consumers", () => {
    withFixture((fixture) => {
      write(fixture.root, FRONTEND_SOURCE, "export const value = 1;\n");
      fixture.env.FIXTURE_FAIL_BUILD = "1";
      const { status, output } = runSelector(fixture, [], false);
      const calls = recordedCalls(fixture.trace);

      expect(calls, output).not.toHaveLength(0);
      expect(calls.every(isBuild), output).toBe(true);
      expect(status, output).toBeGreaterThan(0);
    });
  });

  test("--host replaces separate fast and integration root selections", () => {
    withFixture((fixture) => {
      write(fixture.root, FRONTEND_SOURCE, "export const value = 1;\n");
      const { commands, output, status } = runSelector(fixture, [
        "--include",
        FAST_WITNESS,
        "--host",
      ]);

      expect(status, output).toBe(0);
      expect(
        commands.filter((command) => wholeRootTier(command, fixture.root, "host")),
        output,
      ).toHaveLength(1);
      expect(commands, output).not.toContain(FULL_GATE);
      for (const tier of ["fast", "integration"] as const) {
        expect(
          commands.some((command) => wholeRootTier(command, fixture.root, tier)),
          output,
        ).toBe(false);
      }
      for (const path of [FAST_WITNESS, DECLARATION_WITNESS]) {
        expect(fileArguments(commands, fixture.root, path), output).toHaveLength(0);
      }
    });
  });

  test.each([
    { tier: "host", tree: "clean" },
    { tier: "vice", tree: "clean" },
    { tier: "full", tree: "clean" },
    { tier: "host", tree: "docs-only" },
    { tier: "vice", tree: "docs-only" },
    { tier: "full", tree: "docs-only" },
  ] as const)("explicit --$tier still schedules its gate on a $tree tree", ({ tier, tree }) => {
    withFixture((fixture) => {
      if (tree === "docs-only") write(fixture.root, "docs/guide.md", "# Edited documentation\n");
      const { commands, output, status } = runSelector(fixture, [`--${tier}`]);
      expect(status, output).toBe(0);
      if (tier === "full") {
        expectOnlyFullGate(commands, output);
      } else {
        expect(
          commands.filter((command) => wholeRootTier(command, fixture.root, tier)),
          output,
        ).toHaveLength(1);
      }
    });
  });

  test.each(["explicit includes", "changed test files", "both sources"] as const)(
    "a machine change uses both exact witnesses from %s",
    (source) => {
      withFixture((fixture) => {
        write(fixture.root, MACHINE_SOURCE, "export const value = 1;\n");
        const flags: string[] = [];
        for (const path of [INTEGRATION_WITNESS, VICE_WITNESS]) {
          if (source !== "changed test files") {
            flags.push("--include", path);
          }
          if (source !== "explicit includes") {
            const contents = readFileSync(join(fixture.root, path), "utf8");
            write(fixture.root, path, `${contents}\n// Changed witness.\n`);
          }
        }
        const { commands, output, status } = runSelector(fixture, flags);

        expect(status, output).toBe(0);
        expect(
          commands.filter((command) => compilerArea(command, "machine")),
          output,
        ).toHaveLength(1);
        for (const path of [INTEGRATION_WITNESS, VICE_WITNESS]) {
          expect(fileArguments(commands, fixture.root, path), output).toHaveLength(1);
        }
        expect(
          commands.some((command) => compilerArea(command, "frontend")),
          output,
        ).toBe(false);
        expect(commands, output).not.toContain(FULL_GATE);
        for (const tier of ["host", "integration", "vice"] as const) {
          expect(
            commands.some((command) => wholeRootTier(command, fixture.root, tier)),
            output,
          ).toBe(false);
        }
      });
    },
  );

  test.each([
    { coverage: "no witnesses", flags: [] },
    { coverage: "only an integration witness", flags: ["--include", INTEGRATION_WITNESS] },
    { coverage: "only a VICE witness", flags: ["--include", VICE_WITNESS] },
  ])("a machine change cannot run narrowly with $coverage", ({ flags }) => {
    withFixture((fixture) => {
      write(fixture.root, MACHINE_SOURCE, "export const value = 1;\n");
      const { commands, output, status } = runSelector(fixture, flags);

      if (status === 0) {
        expectOnlyFullGate(commands, output);
      } else {
        expect(status, output).toBeGreaterThan(0);
      }
    });
  });

  test("a shared change announces one full gate and dry run does not launch it", () => {
    withFixture((fixture) => {
      write(fixture.root, "yarn.lock", "# Changed dependency lock\n");
      const dry = runSelector(fixture);
      expect(dry.status, dry.output).toBe(0);
      expectOnlyFullGate(dry.commands, dry.output);

      const real = runSelector(fixture, [], false);
      expect(real.status, real.output).toBe(0);
      expect(real.commands, real.output).toEqual(dry.commands);
      expect(recordedCalls(fixture.trace)).toEqual(real.commands.map(commandArgs));
    });
  });

  test.each([MALFORMED_INCLUDE, "test/nonexistent.spec.test.ts"])(
    "rejects the invalid include %s with a diagnostic",
    (path) => {
      withFixture((fixture) => {
        // The malformed path is tracked, so rejecting it requires more than an existence check.
        write(fixture.root, FRONTEND_SOURCE, "export const value = 1;\n");
        const { output, status } = runSelector(fixture, ["--include", path]);

        expect(status, output).toBeGreaterThan(0);
        expect(
          output.includes(path) ||
            /--include\b[^\n]*(?:test file|invalid|exist|path)/i.test(output),
          output,
        ).toBe(true);

        const real = runSelector(fixture, ["--include", path], false);
        expect(real.status, real.output).toBeGreaterThan(0);
        expect(recordedCalls(fixture.trace), real.output).toHaveLength(0);
      });
    },
  );

  test("a selected fast root test still runs after a fresh build", () => {
    withFixture((fixture) => {
      write(
        fixture.root,
        FAST_WITNESS,
        "import * as frontend from '@blend65/compiler/frontend';\nvoid frontend;\n",
      );
      const { status, output } = runSelector(fixture, [], false);
      const calls = recordedCalls(fixture.trace);
      const buildIndex = calls.findIndex((call) => call.join(" ") === "yarn build");
      const consumerIndex = calls.findIndex((call) =>
        call.some((arg) => namesFile(arg, fixture.root, FAST_WITNESS)),
      );

      expect(status, output).toBe(0);
      expect(buildIndex, output).toBeGreaterThanOrEqual(0);
      expect(consumerIndex, output).toBeGreaterThan(buildIndex);
    });
  });

  test.each([
    {
      source: EXPRESSIONS_SOURCE,
      coverage: "no VICE witness for an expression change",
      extraFlags: [],
    },
    {
      source: MACHINE_SOURCE,
      coverage: "only an opt-in VICE witness when RD07_VICE is unset",
      extraFlags: ["--include", OPT_IN_VICE_WITNESS],
    },
  ])("rejects a narrow run with $coverage", ({ source, extraFlags }) => {
    withFixture((fixture) => {
      write(fixture.root, source, "export const value = 1;\n");
      const { commands, output, status } = runSelector(fixture, [
        "--include",
        INTEGRATION_WITNESS,
        ...extraFlags,
      ]);

      if (status === 0) {
        expectOnlyFullGate(commands, output);
      } else {
        expect(status, output).toBeGreaterThan(0);
      }
    });
  });

  test("an expression change selects the frontend slice and both named witnesses once", () => {
    withFixture((fixture) => {
      write(fixture.root, EXPRESSIONS_SOURCE, "export const value = 1;\n");
      const { commands, output, status } = runSelector(fixture, [
        "--include",
        INTEGRATION_WITNESS,
        "--include",
        VICE_WITNESS,
      ]);

      expect(status, output).toBe(0);
      expect(
        commands.filter((command) => compilerArea(command, "frontend")),
        output,
      ).toHaveLength(1);
      for (const path of [INTEGRATION_WITNESS, VICE_WITNESS]) {
        expect(fileArguments(commands, fixture.root, path), output).toHaveLength(1);
      }
      expect(commands, output).not.toContain(FULL_GATE);
    });
  });

  test("--full refuses to advertise a complete gate with foundation-only selection enabled", () => {
    withFixture((fixture) => {
      fixture.env.BLEND65_FOUNDATION_CI = "1";
      for (const dryRun of [true, false]) {
        const { commands, output, status } = runSelector(fixture, ["--full"], dryRun);

        expect(status, output).toBeGreaterThan(0);
        expect(output).toMatch(/BLEND65_FOUNDATION_CI/);
        expect(output).toMatch(
          /\b(?:unset|remove|disable|clear|without|turn off)\b|BLEND65_FOUNDATION_CI=0/i,
        );
        expect(
          commands.some((command) => /^▶ yarn test:full(?:\s|$)/.test(command)),
          output,
        ).toBe(false);
      }
      expect(recordedCalls(fixture.trace).some((call) => call[1] === "test:full")).toBe(false);
    });
  });

  test("a manifest change with both witnesses also selects the editor suites", () => {
    withFixture((fixture) => {
      write(fixture.root, MANIFEST_SOURCE, "export const value = 1;\n");
      const { commands, output, status } = runSelector(fixture, [
        "--include",
        INTEGRATION_WITNESS,
        "--include",
        VICE_WITNESS,
      ]);

      expect(status, output).toBe(0);
      expect(commands, output).not.toContain(FULL_GATE);
      for (const path of [INTEGRATION_WITNESS, VICE_WITNESS]) {
        expect(fileArguments(commands, fixture.root, path), output).toHaveLength(1);
      }
      for (const name of ["@blend65/language-server", "@blend65/vscode"]) {
        expect(
          commands.filter((command) => workspaceSuite(commandArgs(command), name)),
          output,
        ).toHaveLength(1);
      }
    });
  });

  test("a CLI evidence change selects the CLI suite and its public evidence witness", () => {
    withFixture((fixture) => {
      write(fixture.root, CLI_EVIDENCE_SOURCE, "export const value = 1;\n");
      const { commands, output, status } = runSelector(fixture);

      expect(status, output).toBe(0);
      expect(commands, output).not.toContain(FULL_GATE);
      expect(
        commands.filter((command) => workspaceSuite(commandArgs(command), "@blend65/cli")),
        output,
      ).toHaveLength(1);
      expect(fileArguments(commands, fixture.root, CLI_EVIDENCE_WITNESS), output).toHaveLength(1);
    });
  });

  test("a qualification README change selects its behavior witness", () => {
    withFixture((fixture) => {
      write(fixture.root, QUALIFICATION_README, "# Updated qualification instructions\n");
      const { commands, output, status } = runSelector(fixture);

      expect(status, output).toBe(0);
      expect(commands, output).not.toContain(FULL_GATE);
      expect(fileArguments(commands, fixture.root, QUALIFICATION_WITNESS), output).toHaveLength(1);
    });
  });
});

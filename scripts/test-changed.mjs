import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifiedRootTests } from "../test/test-tiers.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const yarn = process.platform === "win32" ? "yarn.cmd" : "yarn";
const compiler = "@blend65/compiler";
const frontendWitness = "test/rd04/declaration-scope.spec.test.ts";
const frontendConsumers = ["@blend65/language-server", "@blend65/vscode"];
const diagnosticsOnly = "packages/compiler/src/frontend/diagnostics.ts";
const cliWitness = "test/rd09/cli-evidence.spec.test.ts";
const optInViceTest = "test/rd07/d64-vice.spec.test.ts";
const documentationTests = new Map([
  ["examples/m1/qualification/README.md", "test/m1/behavior.spec.test.ts"],
]);
const compilerAreas = new Set([
  "artifacts",
  "assets",
  "frontend",
  "layout",
  "machine",
  "packaging",
  "profile",
  "project",
  "publication",
  "semantic",
  "services",
  "storage",
  "target",
  "tools",
]);
const workspaceSource = /^packages\/(cli|language-server|vscode)\/src\/.+\.ts$/u;
const compilerSource = /^packages\/compiler\/src\/([^/]+)\/.+\.ts$/u;
const testFlags = ["--reporter=dot", "--silent"];

/** Parse explicit test breadth and witnesses before consulting or executing anything. */
function parseOptions(args) {
  const options = {
    base: undefined,
    include: [],
    dryRun: false,
    host: false,
    vice: false,
    full: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--host") options.host = true;
    else if (arg === "--vice") options.vice = true;
    else if (arg === "--full") options.full = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--base" || arg === "--include") {
      const value = args[index + 1];
      if (!value || value.startsWith("-")) throw new Error(`${arg} requires a value.`);
      if (arg === "--include") options.include.push(value);
      else if (options.base === undefined) options.base = value;
      else throw new Error("Specify --base once.");
      index += 1;
    } else {
      throw new Error(
        "Unknown option. Use --base, --include, --host, --vice, --full or --dry-run.",
      );
    }
  }
  return options;
}

/** Limit Git commands to argv and stop if a requested baseline cannot be resolved. */
function git(args, failure) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(failure);
  return result.stdout;
}

/** Collect dirty paths and optional committed changes, including both sides of renames. */
function changedFiles(base) {
  const status = git(
    ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"],
    "Could not read the Git working tree.",
  );
  const paths = new Set(
    status
      .split("\0")
      .filter(Boolean)
      .map((entry) => entry.slice(3)),
  );
  if (base !== undefined) {
    const commit = git(
      ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`],
      "Could not resolve --base to a Git commit.",
    ).trim();
    const diff = git(
      ["diff", "--name-only", "-z", "--no-renames", `${commit}...HEAD`, "--"],
      "Could not compare the selected Git baseline against HEAD.",
    );
    for (const path of diff.split("\0").filter(Boolean)) paths.add(path);
  }
  return [...paths].sort();
}

/** Reject explicitly selected files that the runner does not own or cannot exercise. */
function requireRootTest(inventory, path) {
  if (!inventory.has(path))
    throw new Error("--include must name an existing root test file under test/.");
  if (path === optInViceTest && process.env.RD07_VICE !== "1") {
    throw new Error(
      "The selected D64 VICE test requires RD07_VICE=1; it would otherwise be skipped.",
    );
  }
}

/** Keep broad verification separate so it never repeats directed subsets. */
function fullSelection(reason) {
  if (process.env.BLEND65_FOUNDATION_CI === "1" || process.platform === "win32") {
    throw new Error("For a complete checkpoint, run on Linux and unset BLEND65_FOUNDATION_CI.");
  }
  return { reason, commands: [["build"], ["test:full"]] };
}

/**
 * Collect the existing package and test owners. Unknown files, deleted root tests,
 * manifests and shared test infrastructure need the complete suite.
 */
function selectOwners(changed, inventory) {
  const areas = new Set();
  const workspaces = new Set();
  const files = new Set();
  let frontend = false;
  let runtimeAffecting = false;
  for (const path of changed) {
    const documentationTest = documentationTests.get(path);
    if (documentationTest) {
      requireRootTest(inventory, documentationTest);
      files.add(documentationTest);
      continue;
    }
    if (path.endsWith(".md")) continue;
    if (inventory.has(path)) {
      files.add(path);
      continue;
    }
    const area = compilerSource.exec(path)?.[1];
    if (compilerAreas.has(area)) {
      areas.add(area);
      if (!path.endsWith(".test.ts")) {
        if (area === "frontend") frontend = true;
        if (area === "project") {
          for (const consumer of frontendConsumers) workspaces.add(consumer);
        }
        // Lexer and parser changes can alter the program before lowering sees it.
        // Only the diagnostic-rendering module is known to leave valid trees alone.
        runtimeAffecting ||= path !== diagnosticsOnly;
      }
      continue;
    }
    const workspace = workspaceSource.exec(path)?.[1];
    if (workspace) {
      workspaces.add(`@blend65/${workspace}`);
      if (workspace === "cli" || workspace === "language-server") workspaces.add("@blend65/vscode");
      continue;
    }
    return undefined;
  }
  return { areas, workspaces, files, frontend, runtimeAffecting };
}

/**
 * Vitest treats positional paths as case-insensitive substring filters. Refuse an
 * ambiguous narrow selection rather than silently running a different set of files.
 */
function rootCommands(options, inventory, files) {
  const commands = [];
  if (options.host)
    commands.push(["vitest", "run", "--config", "vitest.host.config.ts", ...testFlags]);
  for (const tier of ["fast", "integration", "vice"]) {
    if (options.host && tier !== "vice") continue;
    const args = ["vitest", "run", "--config", `vitest.${tier}.config.ts`, ...testFlags];
    if (tier === "vice" && options.vice) {
      commands.push(args);
      continue;
    }
    const selected = [...files].filter((path) => inventory.get(path) === tier).sort();
    if (selected.length === 0) continue;
    const collides = [...inventory].some(
      ([path, owner]) =>
        owner === tier &&
        !files.has(path) &&
        selected.some((filter) => path.toLowerCase().includes(filter.toLowerCase())),
    );
    if (collides) return undefined;
    commands.push([...args, ...selected]);
  }
  return commands;
}

/** Assemble a single list of commands for both preview and execution. */
function select(options, changed) {
  if (changed.some((path) => path.startsWith("spec/"))) {
    throw new Error("Frozen spec/ changed: resolve that change before running the selector.");
  }
  const inventory = new Map(classifiedRootTests(root).map(({ file, tier }) => [file, tier]));
  for (const path of options.include) requireRootTest(inventory, path);
  // The full suite intentionally retains optional cases, but cannot verify a
  // changed opt-in test while its entire suite remains disabled.
  if (changed.includes(optInViceTest)) requireRootTest(inventory, optInViceTest);
  if (options.full) return fullSelection("Explicit complete verification.");
  const owners = selectOwners(changed, inventory);
  if (!owners) return fullSelection("A changed path has shared or unknown test impact.");

  const { areas, workspaces, files, frontend, runtimeAffecting } = owners;
  for (const path of options.include) files.add(path);
  for (const path of files) requireRootTest(inventory, path);
  if (runtimeAffecting) {
    const changedTiers = [...files].map((path) => inventory.get(path));
    if (!(options.host || changedTiers.includes("integration")) || !changedTiers.includes("vice")) {
      throw new Error(
        "Changes that affect generated execution need an affected integration test and a named VICE test. " +
          "Name missing test files with --include, or request the complete gate with --full.",
      );
    }
  }
  if (frontend) {
    requireRootTest(inventory, frontendWitness);
    files.add(frontendWitness);
    for (const workspace of frontendConsumers) workspaces.add(workspace);
  }
  if (workspaces.has("@blend65/cli")) {
    requireRootTest(inventory, cliWitness);
    files.add(cliWitness);
  }

  const rootTests = rootCommands(options, inventory, files);
  if (!rootTests)
    return fullSelection("Vitest's file filters cannot distinguish the selected paths.");
  const compilerTests =
    areas.size > 0
      ? [
          [
            "workspace",
            compiler,
            "vitest",
            "run",
            ...[...areas].sort().map((area) => `src/${area}/`),
            ...testFlags,
          ],
        ]
      : [];
  const workspaceTests = [...workspaces]
    .sort()
    .map((name) => ["workspace", name, "test", ...testFlags]);
  const commands = [...compilerTests, ...workspaceTests, ...rootTests];
  const reason =
    commands.length > 0 ? "Affected tests and explicitly requested tiers." : "No affected tests.";
  if (changed.every((path) => path.endsWith(".md"))) {
    const docs = changed.filter((path) =>
      lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile(),
    );
    if (docs.length > 0) commands.push(["prettier", "--check", ...docs]);
  }
  // Root and editor tests can import built entry points even when they are fast.
  // Let Turbo reuse build output when the inputs have not changed.
  if (rootTests.length > 0 || workspaceTests.length > 0) commands.unshift(["build"]);
  return { reason, commands };
}

/** Stop on a failed prerequisite or test without running later commands. */
function main() {
  const options = parseOptions(process.argv.slice(2));
  const { reason, commands } = select(options, changedFiles(options.base));
  process.stdout.write(`${reason}\n`);
  for (const args of commands) {
    const display = args.map((arg) => (/\s/u.test(arg) ? JSON.stringify(arg) : arg));
    process.stdout.write(`▶ ${yarn} ${display.join(" ")}\n`);
    if (!options.dryRun) {
      const result = spawnSync(yarn, args, { cwd: root, stdio: "inherit" });
      if (result.error) throw new Error(`Could not launch ${yarn}.`);
      if (result.status !== 0) return result.status ?? 1;
    }
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 2;
}

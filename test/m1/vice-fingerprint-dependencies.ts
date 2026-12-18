import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { initSync, parse } from "es-module-lexer";
import { openAnchoredInputSync } from "./vice-fingerprint-files.mjs";

/** One exact input and its stable logical identity, without persisting its bytes. */
export interface FingerprintInput {
  /** Repository-relative code identity, or a declared artifact/data identity. */
  readonly name: string;
  /** Hash of original bytes, not a parsed/reformatted representation. */
  readonly sha256: string;
}

/** Code and data inventory; unresolved inputs prevent eligibility. */
export interface JourneyDependencies {
  /** Sorted closure of executable test/helper modules and external data. */
  readonly inputs: readonly FingerprintInput[];
  /** Bounded, secret-free reasons why the closure could not be established. */
  readonly reasons: readonly string[];
}

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_MODULES = 512;
// Preparation/attestation readers have separately captured inputs. Do not follow
// their compiler-source scans into the fingerprint: outputs are the boundary.
const CAPTURED_READERS = new Set([
  "test/build-cache.ts",
  "test/rd05/profile-fixture.ts",
  "test/rd05/source-library-fixture.ts",
  "test/m1/vice-runtime.ts",
  "test/m1/vice-monitor.ts",
  "test/m1/vice-fingerprint-dependencies.ts",
  "test/m1/vice-fingerprint-journey.ts",
  "test/m1/vice-fingerprint-inputs.ts",
  "test/m1/vice-fingerprint-store.mjs",
  "test/m1/vice-fingerprint-session.ts",
  "test/m1/vice-fingerprint-monitor.ts",
  "test/m1/vice-fingerprint-persistence.ts",
  "test/m1/vice-fingerprint-environment.mjs",
  "test/m1/vice-fingerprint-environment-policy.mjs",
  "test/m1/vice-fingerprint-path.ts",
  "test/m1/vice-fingerprint-files.mjs",
  "test/m1/vice-gate-mode.ts",
  "test/m1/vice-gate-compiler-capture.ts",
  "test/m1/vice-compiler-normalization.mjs",
  "test/m1/vice-publication-identity.mjs",
]);

/** Check each component without following a symlink or probing protected paths. */
function safeMetadata(path: string) {
  const absolute = resolve(path);
  const parts = absolute.split(sep).filter(Boolean);
  if (
    parts.some(
      (part) =>
        part.startsWith(".") ||
        /^(?:id_rsa.*|credentials?|secrets?)$|\.(?:pem|key|p12|pfx|crt|cer)$/iu.test(part),
    )
  )
    throw new Error("Protected dependency");
  let current: string = sep;
  for (const part of parts) {
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error("Symlink dependency");
  }
  return lstatSync(absolute);
}

/** Read ordinary bounded files, never a hidden or credential alias. */
function safeRead(path: string): Buffer {
  const { metadata, descriptor } = openAnchoredInputSync(path);
  try {
    if (metadata.size > MAX_FILE_BYTES) throw new Error("Unbounded dependency");
    const actual = fstatSync(descriptor);
    if (
      !actual.isFile() ||
      actual.dev !== metadata.dev ||
      actual.ino !== metadata.ino ||
      actual.size !== metadata.size ||
      actual.mtimeMs !== metadata.mtimeMs ||
      actual.ctimeMs !== metadata.ctimeMs
    )
      throw new Error("Dependency changed before opening");
    const bytes = Buffer.alloc(actual.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(descriptor, bytes, length, bytes.length - length, length);
      if (!count) break;
      length += count;
    }
    const final = fstatSync(descriptor);
    if (
      length !== actual.size ||
      final.size !== actual.size ||
      final.mtimeMs !== actual.mtimeMs ||
      final.ctimeMs !== actual.ctimeMs
    )
      throw new Error("Dependency changed while reading");
    return bytes.subarray(0, length);
  } finally {
    closeSync(descriptor);
  }
}

/** Hash bytes once while retaining a caller-defined logical identity. */
export function fingerprintInput(name: string, bytes: Uint8Array | string): FingerprintInput {
  return { name, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * Use Node resolution for real relative entries, with Vitest's missing-JS-to-TS
 * source substitution. Do not guess directory entries, aliases or package edges.
 */
function resolveHelper(specifier: string, importer: string): string {
  const candidate = resolve(dirname(importer), specifier);
  try {
    safeMetadata(candidate);
    return createRequire(importer).resolve(candidate);
  } catch (error) {
    // A protected or symlinked JS entry is not a missing entry. Substituting TS
    // there would fingerprint different code from the code the runner consumes.
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT")
      throw error;
    const replacement = candidate.replace(/\.js$/u, ".ts").replace(/\.mjs$/u, ".mts");
    if (replacement === candidate) throw new Error("Unresolved helper");
    safeMetadata(replacement);
    return createRequire(importer).resolve(replacement);
  }
}

/** Select the manifest's ESM/default export without switching to require conditions. */
function importTarget(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("import" in value) return importTarget(value.import);
    if ("default" in value) return importTarget(value.default);
  }
  return undefined;
}

/**
 * Follow static imports, re-exports and literal dynamic imports using the same
 * module lexer as the test runner. Unsupported package edges, computed imports
 * and unaccounted external reads make the journey ineligible, never untested.
 */
export function journeyDependencies(
  root: string,
  testFile: string,
  includeGateInfrastructure = false,
): JourneyDependencies {
  initSync();
  const inputs = new Map<string, FingerprintInput>();
  const reasons = new Set<string>();
  const visited = new Set<string>();
  const nameOf = (path: string) => relative(root, path).split(sep).join("/");
  const add = (path: string) => {
    const name = nameOf(path);
    inputs.set(name, fingerprintInput(name, safeRead(path)));
  };
  const walk = (path: string): void => {
    path = resolve(path);
    if (visited.has(path)) return;
    if (visited.size >= MAX_MODULES) {
      reasons.add("dependency limit exceeded");
      return;
    }
    visited.add(path);
    const name = nameOf(path);
    let text: string;
    try {
      add(path);
      text = safeRead(path).toString("utf8");
    } catch {
      reasons.add("unreadable or protected dependency");
      return;
    }
    let imports: ReturnType<typeof parse>[0];
    try {
      [imports] = parse(text);
    } catch {
      reasons.add("unresolved module syntax");
      return;
    }
    for (const item of imports) {
      if (item.d === -2) continue; // import.meta is not a dependency.
      if (/^(?:import|export)\s+type\b/u.test(text.slice(item.ss, item.se))) continue;
      const specifier = item.n;
      if (!specifier) {
        reasons.add("computed module dependency");
        continue;
      }
      if (specifier === "@blend65/compiler" || specifier.startsWith("@blend65/compiler/")) continue;
      if (specifier.startsWith("node:")) {
        // Arbitrary filesystem code cannot be closed by matching a few API names.
        // Keep it ineligible unless the known preparation boundary captures it.
        if (specifier.startsWith("node:fs") && !CAPTURED_READERS.has(name))
          reasons.add("uncaptured filesystem capability");
        if (
          !CAPTURED_READERS.has(name) &&
          !["node:buffer", "node:assert", "node:assert/strict"].includes(specifier) &&
          !specifier.startsWith("node:fs")
        )
          reasons.add("uncaptured mutable host input");
        continue;
      }
      if (["vitest", "es-module-lexer", "@vitest/runner"].includes(specifier)) {
        try {
          // Framework implementation is not journey helper code. Pin its public
          // runtime entry and manifest rather than traversing runner internals.
          const packageRoot = join(root, "node_modules", specifier);
          const manifest = join(packageRoot, "package.json");
          add(manifest);
          const json: unknown = JSON.parse(safeRead(manifest).toString("utf8"));
          const target =
            json &&
            typeof json === "object" &&
            "exports" in json &&
            json.exports &&
            typeof json.exports === "object" &&
            "." in json.exports
              ? importTarget(json.exports["."])
              : undefined;
          if (!target) throw new Error("Unresolved framework entry");
          add(resolve(packageRoot, target));
        } catch {
          reasons.add("unresolved framework identity");
        }
        continue;
      }
      if (!specifier.startsWith(".") && !isAbsolute(specifier)) {
        reasons.add("uncaptured package dependency");
        continue;
      }
      try {
        walk(resolveHelper(specifier, path));
      } catch {
        reasons.add("unresolved module");
      }
    }
    if (CAPTURED_READERS.has(name)) return;
    if (/\b(?:startVice|startGdbVice|viceLaunchArguments|openViceMonitor)\b/u.test(text))
      reasons.add("direct emulator launcher has no reusable journey boundary");
    // Reject introduction of the capability itself, not just a call spelling.
    // Aliases, destructuring and bracket access retain a reference to one of
    // these roots. Math is conservatively excluded because it can expose random.
    if (/\b(?:Date|performance|crypto|Math|Temporal|Intl)\b/u.test(text))
      reasons.add("uncaptured clock or random input");
    // Conservative text checks may over-exclude comments or strings. That loses
    // report coverage only; it cannot grant eligibility to a computed read.
    for (const match of text.matchAll(
      /\b(?:readFile|readFileSync|createReadStream|open|openSync|readdir|readdirSync)\s*\(([^)]*)\)/gu,
    )) {
      const literal = /^\s*(["'])([^"'\\]*)\1\s*(?:,|$)/u.exec(match[1]!);
      if (!literal) {
        reasons.add("uncaptured external data");
        continue;
      }
      try {
        add(isAbsolute(literal[2]!) ? literal[2]! : resolve(root, literal[2]!));
      } catch {
        reasons.add("uncaptured external data");
      }
    }
    if (/\b(?:require|createRequire|spawn|spawnSync|exec|execFile|eval|fetch)\s*\(/u.test(text))
      reasons.add("uncaptured external process or module");
    if (
      /\b(?:process|globalThis|global|Function|constructor)\b|\\u[0-9a-fA-F{]|\bMath\s*\.\s*random\s*\(|\bDate\s*\.\s*now\s*\(/u.test(
        text,
      ) &&
      name !== "test/m1/vice-fingerprint-session.ts"
    )
      reasons.add("uncaptured mutable host input");
  };
  walk(testFile);
  walk(join(root, "test/setup-matchers.ts"));
  // The dedicated entry point controls discovery and qualification. Pin its
  // trusted infrastructure too, so changing those rules invalidates old passes.
  for (const name of includeGateInfrastructure
    ? [
        "vitest.vice-changed.config.ts",
        "test/m1/vice-gate-setup.ts",
        "test/m1/vice-gate-process.ts",
        "test/m1/vice-gate-reporter.ts",
        "test/m1/vice-gate-selection.mjs",
        "test/m1/vice-gate-store.mjs",
        "test/m1/vice-reuse-allowlist.mjs",
        "scripts/vice-select-changed.mjs",
        "scripts/vice-changed-gate.mjs",
      ]
    : []) {
    try {
      add(join(root, name));
    } catch {
      reasons.add("gate infrastructure identity unavailable");
    }
  }
  return {
    inputs: [...inputs.values()].sort((a, b) => a.name.localeCompare(b.name)),
    reasons: [...reasons].sort(),
  };
}

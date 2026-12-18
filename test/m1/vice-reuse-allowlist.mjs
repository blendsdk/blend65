import { join } from "node:path";
import { readFingerprintInput } from "./vice-fingerprint-store.mjs";
import { validViceFile } from "./vice-gate-selection.mjs";
import { COMPILER_NORMALIZATION_POLICY } from "./vice-compiler-normalization.mjs";

/** Validate reviewed membership without guessing independence from test syntax. */
export function validateReuseAllowlist(value) {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === "files,version" &&
    value.version === 1 &&
    Array.isArray(value.files) &&
    value.files.length <= 1000 &&
    new Set(value.files.map((entry) => entry?.file)).size === value.files.length &&
    value.files.every(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        ["file,reason,reviewedClosure", "file,normalization,reason,reviewedClosure"].includes(
          Object.keys(entry).sort().join(","),
        ) &&
        (entry.normalization === undefined ||
          entry.normalization === COMPILER_NORMALIZATION_POLICY) &&
        validViceFile(entry.file) &&
        typeof entry.reason === "string" &&
        entry.reason.length >= 20 &&
        entry.reason.length <= 1000 &&
        typeof entry.reviewedClosure === "string" &&
        /^[a-f0-9]{64}$/u.test(entry.reviewedClosure),
    ),
  );
}

/** Missing or corrupt review evidence allows no reuse. */
export async function readReuseAllowlist(root) {
  try {
    const value = JSON.parse(
      (
        await readFingerprintInput(join(root, "test/m1/vice-reuse-allowlist.json"), 256 * 1024)
      ).toString("utf8"),
    );
    if (validateReuseAllowlist(value))
      return new Map(value.files.map((entry) => [entry.file, entry]));
  } catch {
    /* No inferred membership or permissive fallback. */
  }
  return new Map();
}

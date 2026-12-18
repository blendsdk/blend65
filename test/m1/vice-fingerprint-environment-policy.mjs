/** Exact bookkeeping names ignored by the native emulator, never a prefix/pattern allowlist. */
export const ENVIRONMENT_BOOKKEEPING = Object.freeze({
  /** Private report destination; it is not an emulator input location. */
  CODEOPS_TMPDIR: "Fingerprint report storage only.",
  /** Report grouping label, read only by this harness. */
  VICE_FINGERPRINT_RUN_ID: "Fingerprint run grouping only.",
  /** Vitest's worker allocation label, unrelated to the native machine process. */
  VITEST_POOL_ID: "Vitest worker allocation bookkeeping; not consumed by x64sc.",
  /** Vitest's test-worker label, not a loader, device or machine setting. */
  VITEST_WORKER_ID: "Vitest worker bookkeeping; not consumed by x64sc.",
  /** Dedicated entry-point discovery switch; never consulted by the native emulator. */
  VICE_PREPARE_ONLY: "Gate preparation bookkeeping; only the dedicated harness consumes it.",
});

/** Rebuild the environment identity from saved salted digests under the documented exact-name policy. */
export function environmentIdentity(diagnostics) {
  const variables = { ...diagnostics.variables };
  if (Object.hasOwn(diagnostics.normalized, "PATH")) variables.PATH = diagnostics.normalized.PATH;
  return {
    saltId: diagnostics.saltId,
    variables: Object.fromEntries(
      Object.entries(variables).filter(([name]) => !Object.hasOwn(ENVIRONMENT_BOOKKEEPING, name)),
    ),
  };
}

/** Compare names and kinds only; neither values nor digests belong in diagnostic output. */
export function environmentDifferences(first, second, effective = false) {
  if (!first || !second || first.saltId !== second.saltId) return [];
  const a = effective ? environmentIdentity(first).variables : first.variables;
  const b = effective ? environmentIdentity(second).variables : second.variables;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].sort().flatMap((name) => {
    if (a[name] === b[name]) return [];
    return [
      {
        name,
        kind: !Object.hasOwn(a, name) ? "added" : !Object.hasOwn(b, name) ? "removed" : "changed",
      },
    ];
  });
}

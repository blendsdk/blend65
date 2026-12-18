import {
  comparisonFingerprint,
  fingerprint,
  summarize,
  validRecord,
} from "./vice-fingerprint-store.mjs";
import {
  ENVIRONMENT_BOOKKEEPING,
  environmentDifferences,
  environmentIdentity,
} from "./vice-fingerprint-environment-policy.mjs";

/** Explain differences without treating observed emulator-state feedback as host bookkeeping. */
function mismatchReason(previous, current) {
  const environment = environmentDifferences(
    previous.environment,
    current.environment,
    true,
  ).filter((entry) => !Object.hasOwn(ENVIRONMENT_BOOKKEEPING, entry.name));
  if (environment.length)
    return `different inherited environment (${environment.map((entry) => `${entry.name}: ${entry.kind}`).join(", ")})`;
  const a = { ...previous.components };
  const b = { ...current.components };
  if (previous.environment) a.environment = fingerprint(environmentIdentity(previous.environment));
  if (current.environment) b.environment = fingerprint(environmentIdentity(current.environment));
  const keys = new Set([...Object.keys(previous.components), ...Object.keys(current.components)]);
  const changed = [...keys].filter((key) => a[key] !== b[key]);
  const writes = ["writeMemory", "writeIo"].filter((method) =>
    changed.includes(`monitor:${method}:arg1`),
  );
  if (writes.length) return `different emulator input bytes (${writes.join(", ")} payload)`;
  const checkpoints = ["setExecuteCheckpoint", "setStoreCheckpoint", "setLoadCheckpoint"].filter(
    (method) => changed.includes(`monitor:${method}:arg0`),
  );
  if (checkpoints.length)
    return `different emulator checkpoint addresses (${checkpoints.join(", ")})`;
  const methods = changed
    .filter((key) => /^monitor:[^:]+$/u.test(key))
    .map((key) => key.slice("monitor:".length));
  if (methods.length) return `different monitor requests (${methods.join(", ")})`;
  return changed.length
    ? `different captured inputs (${changed.sort().join(", ")})`
    : "no previous passing fingerprint matches";
}

/**
 * Explain every unmatched latest-run journey against the nearest earlier passing
 * journey with the same logical identity. This is reporting only: neither the
 * stored fingerprint is not rewritten; the documented environment comparison
 * policy is applied equally to current and prior value-free diagnostics.
 * @example explainNonReusable(records, "second-run")
 */
export function explainNonReusable(records, run) {
  const valid = records.filter(validRecord);
  const latest = summarize(valid, run).run;
  const starts = new Map();
  for (const record of valid)
    starts.set(record.run, Math.min(starts.get(record.run) ?? Infinity, record.startedAt));
  const cutoff = starts.get(latest) ?? 0;
  const previous = new Map();
  const passing = new Set();
  for (const record of valid) {
    if (
      record.run === latest ||
      starts.get(record.run) >= cutoff ||
      record.outcome !== "pass" ||
      record.eligibility !== "eligible"
    )
      continue;
    passing.add(comparisonFingerprint(record));
    const former = previous.get(record.journey);
    if (!former || former.startedAt < record.startedAt) previous.set(record.journey, record);
  }
  return valid
    .filter((record) => record.run === latest)
    .flatMap((record) => {
      if (record.eligibility !== "eligible")
        return [{ journey: record.journey, reason: record.reason }];
      if (passing.has(comparisonFingerprint(record))) return [];
      const earlier = previous.get(record.journey);
      return [
        {
          journey: record.journey,
          reason: earlier ? mismatchReason(earlier, record) : "no previous passing journey",
        },
      ];
    });
}

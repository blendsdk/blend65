import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { filesForTier } from "../test/test-tiers.ts";
import { fingerprintDirectory, readRecords } from "../test/m1/vice-fingerprint-store.mjs";
import { readReuseAllowlist } from "../test/m1/vice-reuse-allowlist.mjs";

/**
 * Use each file's latest recorded live run once, never sum repeated pilots.
 * Report timing coverage explicitly: a few observed files are not a full-suite
 * denominator. Preparation and files outside the current inventory are excluded.
 */
export function reuseCoverage(records, allowlist, inventory) {
  const files = new Set(inventory);
  const groups = new Map();
  for (const record of records) {
    if (
      !files.has(record.file) ||
      record.phase === "prepare" ||
      !Number.isFinite(record.milliseconds) ||
      record.milliseconds < 0
    )
      continue;
    const key = `${record.file}:${record.run}`;
    const group = groups.get(key) ?? { file: record.file, start: 0, milliseconds: 0 };
    group.start = Math.max(group.start, record.startedAt);
    group.milliseconds += record.milliseconds;
    groups.set(key, group);
  }
  const latest = new Map();
  for (const group of groups.values())
    if (!latest.has(group.file) || latest.get(group.file).start < group.start)
      latest.set(group.file, group);
  const total = [...latest.values()].reduce((sum, group) => sum + group.milliseconds, 0);
  const listed = [...latest.values()].filter((group) => allowlist.has(group.file));
  const listedMilliseconds = listed.reduce((sum, group) => sum + group.milliseconds, 0);
  return {
    inventoryFiles: inventory.length,
    listedFiles: [...allowlist.keys()].filter((file) => files.has(file)).length,
    timedFiles: latest.size,
    listedTimedFiles: listed.length,
    timingCoverageComplete: latest.size === files.size,
    lastRecordedMilliseconds: total,
    listedMilliseconds,
    shareOfRecordedTime: total ? listedMilliseconds / total : null,
    fullTierTimeShare: latest.size === files.size && total ? listedMilliseconds / total : null,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(
      JSON.stringify(
        reuseCoverage(
          await readRecords(await fingerprintDirectory(process.cwd())),
          await readReuseAllowlist(process.cwd()),
          filesForTier("vice"),
        ),
        null,
        2,
      ),
    );
  } catch {
    console.error("Timing coverage unavailable; no full-tier time share may be inferred.");
    process.exitCode = 1;
  }
}

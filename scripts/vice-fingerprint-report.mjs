import { fileURLToPath } from "node:url";
import {
  fingerprintDirectory,
  readRecords,
  summarize,
} from "../test/m1/vice-fingerprint-store.mjs";
import { explainNonReusable } from "../test/m1/vice-fingerprint-comparison.mjs";

/**
 * Print report-only journey overlap. To group several test commands into one run,
 * give them the same VICE_FINGERPRINT_RUN_ID and report with --run <that-id>.
 * @example node scripts/vice-fingerprint-report.mjs --run pilot-second
 */
async function main() {
  const args = process.argv.slice(2);
  if (
    args.length !== 0 &&
    (args.length !== 2 || args[0] !== "--run" || !/^[a-zA-Z0-9-]{1,100}$/u.test(args[1]))
  )
    throw new Error("Usage: vice-fingerprint-report.mjs [--run ID]");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const directory = await fingerprintDirectory(root);
  const records = await readRecords(directory);
  const result = summarize(records, args[1]);
  console.log(`VICE fingerprints (report only), run ${result.run}`);
  console.log(`journeys total: ${result.total}`);
  console.log(`fingerprinted: ${result.fingerprinted}`);
  console.log(`ineligible: ${result.ineligible}`);
  console.log(`not fingerprinted: ${result.notFingerprinted}`);
  console.log(`identical to a previous pass: ${result.identical}`);
  console.log(`identical emulator time: ${(result.identicalMilliseconds / 1000).toFixed(3)} s`);
  const reasons = new Map();
  for (const item of explainNonReusable(records, result.run))
    reasons.set(item.reason, (reasons.get(item.reason) ?? 0) + 1);
  for (const [reason, count] of reasons) console.log(`not reusable: ${count} — ${reason}`);
}

main().catch(() => {
  console.error(
    "VICE fingerprint report unavailable (invalid arguments or inaccessible evidence).",
  );
  process.exitCode = 1;
});

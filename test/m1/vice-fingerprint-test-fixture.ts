import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach } from "vitest";

const owned: string[] = [];

/** Create an owned non-hidden scratch tree, never the user's report directory. */
export async function fingerprintFixture(): Promise<string> {
  const scratch = process.env.CODEOPS_TMPDIR || tmpdir();
  const root = await mkdtemp(join(scratch, "fingerprint-unit-"));
  owned.push(root);
  return root;
}

afterEach(async () => {
  for (const root of owned.splice(0)) await rm(root, { recursive: true, force: true });
});

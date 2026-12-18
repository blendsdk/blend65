import { lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safePath } from "./vice-fingerprint-store.mjs";

/** Tagged entries prevent a real PATH filename from colliding with the report placeholder. */
export type CapturedPathEntry =
  | {
      /** An untouched PATH element, including an empty one. */
      readonly kind: "literal";
      /** Original spelling; do not resolve or canonicalize it. */
      readonly value: string;
    }
  | {
      /** Fixed report placeholder, distinct from every possible literal filename. */
      readonly kind: "yarn-invocation-shims";
    };

/** Proof applies only to the exact PATH value inspected before launch. */
export interface PathNormalization {
  /** Original value, checked again at the actual environment-capture boundary. */
  readonly original: string | undefined;
  /** Ordered entries with proved empty-of-emulator shims replaced; absent means retain raw PATH. */
  readonly entries: readonly CapturedPathEntry[] | undefined;
}

/**
 * Replace only os.tmpdir()/yarn--<digits>-<decimal> directories which contain
 * neither admitted emulator spelling. Yarn regenerates these Node/Yarn shim
 * locations per invocation; they cannot select x64sc when both names are absent,
 * and the actual resolved emulator contents are captured independently.
 * Never modify the child environment, any other entry, or PATH ordering.
 */
export async function normalizeCapturedPath(path: string | undefined): Promise<PathNormalization> {
  if (path === undefined) return { original: path, entries: undefined };
  const prefix = join(tmpdir(), "yarn--");
  let changed = false;
  const entries: CapturedPathEntry[] = [];
  for (const entry of path.split(":")) {
    let replace = false;
    if (entry.startsWith(prefix) && /^\d+-\d+\.\d+$/u.test(entry.slice(prefix.length))) {
      try {
        await safePath(entry);
        if ((await lstat(entry)).isDirectory()) {
          replace = true;
          // Any entry with either name refuses normalization, even a symlink or
          // non-executable. Unknown I/O failures also keep the raw PATH entry.
          for (const name of ["x64sc", "x64sc.exe"]) {
            try {
              await lstat(join(entry, name));
              replace = false;
            } catch (error) {
              if (
                !error ||
                typeof error !== "object" ||
                !("code" in error) ||
                error.code !== "ENOENT"
              )
                replace = false;
            }
          }
        }
      } catch {
        replace = false;
      }
    }
    if (replace) {
      changed = true;
      entries.push({ kind: "yarn-invocation-shims" });
    } else entries.push({ kind: "literal", value: entry });
  }
  return { original: path, entries: changed ? entries : undefined };
}

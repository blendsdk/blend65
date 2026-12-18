import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { environmentIdentity } from "./vice-fingerprint-environment-policy.mjs";
import { openAnchoredDirectory, openAnchoredInput } from "./vice-fingerprint-files.mjs";

/** Storage and input interpretation versions are part of every digest. */
export const FINGERPRINT_VERSION = 6;
const MAX_RECORD_BYTES = 65_536;
const MAX_RECORDS = 20_000;
const HASH = /^[a-f0-9]{64}$/u;
const ID = /^[a-zA-Z0-9-]{1,100}$/u;

/** Encode values without object-key order or undefined/empty-string collisions. */
export function canonical(value) {
  if (value === undefined) return ["unset"];
  if (value instanceof Uint8Array) return ["bytes", Buffer.from(value).toString("hex")];
  if (Array.isArray(value)) return ["array", value.map(canonical)];
  if (value !== null && typeof value === "object")
    return [
      "object",
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    ];
  if (typeof value === "number" && !Number.isFinite(value))
    throw new TypeError("Fingerprint numbers must be finite");
  if (value === null || ["string", "boolean", "number"].includes(typeof value))
    return [typeof value, value];
  throw new TypeError("Unsupported fingerprint value");
}

/**
 * Hash exact input bytes and logical identities, never compiler implementation.
 * @example fingerprint({ artifacts: [{ name: "program.prg", bytes }] })
 */
export function fingerprint(inputs) {
  return createHash("sha256")
    .update(JSON.stringify(canonical({ version: FINGERPRINT_VERSION, inputs })))
    .digest("hex");
}

/** Recompare saved inputs under the documented environment policy without rewriting their records. */
export function comparisonFingerprint(record) {
  if (!record.environment) return record.fingerprint;
  return fingerprint({
    ...record.components,
    environment: fingerprint(environmentIdentity(record.environment)),
  });
}

/** Validate bounded, value-free environment diagnostics. */
function validEnvironment(value) {
  return (
    value === null ||
    (value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).sort().join(",") === "normalized,saltId,variables" &&
      value.normalized &&
      typeof value.normalized === "object" &&
      !Array.isArray(value.normalized) &&
      Object.keys(value.normalized).every((name) => name === "PATH") &&
      Object.values(value.normalized).every(
        (digest) => typeof digest === "string" && HASH.test(digest),
      ) &&
      (!Object.hasOwn(value.normalized, "PATH") || Object.hasOwn(value.variables ?? {}, "PATH")) &&
      typeof value.saltId === "string" &&
      HASH.test(value.saltId) &&
      value.variables &&
      typeof value.variables === "object" &&
      !Array.isArray(value.variables) &&
      Object.keys(value.variables).length <= 1024 &&
      Object.entries(value.variables).every(
        ([name, digest]) =>
          /^[^\u0000-\u001f\u007f=]{1,256}$/u.test(name) &&
          typeof digest === "string" &&
          HASH.test(digest),
      ))
  );
}

/** Refuse hidden, credential and symlink paths before performing file operations. */
export async function safePath(path, allowMissing = false) {
  const absolute = resolve(path);
  const parts = absolute.split(sep).filter(Boolean);
  if (
    parts.some(
      (part) =>
        part.startsWith(".") ||
        /^(?:id_rsa.*|credentials?|secrets?)$|\.(?:pem|key|p12|pfx|crt|cer)$/iu.test(part),
    )
  )
    throw new Error("Protected fingerprint path");
  let current = sep;
  for (const part of parts) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error("Symlink fingerprint path");
    } catch (error) {
      if (allowMissing && error?.code === "ENOENT") return absolute;
      throw error;
    }
  }
  return absolute;
}

/** Select a private worktree-local scratch directory; no home or OS-temp fallback. */
export async function fingerprintDirectory(root, scratch = process.env.CODEOPS_TMPDIR) {
  if (!scratch) throw new Error("Fingerprint persistence unavailable without runtime scratch");
  const worktree = await realpath(root);
  const scratchRoot = join(worktree, "codeops", "tmp");
  const base = resolve(scratch);
  const inside = relative(scratchRoot, base);
  if (inside.startsWith("..") || inside.startsWith(sep))
    throw new Error("Fingerprint scratch must belong to this worktree");
  const directory = await safePath(join(base, "vice-fingerprints"), true);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await safePath(directory);
  const metadata = await lstat(directory);
  if (
    !metadata.isDirectory() ||
    (metadata.mode & 0o077) !== 0 ||
    (process.getuid && metadata.uid !== process.getuid())
  )
    throw new Error("Fingerprint directory must be private");
  return directory;
}

/** Accept only the complete, bounded report schema, including unknown outcomes. */
export function validRecord(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") ===
      "components,eligibility,environment,execution,file,fingerprint,id,journey,milliseconds,outcome,phase,prelaunch,reason,run,startedAt,testId,version" &&
    typeof value.file === "string" &&
    value.file.length <= 2048 &&
    typeof value.testId === "string" &&
    value.testId.length <= 1024 &&
    ["observe", "prepare", "execute"].includes(value.phase) &&
    ["completed", "failed", "not-run"].includes(value.execution) &&
    (value.prelaunch === null ||
      (typeof value.prelaunch === "string" && HASH.test(value.prelaunch))) &&
    validEnvironment(value.environment) &&
    value.components !== null &&
    typeof value.components === "object" &&
    !Array.isArray(value.components) &&
    Object.keys(value.components).length <= 128 &&
    Object.entries(value.components).every(
      ([name, hash]) =>
        name.length > 0 && name.length <= 256 && typeof hash === "string" && HASH.test(hash),
    ) &&
    value.version === FINGERPRINT_VERSION &&
    typeof value.id === "string" &&
    ID.test(value.id) &&
    typeof value.run === "string" &&
    ID.test(value.run) &&
    typeof value.journey === "string" &&
    value.journey.length <= 2048 &&
    ["eligible", "ineligible", "not-fingerprinted"].includes(value.eligibility) &&
    typeof value.reason === "string" &&
    value.reason.length <= 2048 &&
    (value.eligibility === "eligible"
      ? typeof value.fingerprint === "string" && HASH.test(value.fingerprint) && value.reason === ""
      : value.fingerprint === null && value.reason.length > 0) &&
    ["pass", "fail", "unknown"].includes(value.outcome) &&
    Number.isSafeInteger(value.startedAt) &&
    value.startedAt > 0 &&
    Number.isFinite(value.milliseconds) &&
    value.milliseconds >= 0
  );
}

/** Atomically publish one independent record; callers suppress report-only I/O errors. */
export async function writeRecord(directory, record) {
  if (!validRecord(record)) throw new TypeError("Invalid fingerprint record");
  await safePath(directory);
  const temporary = join(directory, `pending-${randomUUID()}`);
  const target = join(directory, `record-${record.id}.json`);
  const text = JSON.stringify(record);
  if (Buffer.byteLength(text) > MAX_RECORD_BYTES)
    throw new RangeError("Fingerprint record too large");
  const file = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    if (!(await file.stat()).isFile()) throw new Error("Invalid report descriptor");
    await file.writeFile(text);
    await file.close();
    await safePath(target, true);
    await rename(temporary, target);
  } finally {
    await file.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
}

/** Read through pinned directory descriptors, never through a replaceable ancestor pathname. */
export async function readFingerprintInput(path, maximumBytes) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes <= 0 || maximumBytes > 16 * 1024 * 1024)
    throw new RangeError("Invalid input read bound");
  const { file, metadata: expected } = await openAnchoredInput(path);
  try {
    const actual = await file.stat();
    if (
      !actual.isFile() ||
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      actual.size !== expected.size ||
      actual.mtimeMs !== expected.mtimeMs ||
      actual.ctimeMs !== expected.ctimeMs ||
      actual.size > maximumBytes
    )
      throw new Error("Unproved input descriptor");
    const bytes = Buffer.alloc(actual.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const final = await file.stat();
    if (
      length !== actual.size ||
      final.size !== actual.size ||
      final.mtimeMs !== actual.mtimeMs ||
      final.ctimeMs !== actual.ctimeMs
    )
      throw new Error("Input changed while reading");
    return bytes.subarray(0, length);
  } finally {
    await file.close();
  }
}

/**
 * Read or atomically publish a private per-store salt. Exclusive linking lets
 * concurrent writers share the first complete salt without ever replacing it.
 * Corrupt or permissive existing salt files fail closed, never silently rotate.
 */
export async function loadEnvironmentSalt(directory) {
  await safePath(directory);
  const owner = await lstat(directory);
  if (
    !owner.isDirectory() ||
    (owner.mode & 0o077) !== 0 ||
    (process.getuid && owner.uid !== process.getuid())
  )
    throw new Error("Unproved salt directory");
  const path = join(directory, "environment-salt");
  const read = async () => {
    await safePath(path);
    const metadata = await lstat(path);
    if ((metadata.mode & 0o077) !== 0 || (process.getuid && metadata.uid !== process.getuid()))
      throw new Error("Unproved salt permissions");
    const bytes = await readFingerprintInput(path, 32);
    if (bytes.length !== 32) throw new Error("Invalid environment salt");
    return bytes;
  };
  // Publishing a hard link and removing its temporary name changes ctime but
  // never salt bytes. Retry only descriptor-snapshot races, not permission,
  // corruption or symlink failures.
  const stableRead = async () => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await read();
      } catch (error) {
        if (
          attempt >= 3 ||
          !["Input changed while reading", "Unproved input descriptor"].includes(error?.message)
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    }
  };
  try {
    return await stableRead();
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const temporary = join(directory, `pending-environment-salt-${randomUUID()}`);
  const file = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await file.writeFile(randomBytes(32));
    await file.close();
    try {
      await link(temporary, path);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
  } finally {
    await file.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
  return stableRead();
}

/** Ignore corrupt, oversized, unsupported or symlinked records with bounded reads. */
export async function readRecords(directory) {
  const records = [];
  const parent = await openAnchoredDirectory(directory);
  let entries;
  try {
    entries = await readdir(`/proc/self/fd/${parent.fd}`, { withFileTypes: true });
  } finally {
    await parent.close();
  }
  if (entries.length > MAX_RECORDS) throw new RangeError("Fingerprint record limit exceeded");
  for (const entry of entries) {
    if (!entry.isFile() || !/^record-[a-zA-Z0-9-]+\.json$/u.test(entry.name)) continue;
    try {
      const bytes = await readFingerprintInput(join(directory, entry.name), MAX_RECORD_BYTES);
      const record = JSON.parse(bytes.toString("utf8"));
      if (validRecord(record)) records.push(record);
    } catch {
      // Private scratch is evidence, not authority. Malformed evidence is ignored.
    }
  }
  return records;
}

/** Compare the latest run with strictly earlier passing journeys, not unknowns. */
export function summarize(records, run) {
  const valid = records.filter(validRecord);
  const runs = [...new Set(valid.map((record) => record.run))];
  const start = (id) =>
    Math.min(...valid.filter((record) => record.run === id).map((r) => r.startedAt));
  const latest = run ?? runs.sort((a, b) => start(b) - start(a) || a.localeCompare(b))[0];
  const current = valid.filter((record) => record.run === latest);
  const previous = new Set(
    valid
      .filter(
        (record) =>
          record.run !== latest &&
          start(record.run) < start(latest) &&
          record.outcome === "pass" &&
          record.eligibility === "eligible",
      )
      .map(comparisonFingerprint),
  );
  const identical = current.filter(
    (record) => record.eligibility === "eligible" && previous.has(comparisonFingerprint(record)),
  );
  return {
    run: latest ?? "none",
    total: current.length,
    fingerprinted: current.filter((r) => r.eligibility === "eligible").length,
    ineligible: current.filter((r) => r.eligibility === "ineligible").length,
    notFingerprinted: current.filter((r) => r.eligibility === "not-fingerprinted").length,
    identical: identical.length,
    identicalMilliseconds: identical.reduce((sum, record) => sum + record.milliseconds, 0),
  };
}

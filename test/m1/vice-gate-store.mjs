import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { openAnchoredDirectory } from "./vice-fingerprint-files.mjs";
import { readFingerprintInput } from "./vice-fingerprint-store.mjs";
import { validFileRun, validViceFile } from "./vice-gate-selection.mjs";

/** Store one exact file's provenance without embedding its path in a filename. */
export function gateStateName(file) {
  if (!validViceFile(file)) throw new Error("Invalid gate file");
  return `gate-pass-${createHash("sha256").update(file).digest("hex")}.json`;
}

/** Atomic, owner-anchored JSON output used only by the explicit gate reporter and scripts. */
export async function writeGateJson(directory, name, data) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,150}$/u.test(name)) throw new Error("Invalid gate output");
  const text = JSON.stringify(data);
  if (Buffer.byteLength(text) > 4_194_304) throw new Error("Gate output limit exceeded");
  const parent = await openAnchoredDirectory(directory);
  const root = `/proc/self/fd/${parent.fd}`;
  const temporary = `${root}/pending-gate-${randomUUID()}`;
  let file;
  try {
    file = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    await file.writeFile(text);
    await file.close();
    await rename(temporary, `${root}/${name}`);
  } finally {
    await file?.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    await parent.close();
  }
}

/** Unknown, corrupt or missing state always means selection, never an assumed pass. */
export async function readGateJson(directory, name) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,150}$/u.test(name)) throw new Error("Invalid gate output");
  try {
    return JSON.parse(
      (await readFingerprintInput(join(directory, name), 4_194_304)).toString("utf8"),
    );
  } catch {
    return null;
  }
}

/** Validate all saved baseline and variance evidence before trusting its shape. */
export async function readFileState(directory, file) {
  const state = await readGateJson(directory, gateStateName(file));
  if (
    !state ||
    state.version !== 1 ||
    state.file !== file ||
    !validFileRun(state.lastAttempt) ||
    state.lastAttempt.file !== file ||
    (state.lastPass !== null && (!validFileRun(state.lastPass) || state.lastPass.file !== file)) ||
    !Array.isArray(state.unstable) ||
    state.unstable.length > 10_000 ||
    !state.unstable.every((value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value)) ||
    typeof state.exhausted !== "boolean" ||
    !Array.isArray(state.observations) ||
    state.observations.length > 10_000 ||
    !state.observations.every(
      (item) =>
        item &&
        typeof item.id === "string" &&
        item.id.length <= 2048 &&
        typeof item.prelaunch === "string" &&
        /^[a-f0-9]{64}$/u.test(item.prelaunch) &&
        typeof item.runtime === "string" &&
        /^[a-f0-9]{64}$/u.test(item.runtime),
    )
  )
    return null;
  return state;
}

import { constants, closeSync, fstatSync, lstatSync, openSync } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { resolve, sep } from "node:path";

const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const INPUT_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** Validate names before any filesystem access; never probe a protected component. */
function components(path) {
  if (process.platform !== "linux") throw new Error("Anchored input capture unavailable");
  const parts = resolve(path).split(sep).filter(Boolean);
  if (
    parts.length > 128 ||
    parts.some(
      (part) =>
        part.startsWith(".") ||
        /^(?:id_rsa.*|credentials?|secrets?)$|\.(?:pem|key|p12|pfx|crt|cer)$/iu.test(part),
    )
  )
    throw new Error("Protected or unbounded input path");
  return parts;
}

/** Root and intermediate directories must belong to root or the current user. */
function trustedDirectory(metadata, root = false) {
  if (
    !metadata.isDirectory() ||
    (root ? metadata.uid !== 0 : metadata.uid !== 0 && metadata.uid !== process.getuid())
  )
    throw new Error("Unproved directory owner");
}

/** The expected final component must be a regular file owned by a trusted user. */
function trustedFile(metadata) {
  if (!metadata.isFile() || (metadata.uid !== 0 && metadata.uid !== process.getuid()))
    throw new Error("Unproved input owner or type");
}

/** Check the opened file against the descriptor-relative lookup, before reading bytes. */
function sameFile(expected, actual) {
  trustedFile(actual);
  if (
    actual.dev !== expected.dev ||
    actual.ino !== expected.ino ||
    actual.size !== expected.size ||
    actual.mtimeMs !== expected.mtimeMs ||
    actual.ctimeMs !== expected.ctimeMs
  )
    throw new Error("Input replaced before opening");
}

/**
 * Node has no openat API. On Linux, a kernel-owned /proc/self/fd reference provides
 * the same pinned-parent lookup: renaming an ancestor cannot redirect it.
 * O_NOFOLLOW applies to each next component, not only to the final filename.
 */
async function directory(parts) {
  let current = await open("/", DIRECTORY_FLAGS);
  try {
    trustedDirectory(await current.stat(), true);
    for (const part of parts) {
      const next = await open(`/proc/self/fd/${current.fd}/${part}`, DIRECTORY_FLAGS);
      try {
        trustedDirectory(await next.stat());
      } catch (error) {
        await next.close();
        throw error;
      }
      const previous = current;
      current = next;
      await previous.close();
    }
    return current;
  } catch (error) {
    await current.close().catch(() => {});
    throw error;
  }
}

/** Synchronous traversal uses the same pinned-parent and owner checks for import scanning. */
function directorySync(parts) {
  let current = openSync("/", DIRECTORY_FLAGS);
  try {
    trustedDirectory(fstatSync(current), true);
    for (const part of parts) {
      const next = openSync(`/proc/self/fd/${current}/${part}`, DIRECTORY_FLAGS);
      try {
        trustedDirectory(fstatSync(next));
      } catch (error) {
        closeSync(next);
        throw error;
      }
      const previous = current;
      current = next;
      closeSync(previous);
    }
    return current;
  } catch (error) {
    closeSync(current);
    throw error;
  }
}

/** Open a directory for descriptor-relative enumeration; caller must close the handle. */
export async function openAnchoredDirectory(path) {
  return directory(components(path));
}

/** Open an ordinary input without following any user-controlled ancestor; caller closes the file. */
export async function openAnchoredInput(path) {
  const parts = components(path);
  const leaf = parts.pop();
  if (!leaf) throw new Error("Missing input filename");
  const parent = await directory(parts);
  let file;
  try {
    const name = `/proc/self/fd/${parent.fd}/${leaf}`;
    const metadata = await lstat(name);
    trustedFile(metadata);
    file = await open(name, INPUT_FLAGS);
    sameFile(metadata, await file.stat());
    return { file, metadata };
  } catch (error) {
    await file?.close().catch(() => {});
    throw error;
  } finally {
    await parent.close();
  }
}

/** Open a dependency with identical no-follow checks; caller must close its descriptor. */
export function openAnchoredInputSync(path) {
  const parts = components(path);
  const leaf = parts.pop();
  if (!leaf) throw new Error("Missing input filename");
  const parent = directorySync(parts);
  let descriptor;
  try {
    const name = `/proc/self/fd/${parent}/${leaf}`;
    const metadata = lstatSync(name);
    trustedFile(metadata);
    descriptor = openSync(name, INPUT_FLAGS);
    sameFile(metadata, fstatSync(descriptor));
    return { descriptor, metadata };
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    throw error;
  } finally {
    closeSync(parent);
  }
}

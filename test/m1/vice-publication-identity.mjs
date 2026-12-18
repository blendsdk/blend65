import { createHash } from "node:crypto";
import { fingerprint } from "./vice-fingerprint-store.mjs";

/** Hash exact publication bytes, not a parsed/reformatted approximation. */
export function publicationSha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Replace only the sole top-level generationId JSON string. It names a fresh
 * publication directory, not machine data. All whitespace, other fields and
 * bytes remain significant. A duplicate token or unknown shape fails closed.
 */
export function normalizePublicationManifest(bytes) {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error("Non-UTF-8 publication manifest");
  const original = JSON.parse(text);
  if (
    !original ||
    typeof original !== "object" ||
    Array.isArray(original) ||
    typeof original.generationId !== "string"
  )
    throw new Error("Missing publication identity");
  let depth = 0;
  const matches = [];
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === "{" || character === "[") depth++;
    else if (character === "}" || character === "]") depth--;
    else if (character === '"') {
      const start = index++;
      while (index < text.length) {
        if (text[index] === "\\") index += 2;
        else if (text[index++] === '"') break;
      }
      const end = index;
      const colon = /^\s*:\s*/u.exec(text.slice(end));
      if (depth === 1 && colon && JSON.parse(text.slice(start, end)) === "generationId") {
        const valueStart = end + colon[0].length;
        if (text[valueStart] !== '"') throw new Error("Non-string publication identity");
        let valueEnd = valueStart + 1;
        while (valueEnd < text.length) {
          if (text[valueEnd] === "\\") valueEnd += 2;
          else if (text[valueEnd++] === '"') break;
        }
        matches.push({ start: valueStart, end: valueEnd });
      }
      index = end - 1;
    }
  }
  if (matches.length !== 1) throw new Error("Ambiguous publication identity");
  const { generationId, ...metadata } = original;
  const identity = `generation:${fingerprint(metadata)}`;
  const field = matches[0];
  const content = text.slice(0, field.start) + JSON.stringify(identity) + text.slice(field.end);
  const normalized = Buffer.alloc(Buffer.byteLength(content));
  normalized.write(content);
  return {
    identity,
    generationId,
    normalized,
    rawSha256: publicationSha256(bytes),
    normalizedSha256: publicationSha256(normalized),
  };
}

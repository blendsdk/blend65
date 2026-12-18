import { createHash, createHmac } from "node:crypto";
import { canonical, fingerprint } from "./vice-fingerprint-store.mjs";
import { environmentIdentity } from "./vice-fingerprint-environment-policy.mjs";

/**
 * Capture every inherited variable as a name and a private-store-salted digest.
 * The raw values and salt never enter a record. HMAC also separates equal values
 * under different variable names and makes guesses outside the store useless.
 */
export function captureEnvironment(environment, salt, pathNormalization) {
  try {
    if (!salt || salt.length !== 32) throw new Error("Missing environment salt");
    const digest = (name, value) =>
      createHmac("sha256", salt)
        .update(JSON.stringify(canonical([name, value])))
        .digest("hex");
    const diagnostics = {
      saltId: createHash("sha256").update(salt).digest("hex"),
      variables: Object.fromEntries(
        Object.entries(environment).map(([name, value]) => [name, digest(name, value)]),
      ),
      normalized: {},
    };
    if (
      pathNormalization?.entries &&
      pathNormalization.original === environment.PATH &&
      Object.hasOwn(environment, "PATH")
    )
      diagnostics.normalized.PATH = digest("PATH", ["normalized-path", pathNormalization.entries]);
    return { fingerprint: fingerprint(environmentIdentity(diagnostics)), reason: "", diagnostics };
  } catch {
    return { fingerprint: null, reason: "runtime environment not closed", diagnostics: null };
  }
}

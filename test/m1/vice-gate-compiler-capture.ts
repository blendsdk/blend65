import { createHash } from "node:crypto";
import { isPromise, isProxy } from "node:util/types";
import { fingerprint } from "./vice-fingerprint-store.mjs";
import { isVicePreparation } from "./vice-gate-mode.js";
import {
  compilerArtifactProof,
  needsPublicationProof,
  normalizeCompilerResult,
} from "./vice-compiler-normalization.mjs";

/** Exact consumed bytes retained by the existing artifact reader. */
export interface CompilerArtifactFile {
  /** Logical output name, not a temporary publication path. */
  readonly name: string;
  /** Complete consumed bytes. */
  readonly bytes: Buffer;
}

/**
 * Detach the reader's private byte snapshots from Node's allocation pool. The
 * pool outside a file's view is not an artifact and is never read or hashed.
 * The complete file bytes and all entry properties are retained.
 */
export function compilerArtifactSnapshot(result: unknown, files: readonly CompilerArtifactFile[]) {
  return {
    result,
    files: files.map((entry) => {
      if (isProxy(entry)) throw new Error("Opaque artifact snapshot");
      const properties = Object.getOwnPropertyDescriptors(entry);
      if (
        Reflect.ownKeys(entry).some((key) => {
          const property = Object.getOwnPropertyDescriptor(entry, key);
          return !property || !("value" in property);
        })
      )
        throw new Error("Opaque artifact snapshot");
      const original: unknown = properties.bytes?.value;
      if (!Buffer.isBuffer(original) || isProxy(original))
        throw new Error("Opaque artifact snapshot");
      const bytes = Buffer.alloc(original.byteLength);
      bytes.set(original);
      return Object.defineProperties(Object.create(Object.getPrototypeOf(entry)), {
        ...properties,
        bytes: { ...properties.bytes, value: bytes },
      });
    }),
  };
}

/** One complete result digest; no result values or diagnostic text are persisted. */
export interface CompilerCallDigest {
  /** Public API or harness boundary which produced the result. */
  readonly api: string;
  /** Return versus original thrown/rejected value. */
  outcome: "return" | "throw";
  /** Complete result digest, absent when capture is unsupported. */
  digest: string | null;
  /** Separate policy candidate; raw values remain in digest. */
  normalizedDigest?: string | null;
}

/** Detached file-wide compiler evidence, transported through native reporter metadata. */
export interface CompilerEvidence {
  /** Interpretation version, not a compiler version. */
  readonly version: 1;
  /** Every call finished, every result was supported, and build artifacts were captured. */
  readonly complete: boolean;
  /** Start-ordered results, including calls made outside emulator callbacks. */
  readonly calls: readonly CompilerCallDigest[];
  /** Aggregate key over every complete result; transient fields remain significant. */
  readonly digest: string | null;
  /** Aggregate candidate usable only by an explicitly reviewed normalization policy. */
  readonly normalizedDigest?: string | null;
  /** Bounded fixed reasons, never exception or result text. */
  readonly reasons: readonly string[];
}

/**
 * Hash complete supported values without invoking getters or persisting values.
 * Class instances, functions and symbols are not guessed at: the file becomes
 * ineligible. Cycles, shared references, property flags and binary data survive.
 */
export function digestCompilerResult(value: unknown): string {
  const hash = createHash("sha256");
  const seen = new Map<object, number>();
  let bytes = 0;
  let nodes = 0;
  const put = (text: string | Uint8Array) => {
    bytes += Buffer.byteLength(text);
    if (bytes > 16 * 1024 * 1024) throw new Error("Result byte limit");
    hash.update(`${Buffer.byteLength(text)}:`).update(text);
  };
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 100_000 || depth > 64) throw new Error("Result structure limit");
    if (item === null) {
      put("null");
      return;
    }
    if (typeof item !== "object") {
      if (["function", "symbol"].includes(typeof item)) throw new Error("Opaque compiler value");
      put(
        `${typeof item}:${typeof item === "number" && Object.is(item, -0) ? "-0" : String(item)}`,
      );
      return;
    }
    if (isProxy(item)) throw new Error("Opaque compiler proxy");
    const former = seen.get(item);
    if (former !== undefined) {
      put(`reference:${former}`);
      return;
    }
    seen.set(item, seen.size);
    if (item instanceof Uint8Array) {
      if (
        ![Uint8Array.prototype, Buffer.prototype].includes(Object.getPrototypeOf(item)) ||
        item.byteOffset !== 0 ||
        item.buffer.byteLength !== item.byteLength
      )
        throw new Error("Unproved binary backing storage");
      if (Reflect.ownKeys(item).some((key) => typeof key !== "string" || !/^\d+$/u.test(key)))
        throw new Error("Extended binary result");
      put(Buffer.isBuffer(item) ? "buffer" : "uint8-array");
      put(item);
      return;
    }
    if (
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== null &&
      !Array.isArray(item)
    )
      throw new Error("Opaque compiler object");
    put(
      Array.isArray(item)
        ? "array"
        : Object.getPrototypeOf(item) === null
          ? "null-object"
          : "object",
    );
    const keys = Reflect.ownKeys(item);
    if (keys.some((key) => typeof key !== "string")) throw new Error("Symbol result property");
    for (const key of keys.sort((a, b) => String(a).localeCompare(String(b)))) {
      const property = Object.getOwnPropertyDescriptor(item, key);
      if (!property || !("value" in property)) throw new Error("Accessor compiler result");
      put(String(key));
      put(`${property.enumerable}:${property.configurable}:${property.writable}`);
      const content: unknown = property.value;
      visit(content, depth + 1);
    }
  };
  visit(value, 0);
  return hash.digest("hex");
}

/**
 * Capture all public results and known harness cache/artifact results in one
 * isolated file. Observation never changes return values, promises or errors.
 * @example const compiler = capture.wrap("@blend65/compiler", originalExports);
 */
export function createCompilerCapture() {
  const calls: CompilerCallDigest[] = [];
  const reasons = new Set<string>();
  const pending = new Set<Promise<unknown>>();
  const artifactsNeeded = new Set<object>();
  const proofs = new WeakMap<object, ReturnType<typeof compilerArtifactProof>>();
  const publicationEntries = new WeakMap<object, CompilerCallDigest[]>();
  let rootObserved = false;
  const unobserved = (reason: string) => {
    reasons.add(reason);
  };
  const settle = (entry: CompilerCallDigest, value: unknown, outcome: "return" | "throw") => {
    try {
      entry.digest = digestCompilerResult(value);
      entry.normalizedDigest = null;
      try {
        if (outcome === "return" && needsPublicationProof(entry.api, value)) {
          if (value !== null && typeof value === "object") {
            const entries = publicationEntries.get(value) ?? [];
            entries.push(entry);
            publicationEntries.set(value, entries);
            if (proofs.has(value))
              entry.normalizedDigest = digestCompilerResult(
                normalizeCompilerResult(entry.api, value, proofs.get(value)),
              );
          }
        } else
          entry.normalizedDigest =
            outcome === "return"
              ? digestCompilerResult(normalizeCompilerResult(entry.api, value, undefined))
              : entry.digest;
      } catch {
        // No guessed normalization: raw capture remains useful, while policy
        // users must select the file if the separate candidate is unavailable.
      }
      if (outcome === "return" && value !== null && typeof value === "object") {
        const generation: unknown = Object.getOwnPropertyDescriptor(value, "generation")?.value;
        if (
          generation !== null &&
          typeof generation === "object" &&
          typeof Object.getOwnPropertyDescriptor(generation, "directory")?.value === "string"
        )
          artifactsNeeded.add(value);
      }
    } catch {
      unobserved("complete compiler result unavailable");
    }
  };
  const recordValue = (api: string, value: unknown, outcome: "return" | "throw"): void => {
    if (calls.length >= 10_000 || !/^[a-zA-Z0-9@/_.:-]{1,160}$/u.test(api)) {
      unobserved("compiler observation limit");
      return;
    }
    const entry: CompilerCallDigest = { api, outcome, digest: null };
    calls.push(entry);
    if (isPromise(value) && outcome === "return") {
      const observer: Promise<unknown> = Promise.prototype.then.call(
        value,
        (result: unknown) => {
          settle(entry, result, "return");
          pending.delete(observer);
        },
        (error: unknown) => {
          entry.outcome = "throw";
          settle(entry, error, "throw");
          pending.delete(observer);
        },
      );
      pending.add(observer);
    } else settle(entry, value, outcome);
  };
  const record = (api: string, value: unknown, outcome: "return" | "throw" = "return"): void => {
    try {
      recordValue(api, value, outcome);
    } catch {
      unobserved("compiler observation unavailable");
    }
  };
  return {
    /** Observe a returned object, helper result or original thrown value. */
    record,
    /** Record a boundary the dedicated runtime cannot observe completely. */
    unobserved,
    /** Record every sidecar/artifact object read by the established harness reader. */
    artifacts(built: object, value: unknown, files?: readonly CompilerArtifactFile[]): void {
      let payload: unknown;
      try {
        payload = files ? compilerArtifactSnapshot(value, files) : value;
      } catch {
        unobserved("complete artifact snapshots unavailable");
        return;
      }
      record("helper:readProfileArtifacts", payload);
      artifactsNeeded.delete(built);
      if (files) {
        try {
          const proof = compilerArtifactProof(payload);
          proofs.set(built, proof);
          for (const entry of publicationEntries.get(built) ?? [])
            entry.normalizedDigest = digestCompilerResult(
              normalizeCompilerResult(entry.api, built, proof),
            );
        } catch {
          /* An unsupported publication has no normalized candidate. */
        }
      }
    },
    /** Wrap every public callable while preserving its exact result and promise identity. */
    wrap<T extends object>(namespace: string, original: T): T {
      if (namespace === "@blend65/compiler") rootObserved = true;
      for (const [name, value] of Object.entries(original))
        if (typeof value !== "function") record(`${namespace}.${name}`, value);
      const wrappers = new Map<PropertyKey, unknown>();
      return new Proxy(
        { ...original },
        {
          get(target, key, receiver) {
            const value: unknown = Reflect.get(target, key, receiver);
            if (typeof value !== "function") return value;
            if (!wrappers.has(key))
              wrappers.set(
                key,
                new Proxy(value, {
                  apply(method, owner, args) {
                    const api = `${namespace}.${String(key)}`;
                    try {
                      if (key === "runProject" && isVicePreparation()) {
                        unobserved("compiler emulator launch cannot be prepared");
                        throw new Error("Preparation cannot launch a compiler run");
                      }
                      const result: unknown = Reflect.apply(method, owner, args);
                      record(api, result);
                      return result;
                    } catch (error) {
                      record(api, error, "throw");
                      throw error;
                    }
                  },
                  construct(method, args, newTarget) {
                    unobserved("compiler class methods are not fully observed");
                    return Reflect.construct(method, args, newTarget);
                  },
                  get(method, property, owner) {
                    const member: unknown = Reflect.get(method, property, owner);
                    if (
                      !["name", "length", "bind", "apply", "call", "caller", "arguments"].includes(
                        String(property),
                      ) &&
                      member !== undefined
                    )
                      unobserved("compiler callable member is not observed");
                    return member;
                  },
                }),
              );
            return wrappers.get(key);
          },
        },
      );
    },
    /** Bounded completion outside timed test bodies; a timeout disables reuse. */
    async flush(milliseconds = 1000): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.all([...pending]),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.max(0, Math.min(1000, milliseconds)));
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    /** Detached evidence; raw objects and paths never enter the reporter. */
    snapshot(): CompilerEvidence {
      const missing = new Set(reasons);
      if (!rootObserved) missing.add("public compiler observer unavailable");
      if (pending.size) missing.add("unfinished compiler observations");
      if (artifactsNeeded.size) missing.add("compiler artifact result not observed completely");
      if (calls.some((entry) => entry.digest === null)) missing.add("incomplete compiler result");
      const detached = calls.map((entry) => ({ ...entry }));
      return {
        version: 1,
        complete: missing.size === 0,
        calls: detached,
        digest: missing.size
          ? null
          : fingerprint(detached.map(({ api, outcome, digest }) => ({ api, outcome, digest }))),
        normalizedDigest:
          missing.size || detached.some((entry) => !entry.normalizedDigest)
            ? null
            : fingerprint(
                detached.map(({ api, outcome, normalizedDigest }) => ({
                  api,
                  outcome,
                  digest: normalizedDigest,
                })),
              ),
        reasons: [...missing].sort(),
      };
    },
  };
}

let active: ReturnType<typeof createCompilerCapture> | undefined;

/** Activate only in the dedicated entry point; ordinary/release helpers remain no-ops. */
export function startCompilerCapture(): void {
  active = createCompilerCapture();
}

/** The dedicated setup installs its public-API namespace proxies before collection. */
export function compilerCapture() {
  return active;
}

/** Observe a helper-produced return, including cache hits invisible to public build calls. */
export function observeCompilerCall<T>(api: string, call: () => T): T {
  try {
    const result = call();
    active?.record(api, result);
    return result;
  } catch (error) {
    active?.record(api, error, "throw");
    throw error;
  }
}

/** Attach complete artifact evidence to the exact public/cache build result that produced it. */
export function observeCompilerArtifacts(
  built: object,
  artifacts: unknown,
  files: readonly CompilerArtifactFile[],
): void {
  active?.artifacts(built, artifacts, files);
}

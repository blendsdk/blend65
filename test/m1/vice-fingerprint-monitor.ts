import { createHash } from "node:crypto";
import { canonical } from "./vice-fingerprint-store.mjs";

/**
 * Observe calls without changing arguments, return values, promises or errors.
 * The shallow facade is necessary because the real monitor is frozen: a proxy
 * cannot substitute a frozen target's non-configurable method properties.
 * @example const observed = observeMonitor(monitor, recordRequest)
 */
export function observeMonitor<T extends object>(
  monitor: T,
  record: (method: string, args: unknown[]) => void,
): T {
  return new Proxy(
    { ...monitor },
    {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== "function" || typeof property !== "string") return value;
        return (...args: unknown[]) => {
          try {
            record(property, args);
          } catch {
            // Reporting must not replace a monitor result, including an error.
          }
          return Reflect.apply(value, monitor, args);
        };
      },
    },
  );
}

/**
 * Hash the complete request order, each method's subsequence and each argument
 * position. Only hashes survive: diagnostics never contain raw memory or input data.
 */
export function monitorFingerprint() {
  const all = createHash("sha256");
  const methods = new Map<string, ReturnType<typeof createHash>>();
  return {
    /** Capture one request without omitting any argument or request ordering. */
    record(method: string, args: unknown[]): void {
      const text = JSON.stringify(canonical([method, args]));
      const framed = `${Buffer.byteLength(text)}:${text}`;
      const methodHash = methods.get(method) ?? createHash("sha256");
      methodHash.update(framed);
      methods.set(method, methodHash);
      args.forEach((argument, index) => {
        const key = `${method}:arg${index}`;
        const argumentHash = methods.get(key) ?? createHash("sha256");
        const input = JSON.stringify(canonical(argument));
        argumentHash.update(`${Buffer.byteLength(input)}:${input}`);
        methods.set(key, argumentHash);
      });
      all.update(framed);
    },
    /** Finish once at teardown, retaining secret-free method-level diagnostics. */
    finish() {
      return {
        all: all.digest("hex"),
        methods: Object.fromEntries(
          [...methods].map(([name, hash]) => [`monitor:${name}`, hash.digest("hex")]),
        ),
      };
    },
  };
}

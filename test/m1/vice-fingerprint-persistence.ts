import type { JourneyRecord } from "./vice-fingerprint-session.js";

/** Run report-only callbacks without propagating errors or returning their promises. */
export function guardReport(action: () => unknown): void {
  try {
    const result = action();
    if (result && typeof result === "object" && "then" in result)
      void Promise.resolve(result).catch(() => {});
  } catch {
    // No reporting operation is allowed to replace a test result.
  }
}

/** Bound optional asynchronous input capture; unavailable evidence never blocks execution. */
export async function boundedReport<T>(
  action: () => Promise<T>,
  maximumMilliseconds = 100,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const limit = Number.isFinite(maximumMilliseconds)
      ? Math.min(1000, Math.max(0, maximumMilliseconds))
      : 0;
    return await Promise.race([
      Promise.resolve().then(action),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), limit);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Queue detached snapshots outside timed tests. One writer preserves unknown→pass
 * ordering, caps background concurrency and cannot block test/finish callbacks.
 * A stalled writer loses report coverage, never test progress.
 */
export function createDeferredReporter(
  write: (record: JourneyRecord) => Promise<void>,
  unavailable: () => void = () => {},
) {
  const pending = new Map<string, JourneyRecord>();
  const idle = new Set<() => void>();
  let running = false;
  let scheduled = false;

  /** Drain serially so a late unknown snapshot cannot overwrite the final outcome. */
  async function drain(): Promise<void> {
    scheduled = false;
    running = true;
    try {
      while (pending.size) {
        const entry = pending.entries().next().value;
        if (!entry) break;
        const [id, record] = entry;
        pending.delete(id);
        try {
          await write(record);
        } catch {
          guardReport(unavailable);
        }
      }
    } finally {
      running = false;
      for (const resolve of idle) resolve();
      idle.clear();
    }
  }

  return {
    /** Enqueue only bounded in-memory data; never initiate or await I/O in this callback. */
    publish(record: JourneyRecord): void {
      guardReport(() => {
        if (pending.size >= 20_000 && !pending.has(record.id)) {
          guardReport(unavailable);
          return;
        }
        pending.set(record.id, structuredClone(record));
        if (!running && !scheduled) {
          scheduled = true;
          setImmediate(() => {
            void drain().catch(() => guardReport(unavailable));
          });
        }
      });
    },
    /** Give background writes a bounded opportunity after the tests, never an unbounded await. */
    flush(maximumMilliseconds: number): Promise<void> {
      if (!pending.size && !running && !scheduled) return Promise.resolve();
      const limit = Number.isFinite(maximumMilliseconds)
        ? Math.min(1000, Math.max(0, maximumMilliseconds))
        : 0;
      return new Promise<void>((resolve) => {
        const complete = () => {
          clearTimeout(timer);
          idle.delete(complete);
          resolve();
        };
        const timer = setTimeout(() => {
          idle.delete(complete);
          guardReport(unavailable);
          resolve();
        }, limit);
        idle.add(complete);
      });
    },
  };
}

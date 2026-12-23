import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

/**
 * Values delivered from a function's own locals while storage is shared as
 * tightly as the compiler can arrange. Arguments are evaluated left to
 * right and each one is computed once, so storing an earlier argument must
 * never change an operand a later argument still reads, and a call made
 * while forming a later argument must never change an earlier argument
 * already formed. Sibling functions' frames may share memory, and every case
 * runs in its own function so that sharing is available.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;

/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;

/** Callees log every argument they receive, in order. */
const SOURCE = `module Game;
place(at: $C200) let log: word[32];
place(at: $C240) let count: byte = 0;
function sink(value: word): void { log[count] = value; count += 1; }
function pair(first: word, second: word): void {
  log[count] = first;
  log[count + 1] = second;
  count += 2;
}
function triple(first: word, second: word, third: word): void {
  log[count] = first;
  log[count + 1] = second;
  log[count + 2] = third;
  count += 3;
}
function twice(value: word): word {
  let doubled: word = value + value;
  return doubled;
}
function bump(seed: word): word {
  let next: word = seed + 7;
  return twice(next) + 1;
}
function shared(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  pair(a + b, a + 1);
}
function three(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  triple(a + b, a - b, a ^ b);
}
function unrelated(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  pair(a + b, bump(b));
}
function arithmetic(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  let k: byte = peek($C004);
  pair(a + b, a * b);
  pair(a + b, a / word(k));
  pair(a + b, a << k);
}
function looped(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  let n: byte = peek($C005);
  for (let i: byte = 0; i < n; i += 1) { pair(a + b, a + i); }
}
function chosen(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  pair(a + b, a > b ? a - b : b - a);
  pair(b + a, b > a ? b - a : a - b);
}
function kept(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  pair(a + b, b + 1);
  sink(a);
  sink(b);
}
function main(): void {
  shared();
  three();
  unrelated();
  arithmetic();
  looped();
  chosen();
  kept();
}`;

/**
 * Inputs. The low bytes of `a + b` carry into the high byte ($F0 + $34 =
 * $124), so the sum ($2224) differs from `a` and `b` in both bytes, and
 * each kind of overwrite gives its own wrong value. For `a + 1` ($12F1):
 * `a`'s low byte replaced by the sum's low byte gives $1225, its high byte
 * replaced by the sum's high byte gives $22F1, and the whole of `a`
 * replaced gives $2225. For `a - b` ($03BC): `b` replaced by the sum gives
 * $F0CC, `a` replaced gives $12F0. A first argument replaced by the second
 * repeats the second value in the log, and one replaced by an inner call's
 * argument logs that argument instead of $2224.
 */
const A = 0x12f0;
const B = 0x0f34;
const K = 3;
const N = 3;

const w = (value: number) => value & 0xffff;
const SUM = w(A + B);

/**
 * Every value each case function logs, in call order, from the source's own
 * rules. The cases run one after another, so each owns the next slice of the
 * log.
 */
const CASES: readonly { name: string; values: readonly number[] }[] = [
  { name: "two arguments from locals that die at the call", values: [SUM, w(A + 1)] },
  { name: "three arguments using the same two locals", values: [SUM, w(A - B), w(A ^ B)] },
  {
    name: "a second argument whose call has its own locals and calls again",
    values: [SUM, w(w(w(B + 7) + w(B + 7)) + 1)],
  },
  {
    name: "second arguments that multiply, divide and shift",
    values: [SUM, w(Math.imul(A, B)), SUM, Math.floor(A / K), SUM, w(A << K)],
  },
  {
    name: "a call inside a loop",
    values: Array.from({ length: N }, (_, i) => [SUM, w(A + i)]).flat(),
  },
  // a > b, so both conditional expressions select a - b.
  {
    name: "a conditional expression as the second argument",
    values: [SUM, w(A - B), SUM, w(A - B)],
  },
  { name: "locals still used after the call", values: [SUM, w(B + 1), A, B] },
];

/** Write a little-endian word as two bytes. */
function word(value: number): number[] {
  return [value & 0xff, value >>> 8];
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const stopped = monitor.waitForStop(30_000);
    await monitor.resume();
    expect(await stopped).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/** Format a logged word for a readable failure message. */
function hex(value: number): string {
  return `$${value.toString(16)}`;
}

/** Build the program, run it once in VICE, and return every word it logged. */
async function runProgram(mode: (typeof MODES)[number]): Promise<number[]> {
  return withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    const { monitor } = runtime;
    try {
      await stopAt(monitor, PROGRAM_ENTRY);
      await monitor.writeMemory(0xc000, Uint8Array.from([...word(A), ...word(B), K, N]));
      await monitor.writeMemory(0xc200, new Uint8Array(64).fill(0xee));
      await stopAt(monitor, BASIC_SYS_RETURN);
      const [count] = await monitor.readMemory(0xc240, 0xc240);
      const bytes = await monitor.readMemory(0xc200, 0xc23f);
      return Array.from({ length: count! }, (_, index) =>
        index < 32 ? bytes[index * 2]! | (bytes[index * 2 + 1]! << 8) : -1,
      );
    } finally {
      await stopVice(runtime);
    }
  });
}

describe.sequential("frame operand values in PAL 6581 VICE", () => {
  describe.each(MODES)("%s", (mode) => {
    let logged: number[] = [];
    beforeAll(async () => {
      logged = await runProgram(mode);
    }, 180_000);

    it("should log exactly as many values as the source passes", () => {
      expect(logged.length).toBe(CASES.reduce((total, { values }) => total + values.length, 0));
    });

    CASES.forEach(({ name, values }, index) => {
      const offset = CASES.slice(0, index).reduce((total, entry) => total + entry.values.length, 0);
      it(`should deliver ${name}`, () => {
        expect(logged.slice(offset, offset + values.length).map(hex)).toEqual(values.map(hex));
      });
    });
  });
});

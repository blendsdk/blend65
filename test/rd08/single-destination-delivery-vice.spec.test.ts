import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

/**
 * A copy holds the value its source had when the copy was made. Delivering a
 * value straight to its destination must never read the source too late,
 * after the source has changed, and must never store into a destination
 * that a later part of the same statement still reads. A record assignment
 * evaluates its complete source once before storing, so a record built from
 * its own old fields, or passed to a function whose result replaces it, still
 * sees the old fields. Volatile reads happen exactly once each, in source
 * order.
 *
 * Every case runs in its own function and logs the values it observes, in
 * order. Each kind of mistake logs its own wrong value, so a failure names
 * the mistake.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;

/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;
/** Volatile inputs read by exactly one case, watched for every read. */
const VOLATILE = [0xc010, 0xc011, 0xc012, 0xc013, 0xc014] as const;

const SOURCE = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
struct Pair { x: word; y: word; }
place(at: $C200) let log: word[48];
place(at: $C280) let count: byte = 0;
place(at: $C180) let placedWord: word;
place(at: $C182) let placedByte: byte;
let gb: byte;
let gw: word;
let gc: word;
let gp: Pair;
let shared: word = 0;
function note(value: word): void { log[count] = value; count += 1; }
function load(): void {
  gb = peek($C000);
  gw = peekw($C002);
  gp = { x: peekw($C004), y: peekw($C006) };
  gc = peekw($C008);
}
function clobber(): void { gb = 9; gw = $0909; gp.x = $0A0A; }
function reset(p: Pair): void { p.x = $0707; }
function next(p: const Pair): Pair { return { x: p.y + 1, y: p.x + 2 }; }
interrupt function tick(): void { shared += 1; }
function waitTick(): void {
  let jiffy: byte = peek($A2);
  while (peek($A2) == jiffy) { }
}
function byteChanged(): void { load(); let t: byte = gb; gb = 5; note(t); note(gb); }
function wordChanged(): void { load(); let t: word = gw; gw = 5; note(t); note(gw); }
function fieldChanged(): void {
  load();
  let t: word = gp.x;
  gp.x = 5;
  note(t);
  note(gp.x);
  note(gp.y);
}
function localChanged(): void {
  let x: word = peekw($C002);
  let t: word = x;
  x = 5;
  note(t);
  note(x);
}
function calleeChanged(): void {
  load();
  let tb: byte = gb;
  let tw: word = gw;
  let tf: word = gp.x;
  clobber();
  note(tb);
  note(tw);
  note(tf);
}
function wordSwap(): void { load(); let t: word = gw; gw = gc; gc = t; note(gw); note(gc); }
function localSwap(): void {
  let a: word = peekw($C002);
  let b: word = peekw($C008);
  let t: word = a;
  a = b;
  b = t;
  note(a);
  note(b);
}
function fieldSwap(): void {
  load();
  let t: word = gp.x;
  gp.x = gp.y;
  gp.y = t;
  note(gp.x);
  note(gp.y);
}
function ownFields(): void { load(); gp = { x: gp.y, y: gp.x + 1 }; note(gp.x); note(gp.y); }
function ownFieldsLocal(): void {
  let q: Pair = { x: peekw($C004), y: peekw($C006) };
  q = { x: q.y + 2, y: q.x };
  note(q.x);
  note(q.y);
}
function nextGlobal(): void { load(); gp = next(gp); note(gp.x); note(gp.y); }
function nextLocal(): void {
  let q: Pair = { x: peekw($C004), y: peekw($C006) };
  q = next(q);
  q = next(q);
  note(q.x);
  note(q.y);
}
function chain(): void {
  load();
  let c1: word = gw;
  let c2: word = c1;
  gw = 5;
  c1 = 6;
  let c3: word = c2;
  gw = 7;
  note(c3);
  note(c1);
  note(gw);
}
function borrowedLocal(): void {
  let q: Pair = { x: peekw($C004), y: peekw($C006) };
  let t: word = q.x;
  reset(q);
  note(t);
  note(q.x);
}
function borrowedGlobal(): void { load(); let t: word = gp.x; reset(gp); note(t); note(gp.x); }
function poked(): void {
  placedWord = peekw($C002);
  placedByte = peek($C000);
  let tw: word = placedWord;
  let tb: byte = placedByte;
  pokew($C180, $0B0B);
  poke($C182, $0C);
  note(tw);
  note(tb);
  note(placedWord);
  note(placedByte);
}
function volatileReads(): void {
  let r: Pair = { x: peekw($C010), y: peekw($C012) };
  let b: byte = peek($C014);
  let t: word = r.x;
  note(t);
  note(r.y);
  note(b);
  note(t);
  note(b);
}
function interrupted(): void {
  setIRQ(&tick);
  let t: word = shared;
  waitTick();
  note(t);
  waitTick();
  note(t);
  waitTick();
  note(t);
  note(shared);
  restoreIRQ();
}
function main(): void {
  byteChanged();
  wordChanged();
  fieldChanged();
  localChanged();
  calleeChanged();
  wordSwap();
  localSwap();
  fieldSwap();
  ownFields();
  ownFieldsLocal();
  nextGlobal();
  nextLocal();
  chain();
  borrowedLocal();
  borrowedGlobal();
  poked();
  volatileReads();
  interrupted();
}`;

/**
 * Inputs, with every byte different from every other and from the values
 * the program stores, so a value read too late or stored too early shows up
 * as one specific wrong value: 5, 6 or 7 for a source changed in the same
 * function, $0909 or $0A0A for one changed by a call, $0707 for one changed
 * through a borrowed record, $0B0B or $0C for one changed by `poke`, and a
 * repeated field for a record built over itself.
 */
const B0 = 0x7e;
const W0 = 0x5a3c;
const PX = 0x1357;
const PY = 0x2468;
const C0 = 0x6b19;
const V1 = 0x0f1e;
const V2 = 0x2d3c;
const VB = 0x4b;

const w = (value: number) => value & 0xffff;

/**
 * Every value each case logs, in call order, from the source's own rules.
 * The comment after each case gives what the typical mistake logs instead.
 */
const CASES: readonly { name: string; values: readonly number[] }[] = [
  // Reading `gb` at the use logs 5 first.
  { name: "a byte copy whose source changes before its use", values: [B0, 5] },
  // Reading `gw` at the use logs 5, or $5A05 or $003C if one byte is late.
  { name: "a word copy whose source changes before its use", values: [W0, 5] },
  // Reading the field at the use logs 5 first.
  { name: "a field copy whose source changes before its use", values: [PX, 5, PY] },
  // Reading the local at the use logs 5 first.
  { name: "a copy of a local that changes before its use", values: [W0, 5] },
  // Reading the sources after the call logs 9, $0909 and $0A0A.
  { name: "copies whose sources a called function changes", values: [B0, W0, PX] },
  // Reading `t` from `gw` after `gw = gc` logs C0 twice.
  { name: "a swap of two module words", values: [C0, W0] },
  // Reading `t` from `a` after `a = b` logs C0 twice.
  { name: "a swap of two local words", values: [C0, W0] },
  // Reading `t` from the field after it changed logs PY twice.
  { name: "a swap of two record fields", values: [PY, PX] },
  // Building the record in place logs PY and then PY + 1.
  { name: "a module record built from its own old fields", values: [PY, w(PX + 1)] },
  // Building the record in place logs PY + 2 twice.
  { name: "a local record built from its own old fields", values: [w(PY + 2), PX] },
  // Building the result in place logs PY + 1 and then PY + 3.
  { name: "a module record replaced by a function of itself", values: [w(PY + 1), w(PX + 2)] },
  // Each step is { y + 1, x + 2 }, applied twice. Building the first result in
  // place gives { PY + 1, PY + 3 } and then { PY + 4, PY + 3 }.
  {
    name: "a local record replaced twice by a function of itself",
    values: [w(PX + 3), w(PY + 3)],
  },
  // Reading through the chain at the use logs 5, 6 or 7 first.
  { name: "a chain of copies whose first source changes", values: [W0, 6, 7] },
  // Reading the field after the call logs $0707 twice.
  { name: "a copy of a local record field changed through a borrow", values: [PX, 0x0707] },
  // Reading the field after the call logs $0707 twice.
  { name: "a copy of a module record field changed through a borrow", values: [PX, 0x0707] },
  // Reading the placed variables after the pokes logs $0B0B and $0C first.
  { name: "copies of placed variables changed by poke", values: [W0, B0, 0x0b0b, 0x0c] },
  // A second read of a volatile byte, or reads out of order, show in the read trace.
  { name: "copies of volatile reads", values: [V1, V2, VB, V1, VB] },
];

/** Values logged by the interrupt case: the copy three times, then the shared word itself. */
const INTERRUPT_VALUES = 4;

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

/** What one run observed. */
interface Observation {
  /** Every word the program logged, in order. */
  readonly logged: number[];
  /** Addresses of the volatile inputs, once per read, in the order the CPU read them. */
  readonly reads: number[];
}

/** Build the program, run it once in VICE, and return what it logged and read. */
async function runProgram(mode: (typeof MODES)[number]): Promise<Observation> {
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
      await monitor.writeMemory(
        0xc000,
        Uint8Array.from([B0, 0, ...word(W0), ...word(PX), ...word(PY), ...word(C0)]),
      );
      await monitor.writeMemory(0xc010, Uint8Array.from([...word(V1), ...word(V2), VB]));
      await monitor.writeMemory(0xc200, new Uint8Array(96).fill(0xee));
      monitor.takeCheckpointHits();
      const watched = new Map<number, number>();
      for (const address of VOLATILE) {
        watched.set(await monitor.setAccessTracepoint(address, "load"), address);
      }
      await stopAt(monitor, BASIC_SYS_RETURN);
      const reads = monitor
        .takeCheckpointHits()
        .flatMap((hit) => (watched.has(hit) ? [watched.get(hit)!] : []));
      const [count] = await monitor.readMemory(0xc280, 0xc280);
      const bytes = await monitor.readMemory(0xc200, 0xc25f);
      const logged = Array.from({ length: count! }, (_, index) =>
        index < 48 ? bytes[index * 2]! | (bytes[index * 2 + 1]! << 8) : -1,
      );
      return { logged, reads };
    } finally {
      await stopVice(runtime);
    }
  });
}

describe.sequential("single-destination values in PAL 6581 VICE", () => {
  describe.each(MODES)("%s", (mode) => {
    let observed: Observation = { logged: [], reads: [] };
    beforeAll(async () => {
      observed = await runProgram(mode);
    }, 180_000);

    it("should log exactly as many values as the source notes", () => {
      expect(observed.logged.length).toBe(
        CASES.reduce((total, { values }) => total + values.length, 0) + INTERRUPT_VALUES,
      );
    });

    CASES.forEach(({ name, values }, index) => {
      const offset = CASES.slice(0, index).reduce((total, entry) => total + entry.values.length, 0);
      it(`should deliver ${name}`, () => {
        expect(observed.logged.slice(offset, offset + values.length).map(hex)).toEqual(
          values.map(hex),
        );
      });
    });

    it("should read each volatile input once, in source order", () => {
      // The two bytes of one `peekw` may be read in either order, but the
      // first record field is read before the second, and both before the byte.
      const { reads } = observed;
      expect(reads.map(hex), "each volatile byte read exactly once").toHaveLength(5);
      const ordered = (pair: number[]) => [...pair].sort((a, b) => a - b).map(hex);
      expect(ordered(reads.slice(0, 2))).toEqual([0xc010, 0xc011].map(hex));
      expect(ordered(reads.slice(2, 4))).toEqual([0xc012, 0xc013].map(hex));
      expect(hex(reads[4]!)).toBe(hex(0xc014));
    });

    it("should use one copied value of a word an interrupt handler changes", () => {
      // The handler adds one on every system interrupt, and each wait lasts
      // until another interrupt has completed, so the shared word has moved
      // on by at least three when it is logged last. A copy read again from
      // the shared word at a later use logs a larger value there instead.
      // The program runs for well under a second, so the word stays far
      // below 256 and a two-byte read cannot see a carry between its bytes.
      const total = CASES.reduce((sum, { values }) => sum + values.length, 0);
      const [first, second, third, last] = observed.logged.slice(total, total + INTERRUPT_VALUES);
      expect([second, third].map((value) => hex(value!))).toEqual([hex(first!), hex(first!)]);
      expect(last! - first!).toBeGreaterThanOrEqual(3);
      expect(last!).toBeLessThan(256);
    });
  });
});

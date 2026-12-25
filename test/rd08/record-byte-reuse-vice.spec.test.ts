import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

/**
 * A read through an address known only at run time, such as
 * `peek(peekw(entry))` or `peek(at + offset)`, is an ordinary read: it
 * happens exactly once, in source order, and may touch any byte. Meanwhile
 * a value may borrow a byte of a record or array that is not in use at that
 * moment. Neither may change a value. A value read through a run-time
 * address must survive every record built while it is still needed, and a
 * record or array must survive every such read made while it is still
 * needed.
 *
 * Every address read here points into input bytes the test writes before
 * the program starts, so each value is defined. No program looks for one of
 * its own locals through a guessed address.
 *
 * Two programs cover the cases. The first keeps each case inside one
 * function: a read used up before a record is built, a record used up before
 * a read, a record and an array still needed across a read, and a loop that
 * builds a record from a read in every round and carries a value on. The
 * second spreads the cases over functions: one that builds a record and one
 * that reads through run-time addresses, called alternately, then each kept
 * across a call to the other. Each program logs every value it observes, in
 * order.
 *
 * A named local, parameter, loop counter, record or array that is still
 * needed while another one is written, even when only part of a record or
 * array has been written so far, shares no byte value with what is written.
 * So a value stored over one of these cannot hide behind an equal byte. The
 * check does not cover values the compiler makes up on its own, such as a
 * computed address, or the copy handed to the logging function. Every
 * expected value below is computed from the source's own arithmetic: words
 * wrap at 65536, bytes at 256, and `>>` drops the bits shifted out.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;
const INPUT_ADDRESS = 0xc000;
/** Input bytes from here on hold the pointer table and the record inputs, not pointer targets. */
const POINTER_TABLE = 0xc0c0;
const LOG_ADDRESS = 0xc200;
const LOG_CAPACITY = 64;
const COUNT_ADDRESS = 0xc280;

const PRELUDE = `module Game;
struct Span { low: word; high: word; tag: byte; }
place(at: $C200) let log: word[64];
place(at: $C280) let count: byte = 0;
function note(value: word): void { log[count] = value; count += 1; }`;

/** Each case inside one function. */
const LOCAL_SOURCE = `${PRELUDE}

function readThenBuild(entry: word): void {
  let got: byte = peek(peekw(entry));
  note(got);
  let span: Span = { low: peekw(entry + 16), high: peekw(entry + 18), tag: peek(entry + 32) };
  note(span.low + span.high);
  note(span.tag);
  note(span.high);
}
function buildThenRead(entry: word, offset: byte): void {
  let span: Span = { low: peekw(entry + 16) + 7, high: peekw(entry + 18) ^ $1111, tag: peek(entry + 33) };
  note(span.high);
  note(span.low - span.high);
  note(span.tag);
  let at: word = peekw(entry);
  let got: byte = peek(at + offset);
  let more: byte = peek(at + offset + 1);
  note(more);
  note(got);
  note(got + more);
}
function recordAcrossRead(entry: word): void {
  let span: Span = { low: peekw(entry + 16), high: peekw(entry + 18) + 1, tag: peek(entry + 34) };
  let got: byte = peek(peekw(entry) + 2);
  let wide: word = peekw(peekw(entry + 2));
  note(span.low);
  note(got);
  note(span.tag);
  note(wide);
  note(span.high + got);
}
function arrayAcrossRead(entry: word): void {
  let row: byte[4];
  for (let i: byte = 0; i < 4; i += 1) { row[i] = peek(entry + 40 + i) + i; }
  let got: byte = peek(peekw(entry) + 3);
  for (let j: byte = 0; j < 4; j += 1) { note(row[j]); }
  note(got);
  note(row[3] + got);
}
function carried(entry: word): void {
  let carry: word = peekw(entry + 16);
  for (let i: byte = 0; i < 5; i += 1) {
    let got: byte = peek(peekw(entry) + i);
    let span: Span = { low: carry + got, high: carry - got, tag: got ^ $5A };
    note(span.tag);
    carry = span.high + (span.low >> 2) + got;
    note(carry);
  }
}
function main(): void {
  readThenBuild($C0C0);
  readThenBuild($C0C2);
  readThenBuild($C0C4);
  buildThenRead($C0C6, 1);
  buildThenRead($C0C8, 4);
  recordAcrossRead($C0CA);
  arrayAcrossRead($C0CC);
  carried($C0CE);
}`;

/** The cases spread over functions that do not call each other. */
const CALL_SOURCE = `${PRELUDE}

function build(entry: word): void {
  let span: Span = { low: peekw(entry + 16) + 5, high: peekw(entry + 20), tag: peek(entry + 36) };
  note(span.tag);
  note(span.low + span.high);
  note(span.high);
}
function keep(entry: word, offset: byte): void {
  let at: word = peekw(entry);
  let got: byte = peek(at + offset);
  let wide: word = peekw(at + offset + 4);
  note(wide);
  note(got);
  note(wide - got);
}
function keepAcrossBuild(entry: word): void {
  let got: byte = peek(peekw(entry) + 5);
  let wide: word = peekw(peekw(entry + 2) + 1);
  build(entry + 4);
  note(got);
  note(wide);
}
function recordAcrossKeep(entry: word): void {
  let span: Span = { low: peekw(entry + 16) - 9, high: peekw(entry + 22), tag: peek(entry + 37) };
  keep(entry + 2, 2);
  note(span.low);
  note(span.tag);
  note(span.high);
}
function main(): void {
  build($C0C0);
  keep($C0C2, 1);
  build($C0C4);
  keep($C0C6, 3);
  keepAcrossBuild($C0C8);
  recordAcrossKeep($C0CA);
}`;

/**
 * The eight pointers at `$C0C0`. Each points at least nine bytes below the
 * table, so every read through it, offset included, lands on an input byte.
 * They are chosen, with the input step below, so that values needed at the
 * same time share no byte value.
 */
const POINTERS = [0xc042, 0xc062, 0xc02b, 0xc08d, 0xc025, 0xc04b, 0xc085, 0xc03e] as const;

/** 256 input bytes: an odd step, so neighbouring bytes differ, with the pointer table laid over it. */
const INPUT = (() => {
  const bytes = Array.from({ length: 0x100 }, (_, index) => (index * 7 + 0xc9) & 0xff);
  POINTERS.forEach((pointer, index) => {
    bytes[POINTER_TABLE - INPUT_ADDRESS + 2 * index] = pointer & 0xff;
    bytes[POINTER_TABLE - INPUT_ADDRESS + 2 * index + 1] = pointer >>> 8;
  });
  return Uint8Array.from(bytes);
})();

const byte = (value: number) => value & 0xff;
const word = (value: number) => value & 0xffff;

/** Read an input byte; any address outside the input is a mistake in the test. */
function peek(address: number): number {
  const value = INPUT[address - INPUT_ADDRESS];
  if (value === undefined) throw new RangeError(`Read outside the input: $${address.toString(16)}`);
  return value;
}
const peekw = (address: number) => peek(address) | (peek(address + 1) << 8);

interface Span {
  readonly low: number;
  readonly high: number;
  readonly tag: number;
}
/** The bytes of a record as it is laid out: two words, then a byte. */
const spanBytes = ({ low, high, tag }: Span) => [byte(low), low >>> 8, byte(high), high >>> 8, tag];
const wordBytes = (value: number) => [byte(value), value >>> 8];
/** Every value a byte loop counter takes while the loop runs. */
const counter = (rounds: number) => Array.from({ length: rounds }, (_, round) => round);

/** What a case logs, and the values it needs at the same time. */
class Trace {
  readonly values: number[] = [];
  readonly together: [string, number[], number[]][] = [];
  note(value: number): void {
    this.values.push(word(value));
  }
  /**
   * Record that the left values are still needed while the right values are
   * written. A record's fields are written in source order, so while it is
   * being built only the fields before a value's last use can already hold
   * their new bytes.
   */
  meet(name: string, left: number[], right: number[]): void {
    this.together.push([name, left, right]);
  }
}

/** The source's functions, one statement at a time. */
function readThenBuild(trace: Trace, entry: number): void {
  const got = peek(peekw(entry));
  trace.meet("entry while got is read", wordBytes(entry), [got]);
  trace.note(got);
  const span = { low: peekw(entry + 16), high: peekw(entry + 18), tag: peek(entry + 32) };
  // `entry` is last needed for `tag`, after `low` and `high` are written.
  trace.meet("entry while the span is built", wordBytes(entry), [
    ...wordBytes(span.low),
    ...wordBytes(span.high),
  ]);
  trace.note(span.low + span.high);
  trace.note(span.tag);
  trace.note(span.high);
}
function buildThenRead(trace: Trace, entry: number, offset: number): void {
  trace.meet("entry and offset", wordBytes(entry), [offset]);
  const span = {
    low: word(peekw(entry + 16) + 7),
    high: peekw(entry + 18) ^ 0x1111,
    tag: peek(entry + 33),
  };
  trace.meet(
    "entry and offset while the span is built",
    [...wordBytes(entry), offset],
    spanBytes(span),
  );
  trace.note(span.high);
  trace.note(span.low - span.high);
  trace.note(span.tag);
  const at = peekw(entry);
  trace.meet("offset while at is read", [offset], wordBytes(at));
  const got = peek(at + offset);
  trace.meet("at and offset while got is read", [...wordBytes(at), offset], [got]);
  const more = peek(at + offset + 1);
  trace.meet("got while more is read", [got], [more]);
  trace.note(more);
  trace.note(got);
  // Two bytes add as a byte, so the sum wraps before it is widened for the log.
  trace.note(byte(got + more));
}
function recordAcrossRead(trace: Trace, entry: number): void {
  const span = { low: peekw(entry + 16), high: word(peekw(entry + 18) + 1), tag: peek(entry + 34) };
  trace.meet("entry while the span is built", wordBytes(entry), spanBytes(span));
  const got = peek(peekw(entry) + 2);
  trace.meet(
    "entry and the span while got is read",
    [...wordBytes(entry), ...spanBytes(span)],
    [got],
  );
  const wide = peekw(peekw(entry + 2));
  trace.meet("the span and got while wide is read", [...spanBytes(span), got], wordBytes(wide));
  trace.note(span.low);
  trace.note(got);
  trace.note(span.tag);
  trace.note(wide);
  trace.note(span.high + got);
}
function arrayAcrossRead(trace: Trace, entry: number): void {
  const row = [0, 1, 2, 3].map((i) => byte(peek(entry + 40 + i) + i));
  trace.meet("entry and i while the row is filled", [...wordBytes(entry), ...counter(4)], row);
  const got = peek(peekw(entry) + 3);
  trace.meet("entry and the row while got is read", [...wordBytes(entry), ...row], [got]);
  trace.meet("j while the row and got are read", counter(4), [...row, got]);
  row.forEach((value) => trace.note(value));
  trace.note(got);
  trace.note(byte(row[3]! + got));
}
function carried(trace: Trace, entry: number): void {
  let carry = peekw(entry + 16);
  trace.meet("entry while carry is set", wordBytes(entry), wordBytes(carry));
  for (let i = 0; i < 5; i += 1) {
    const got = peek(peekw(entry) + i);
    trace.meet(
      `entry, i and carry while got is read in round ${i}`,
      [...wordBytes(entry), ...counter(5), ...wordBytes(carry)],
      [got],
    );
    const span = { low: word(carry + got), high: word(carry - got), tag: got ^ 0x5a };
    // The old `carry` is last needed for `high`, after `low` is written; it
    // need not differ from the finished record.
    trace.meet(`carry while low is written in round ${i}`, wordBytes(carry), wordBytes(span.low));
    trace.meet(
      `entry, i and got while the span is built in round ${i}`,
      [...wordBytes(entry), ...counter(5), got],
      spanBytes(span),
    );
    trace.note(span.tag);
    carry = word(span.high + (span.low >> 2) + got);
    trace.meet(
      `entry and i while carry is written in round ${i}`,
      [...wordBytes(entry), ...counter(5)],
      wordBytes(carry),
    );
    trace.note(carry);
  }
}
function build(trace: Trace, entry: number): Span {
  const span = { low: word(peekw(entry + 16) + 5), high: peekw(entry + 20), tag: peek(entry + 36) };
  // `entry` is last needed for `tag`, after `low` and `high` are written.
  trace.meet("entry while the span is built", wordBytes(entry), [
    ...wordBytes(span.low),
    ...wordBytes(span.high),
  ]);
  trace.note(span.tag);
  trace.note(span.low + span.high);
  trace.note(span.high);
  return span;
}
/** What `keep` reads, so a caller can check what it still needs against it. */
interface Kept {
  readonly at: number;
  readonly got: number;
  readonly wide: number;
}
function keep(trace: Trace, entry: number, offset: number): Kept {
  trace.meet("entry and offset", wordBytes(entry), [offset]);
  const at = peekw(entry);
  trace.meet("offset while at is read", [offset], wordBytes(at));
  const got = peek(at + offset);
  trace.meet("at and offset while got is read", [...wordBytes(at), offset], [got]);
  const wide = peekw(at + offset + 4);
  trace.meet("got while wide is read", [got], wordBytes(wide));
  trace.note(wide);
  trace.note(got);
  trace.note(wide - got);
  return { at, got, wide };
}

interface Case {
  readonly name: string;
  readonly run: (trace: Trace) => void;
}

const LOCAL_CASES: readonly Case[] = [
  {
    name: "a value read through a run-time address and used up before a record is built",
    run: (trace) => [0xc0c0, 0xc0c2, 0xc0c4].forEach((entry) => readThenBuild(trace, entry)),
  },
  {
    name: "a record used up before values read through a run-time address are kept",
    run: (trace) => {
      buildThenRead(trace, 0xc0c6, 1);
      buildThenRead(trace, 0xc0c8, 4);
    },
  },
  {
    name: "a record still needed while values read through run-time addresses are kept",
    run: (trace) => recordAcrossRead(trace, 0xc0ca),
  },
  {
    name: "an array still needed while a value read through a run-time address is kept",
    run: (trace) => arrayAcrossRead(trace, 0xc0cc),
  },
  {
    name: "a record built from a run-time read in every round, with a value carried on",
    run: (trace) => carried(trace, 0xc0ce),
  },
];

const CALL_CASES: readonly Case[] = [
  {
    name: "a function that builds a record and one that reads, called alternately",
    run: (trace) => {
      build(trace, 0xc0c0);
      keep(trace, 0xc0c2, 1);
      build(trace, 0xc0c4);
      keep(trace, 0xc0c6, 3);
    },
  },
  {
    name: "values read through run-time addresses kept across a call that builds a record",
    run: (trace) => {
      const entry = 0xc0c8;
      const got = peek(peekw(entry) + 5);
      trace.meet("entry while got is read", wordBytes(entry), [got]);
      const wide = peekw(peekw(entry + 2) + 1);
      trace.meet("entry and got while wide is read", [...wordBytes(entry), got], wordBytes(wide));
      const kept = [got, ...wordBytes(wide)];
      trace.meet("got and wide while the callee's entry is passed", kept, wordBytes(entry + 4));
      const span = build(trace, entry + 4);
      trace.meet("got and wide while the callee builds its span", kept, spanBytes(span));
      trace.note(got);
      trace.note(wide);
    },
  },
  {
    name: "a record kept across a call that reads through run-time addresses",
    run: (trace) => {
      const entry = 0xc0ca;
      const span = {
        low: word(peekw(entry + 16) - 9),
        high: peekw(entry + 22),
        tag: peek(entry + 37),
      };
      trace.meet("entry while the span is built", wordBytes(entry), spanBytes(span));
      trace.meet("the span while the callee's arguments are passed", spanBytes(span), [
        ...wordBytes(entry + 2),
        2,
      ]);
      const { at, got, wide } = keep(trace, entry + 2, 2);
      trace.meet("the span while the callee reads", spanBytes(span), [
        ...wordBytes(at),
        got,
        ...wordBytes(wide),
      ]);
      trace.note(span.low);
      trace.note(span.tag);
      trace.note(span.high);
    },
  },
];

const PROGRAMS = [
  { name: "each case inside one function", source: LOCAL_SOURCE, cases: LOCAL_CASES },
  { name: "the cases spread over functions", source: CALL_SOURCE, cases: CALL_CASES },
] as const;

/** Run cases from a fresh trace. */
function traced(cases: readonly Case[]): Trace {
  const trace = new Trace();
  for (const entry of cases) entry.run(trace);
  return trace;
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

/** Build one program, run it once from seeded inputs with a cleared log, and read every logged word. */
async function launch(source: string, mode: Mode): Promise<number[]> {
  return withProfileProject(source, PROFILE, async (project) => {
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
      await monitor.writeMemory(INPUT_ADDRESS, INPUT);
      await monitor.writeMemory(LOG_ADDRESS, new Uint8Array(LOG_CAPACITY * 2).fill(0xee));
      await stopAt(monitor, BASIC_SYS_RETURN);
      const [logged] = await monitor.readMemory(COUNT_ADDRESS, COUNT_ADDRESS);
      const bytes = await monitor.readMemory(LOG_ADDRESS, LOG_ADDRESS + LOG_CAPACITY * 2 - 1);
      return Array.from({ length: logged! }, (_, index) =>
        index < LOG_CAPACITY ? bytes[index * 2]! | (bytes[index * 2 + 1]! << 8) : -1,
      );
    } finally {
      await stopVice(runtime);
    }
  });
}

/** Format values for a readable failure message. */
function hex(values: readonly number[]): string[] {
  return values.map((value) => `$${value.toString(16)}`);
}

describe("record byte reuse inputs", () => {
  it("should point every run-time read at an input byte below the pointer table", () => {
    // The largest offset read through a pointer is 8, at `keep(..., 3)`.
    for (const pointer of POINTERS) {
      expect(pointer, `$${pointer.toString(16)}`).toBeGreaterThanOrEqual(INPUT_ADDRESS);
      expect(pointer + 8, `$${pointer.toString(16)}`).toBeLessThan(POINTER_TABLE);
    }
  });

  it("should fit every program's log", () => {
    for (const { cases } of PROGRAMS)
      expect(traced(cases).values.length).toBeLessThanOrEqual(LOG_CAPACITY);
  });

  it("should give values still needed while another is written no byte value in common", () => {
    // If one value were stored over another, an equal byte would hide it.
    // Every value still needed shares no byte value with what is written.
    for (const { cases } of PROGRAMS)
      for (const [name, left, right] of traced(cases).together)
        expect(
          left.filter((value) => right.includes(value)),
          `${name}: ${hex(left)} / ${hex(right)}`,
        ).toEqual([]);
  });
});

describe.sequential("record byte reuse in PAL 6581 VICE", () => {
  for (const { name, source, cases } of PROGRAMS) {
    describe.each(MODES)(`${name} in %s`, (mode) => {
      let logged: number[] = [];
      beforeAll(async () => {
        logged = await launch(source, mode);
      }, 180_000);

      it("should log exactly as many values as the source notes", () => {
        expect(logged.length).toBe(traced(cases).values.length);
      });

      cases.forEach(({ name: caseName }, index) => {
        it(`should deliver ${caseName}`, () => {
          const offset = traced(cases.slice(0, index)).values.length;
          const expected = traced([cases[index]!]).values;
          expect(hex(logged.slice(offset, offset + expected.length))).toEqual(hex(expected));
        });
      });
    });
  }
});

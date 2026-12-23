import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

/**
 * Locals that share memory must still compute exactly what the source says.
 * Each program below runs once in each mode, from seeded inputs, and every
 * output byte is compared with the result worked out from the source's own
 * arithmetic: bytes wrap at 256 and words at 65536. A home shared between
 * two values that are alive together shows up as a wrong output, because
 * every program reads the earlier value after the later one is written.
 *
 * The programs are the same as in the storage checks, so the values checked
 * here are those of the builds whose storage is counted there.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;
const INPUT_ADDRESS = 0xc000;
const OUTPUT_ADDRESS = 0xc100;
const OUTPUT_LENGTH = 0x40;
/** Output bytes the program never writes keep this value. */
const UNTOUCHED = 0xee;
/** Interrupt count shared by the handler and mainline in the interrupt program. */
const TICKS = 0xc1f0;

/** Forty-eight different input bytes; an odd step visits every byte value once per 256. */
const INPUT = Uint8Array.from({ length: 48 }, (_, index) => (index * 0x47 + 0x1d) & 0xff);
const b = (offset: number) => INPUT[offset]!;
const w = (offset: number) => INPUT[offset]! | (INPUT[offset + 1]! << 8);
const byte = (value: number) => value & 0xff;
const word = (value: number) => value & 0xffff;

/** One store the program makes: offset from `$C100`, value and width in bytes. */
type Write = readonly [offset: number, value: number, width: 1 | 2];

/** The complete output region after the given stores, little-endian. */
function region(writes: readonly Write[]): number[] {
  const bytes = new Array<number>(OUTPUT_LENGTH).fill(UNTOUCHED);
  for (const [offset, value, width] of writes) {
    bytes[offset] = value & 0xff;
    if (width === 2) bytes[offset + 1] = (value >>> 8) & 0xff;
  }
  return bytes;
}

const RECT = "struct Rect { left: word; top: word; colour: byte; }";

function program(body: string): string {
  return `module Game;\n${body}\nfunction main(): void { work(); }`;
}

function rect(name: string, at: number): string {
  const hex = (value: number) => `$${value.toString(16).toUpperCase()}`;
  return `let ${name}: Rect = { left: peekw(${hex(at)}), top: peekw(${hex(at + 2)}), colour: peek(${hex(at + 4)}) };`;
}

/** A program and the output region its source defines for the seeded inputs. */
interface Case {
  readonly name: string;
  readonly source: string;
  readonly expected: () => number[];
}

/** Loop counters in their own loops: the in-place word adds start from the untouched bytes. */
const UNTOUCHED_WORD = UNTOUCHED | (UNTOUCHED << 8);

/** The neighbouring-sample program, step by step. */
function carried(): number[] {
  let previous = b(0);
  let sum = 0;
  const writes: Write[] = [];
  for (let index = 1; index < 8; index += 1) {
    const current = b(index);
    writes.push([index, byte(current - previous), 1]);
    sum = word(sum + current);
    previous = current;
  }
  writes.push([0x10, sum, 2], [0x12, previous, 1]);
  return region(writes);
}

/** `scale(v)` doubles a word and adds the byte at `$C020`. */
const scale = (value: number) => word(value + value + b(0x20));

const CASES: readonly Case[] = [
  {
    name: "records used one after another",
    source: program(`${RECT}
function work(): void {
  ${rect("first", 0xc000)}
  pokew($C100, first.left + first.top);
  poke($C102, first.colour + 1);
  ${rect("second", 0xc005)}
  pokew($C103, second.left - second.top);
  poke($C105, second.colour + 2);
  ${rect("third", 0xc00a)}
  pokew($C106, third.top - third.left);
  poke($C108, third.colour + 3);
}`),
    expected: () =>
      region([
        [0, word(w(0) + w(2)), 2],
        [2, byte(b(4) + 1), 1],
        [3, word(w(5) - w(7)), 2],
        [5, byte(b(9) + 2), 1],
        [6, word(w(0xc) - w(0xa)), 2],
        [8, byte(b(0xe) + 3), 1],
      ]),
  },
  {
    name: "consecutive byte and word loop counters",
    source: program(`function work(): void {
  for (let i: byte = 0; i < 8; i += 1) { poke($C100 + i, peek($C000 + i) + 1); }
  for (let n: word = 0; n < 300; n += 1) { pokew($C110, peekw($C110) + 3); }
  for (let k: byte = 0; k < 8; k += 1) { poke($C108 + k, peek($C008 + k) + k); }
  for (let m: word = 0; m < 260; m += 1) { poke($C112, peek($C112) + 1); }
}`),
    expected: () =>
      region([
        ...Array.from({ length: 8 }, (_, i): Write => [i, byte(b(i) + 1), 1]),
        ...Array.from({ length: 8 }, (_, k): Write => [8 + k, byte(b(8 + k) + k), 1]),
        [0x10, word(UNTOUCHED_WORD + 300 * 3), 2],
        [0x12, byte(UNTOUCHED + 260), 1],
      ]),
  },
  {
    name: "loop counters with a record between them",
    source: program(`${RECT}
function work(): void {
  for (let i: byte = 0; i < 8; i += 1) { poke($C100 + i, peek($C000 + i) + 1); }
  ${rect("spot", 0xc010)}
  pokew($C108, spot.left + spot.top);
  poke($C10A, spot.colour + 1);
  for (let n: word = 0; n < 300; n += 1) { pokew($C110, peekw($C110) + 3); }
}`),
    expected: () =>
      region([
        ...Array.from({ length: 8 }, (_, i): Write => [i, byte(b(i) + 1), 1]),
        [8, word(w(0x10) + w(0x12)), 2],
        [0xa, byte(b(0x14) + 1), 1],
        [0x10, word(UNTOUCHED_WORD + 300 * 3), 2],
      ]),
  },
  {
    name: "two records alive together beside two that are not",
    source: program(`${RECT}
function work(): void {
  ${rect("early", 0xc000)}
  pokew($C100, early.left + early.top);
  poke($C102, early.colour + 1);
  ${rect("here", 0xc005)}
  ${rect("there", 0xc00a)}
  pokew($C103, there.left - here.left);
  pokew($C105, there.top - here.top);
  poke($C107, there.colour + here.colour);
  ${rect("late", 0xc00f)}
  pokew($C108, late.left + late.top);
  poke($C10A, late.colour + 4);
}`),
    expected: () =>
      region([
        [0, word(w(0) + w(2)), 2],
        [2, byte(b(4) + 1), 1],
        [3, word(w(0xa) - w(5)), 2],
        [5, word(w(0xc) - w(7)), 2],
        [7, byte(b(0xe) + b(9)), 1],
        [8, word(w(0xf) + w(0x11)), 2],
        [0xa, byte(b(0x13) + 4), 1],
      ]),
  },
  {
    name: "a value used again after the next one is defined",
    source: program(`${RECT}
function work(): void {
  ${rect("first", 0xc000)}
  ${rect("second", 0xc005)}
  pokew($C100, second.left + second.top);
  pokew($C102, first.left - first.top);
  poke($C104, first.colour + second.colour);
  let speed: word = peekw($C00A) + 1;
  let lives: byte = peek($C00C) + 2;
  pokew($C105, speed);
  poke($C107, lives);
  pokew($C108, speed + lives);
}`),
    expected: () => {
      const speed = word(w(0xa) + 1);
      const lives = byte(b(0xc) + 2);
      return region([
        [0, word(w(5) + w(7)), 2],
        [2, word(w(0) - w(2)), 2],
        [4, byte(b(4) + b(9)), 1],
        [5, speed, 2],
        [7, lives, 1],
        [8, word(speed + lives), 2],
      ]);
    },
  },
  {
    name: "a value a loop carries into the next round",
    source: program(`function work(): void {
  let previous: byte = peek($C000);
  let sum: word = 0;
  for (let i: byte = 1; i < 8; i += 1) {
    let current: byte = peek($C000 + i);
    poke($C100 + i, current - previous);
    sum = sum + current;
    previous = current;
  }
  pokew($C110, sum);
  poke($C112, previous);
}`),
    expected: carried,
  },
  {
    name: "a record passed to a function and needed after the call",
    source: program(`${RECT}
function spread(r: const Rect): word { return r.left - r.top; }
function work(): void {
  ${rect("frame", 0xc000)}
  pokew($C100, spread(frame));
  ${rect("other", 0xc005)}
  pokew($C102, spread(other));
  pokew($C104, frame.left + other.top);
  poke($C106, frame.colour + other.colour);
}`),
    expected: () =>
      region([
        [0, word(w(0) - w(2)), 2],
        [2, word(w(5) - w(7)), 2],
        [4, word(w(0) + w(7)), 2],
        [6, byte(b(4) + b(9)), 1],
      ]),
  },
  {
    name: "a call in the middle whose locals must not touch the caller's",
    source: program(`${RECT}
function scale(v: word): word {
  let doubled: word = v + v;
  let extra: byte = peek($C020);
  return doubled + extra;
}
function work(): void {
  ${rect("first", 0xc000)}
  let gain: word = scale(first.left);
  pokew($C100, gain + first.top);
  poke($C102, first.colour + 1);
  ${rect("second", 0xc005)}
  pokew($C103, scale(second.top) - second.left);
  poke($C105, second.colour + 2);
}`),
    expected: () =>
      region([
        [0, word(scale(w(0)) + w(2)), 2],
        [2, byte(b(4) + 1), 1],
        [3, word(scale(w(7)) - w(5)), 2],
        [5, byte(b(9) + 2), 1],
      ]),
  },
];

const INTERRUPT_SOURCE = program(`import { setIRQ, restoreIRQ } from c64.system;
function mix(v: byte): byte { let t: byte = v + 5; return t + peek($C021); }
interrupt function tick(): void {
  let count: byte = peek($C1F0) + 1;
  let mark: word = peekw($C020) + mix(count);
  pokew($C120, mark);
  poke($C1F0, count);
}
function work(): void {
  setIRQ(&tick);
  let held: word = peekw($C000) + 1;
  let start: byte = peek($C1F0);
  poke($C102, mix(start));
  while (peek($C1F0) - start < 3) { }
  pokew($C100, held);
  poke($C103, start);
  restoreIRQ();
}`);

/** `mix(v)` adds 5 and the byte at `$C021`. */
const mix = (value: number) => byte(value + 5 + b(0x21));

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

/** What one run left behind. */
interface Observation {
  readonly output: number[];
  readonly ticks: number;
}

/** Build one program, run it once from seeded inputs, and read its outputs. */
async function run(source: string, mode: Mode): Promise<Observation> {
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
      await monitor.writeMemory(OUTPUT_ADDRESS, new Uint8Array(OUTPUT_LENGTH).fill(UNTOUCHED));
      await monitor.writeMemory(TICKS, Uint8Array.of(0));
      await stopAt(monitor, BASIC_SYS_RETURN);
      const output = Array.from(
        await monitor.readMemory(OUTPUT_ADDRESS, OUTPUT_ADDRESS + OUTPUT_LENGTH - 1),
      );
      const [ticks] = await monitor.readMemory(TICKS, TICKS);
      return { output, ticks: ticks! };
    } finally {
      await stopVice(runtime);
    }
  });
}

/** Format bytes for a readable failure message. */
function hex(bytes: readonly number[]): string[] {
  return bytes.map((value) => value.toString(16).padStart(2, "0"));
}

describe.sequential("values of locals that share memory in PAL 6581 VICE", () => {
  for (const { name, source, expected } of CASES) {
    describe.each(MODES)(`${name} in %s`, (mode) => {
      let observed: Observation = { output: [], ticks: 0 };
      beforeAll(async () => {
        observed = await run(source, mode);
      }, 180_000);

      it("should produce exactly the values the source defines", () => {
        expect(hex(observed.output)).toEqual(hex(expected()));
      });
    });
  }

  describe.each(MODES)("mainline values alive across interrupts in %s", (mode) => {
    let observed: Observation = { output: [], ticks: 0 };
    beforeAll(async () => {
      observed = await run(INTERRUPT_SOURCE, mode);
    }, 180_000);

    it("should run the handler at least three times while the mainline values are alive", () => {
      // Mainline waits until the handler has counted three more interrupts
      // after `start` was read, so `held` and `start` are alive across at
      // least three handler runs. The program runs for a fraction of a
      // second, so the count stays far below 256.
      const start = observed.output[3]!;
      expect(observed.ticks - start).toBeGreaterThanOrEqual(3);
      expect(observed.ticks).toBeLessThan(200);
    });

    it("should keep the mainline values and the handler's own values correct", () => {
      // `start` is whatever count the handler had reached when it was read,
      // so it comes from the run; everything else follows from it. The
      // handler's last run wrote the final count and, just before it, its mark.
      const start = observed.output[3]!;
      expect(hex(observed.output)).toEqual(
        hex(
          region([
            [0, word(w(0) + 1), 2],
            [2, mix(start), 1],
            [3, start, 1],
            [0x20, word(w(0x20) + mix(observed.ticks)), 2],
          ]),
        ),
      );
    });
  });
});

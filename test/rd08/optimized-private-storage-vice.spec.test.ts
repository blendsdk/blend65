import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

/**
 * The programs whose private storage is compared with the unoptimized build
 * must compute the same values in every mode. Each runs once per mode from
 * seeded inputs, and every output byte is compared with the result worked
 * out from the source's own arithmetic: bytes wrap at 256, words at 65536,
 * and shifts drop the bits that leave the word.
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
const OUTPUT_LENGTH = 0x10;
const UNTOUCHED = 0xee;
/** Counter the call-effect program increments once per call. */
const CALLS = 0xc1ff;

/** Thirty-two different input bytes; an odd step visits every byte value once per 256. */
const INPUT = Uint8Array.from({ length: 32 }, (_, index) => (index * 0x35 + 0x0b) & 0xff);
const b = (offset: number) => INPUT[offset]!;
const w = (offset: number) => INPUT[offset]! | (INPUT[offset + 1]! << 8);
const byte = (value: number) => value & 0xff;
const word = (value: number) => value & 0xffff;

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

function program(body: string): string {
  return `module Game;\n${body}\nfunction main(): void { work(); }`;
}

const inner = (value: number) => byte(2 * byte(value + 1));
const outer = (value: number) => inner(byte(inner(value) + 3));

/** The table program: entry `i` holds input `i` plus `i`. */
function table(): number[] {
  const entries = Array.from({ length: 8 }, (_, index) => byte(b(index) + index));
  return region([
    [0, entries[b(0x10) & 7]!, 1],
    ...Array.from({ length: 8 }, (_, j): Write => [1 + j, entries[7 - j]!, 1]),
  ]);
}

/** The word program, one statement at a time. */
function words(): number[] {
  const x = w(0);
  const y = w(2);
  const total = word(x + y);
  const shifted = word(total - word(y << 1));
  return region([
    [0, shifted, 2],
    [2, total & x, 2],
    [4, (x | y) >> 2, 2],
  ]);
}

const PROGRAMS: readonly {
  readonly name: string;
  readonly source: string;
  readonly expected: () => number[];
  readonly calls: number;
}[] = [
  {
    name: "locals alive across calls",
    source: program(`function note(): void { poke($C1FF, peek($C1FF) + 1); }
function work(): void {
  let lives: byte = peek($C000) + 1;
  let score: word = peekw($C001) + 250;
  note();
  poke($C100, lives);
  pokew($C101, score);
  note();
  poke($C103, lives + 3);
}`),
    expected: () =>
      region([
        [0, byte(b(0) + 1), 1],
        [1, word(w(1) + 250), 2],
        [3, byte(b(0) + 4), 1],
      ]),
    calls: 2,
  },
  {
    name: "word arithmetic",
    source: program(`function work(): void {
  let x: word = peekw($C000);
  let y: word = peekw($C002);
  let total: word = x + y;
  let shifted: word = total - (y << 1);
  pokew($C100, shifted);
  pokew($C102, total & x);
  pokew($C104, (x | y) >> 2);
}`),
    expected: words,
    calls: 0,
  },
  {
    name: "an array read through an index",
    source: program(`function work(): void {
  let table: byte[8];
  for (let i: byte = 0; i < 8; i += 1) { table[i] = peek($C000 + i) + i; }
  let pick: byte = peek($C010) & 7;
  poke($C100, table[pick]);
  for (let j: byte = 0; j < 8; j += 1) { poke($C101 + j, table[7 - j]); }
}`),
    expected: table,
    calls: 0,
  },
  {
    name: "records passed by reference",
    source: program(`struct Rect { left: word; top: word; colour: byte; }
function grow(r: Rect): void { r.left = r.left + 1; r.top = r.top + 2; }
function work(): void {
  let box: Rect = { left: peekw($C000), top: peekw($C002), colour: peek($C004) };
  grow(box);
  grow(box);
  pokew($C100, box.left);
  pokew($C102, box.top);
  poke($C104, box.colour);
  let copy: Rect = box;
  copy.colour = copy.colour + 9;
  poke($C105, copy.colour + box.colour);
}`),
    expected: () =>
      region([
        [0, word(w(0) + 2), 2],
        [2, word(w(2) + 4), 2],
        [4, b(4), 1],
        [5, byte(b(4) + 9 + b(4)), 1],
      ]),
    calls: 0,
  },
  {
    name: "nested calls",
    source: program(`function inner(v: byte): byte { let t: byte = v + 1; return t + t; }
function outer(v: byte): byte { let s: byte = inner(v) + 3; return inner(s); }
function work(): void {
  poke($C100, outer(peek($C000)));
  poke($C101, outer(peek($C001)) + inner(peek($C002)));
}`),
    expected: () =>
      region([
        [0, outer(b(0)), 1],
        [1, byte(outer(b(1)) + inner(b(2))), 1],
      ]),
    calls: 0,
  },
  {
    name: "functions called one after another",
    source: program(`function readInput(): void {
  let keys: byte = peek($C000) + 1;
  let delay: word = peekw($C001) + 2;
  poke($C100, keys);
  pokew($C101, delay + keys);
}
function moveShip(): void {
  let speed: word = peekw($C003) << 1;
  let turn: byte = peek($C005) + 3;
  pokew($C103, speed);
  poke($C105, turn);
  pokew($C106, speed + turn);
}
function drawScore(): void {
  let score: word = peekw($C006) + 100;
  let digit: byte = peek($C008) & 15;
  pokew($C108, score);
  poke($C10A, digit + 48);
}
function work(): void { readInput(); moveShip(); drawScore(); }`),
    expected: () => {
      const keys = byte(b(0) + 1);
      const speed = word(w(3) << 1);
      const turn = byte(b(5) + 3);
      return region([
        [0, keys, 1],
        [1, word(w(1) + 2 + keys), 2],
        [3, speed, 2],
        [5, turn, 1],
        [6, word(speed + turn), 2],
        [8, word(w(6) + 100), 2],
        [0xa, byte((b(8) & 15) + 48), 1],
      ]);
    },
    calls: 0,
  },
];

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

interface Observation {
  readonly output: number[];
  readonly calls: number;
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
      await monitor.writeMemory(CALLS, Uint8Array.of(0));
      await stopAt(monitor, BASIC_SYS_RETURN);
      const output = Array.from(
        await monitor.readMemory(OUTPUT_ADDRESS, OUTPUT_ADDRESS + OUTPUT_LENGTH - 1),
      );
      const [calls] = await monitor.readMemory(CALLS, CALLS);
      return { output, calls: calls! };
    } finally {
      await stopVice(runtime);
    }
  });
}

function hex(bytes: readonly number[]): string[] {
  return bytes.map((value) => value.toString(16).padStart(2, "0"));
}

describe.sequential("values of the private-storage programs in PAL 6581 VICE", () => {
  for (const { name, source, expected, calls } of PROGRAMS) {
    describe.each(MODES)(`${name} in %s`, (mode) => {
      let observed: Observation = { output: [], calls: 0 };
      beforeAll(async () => {
        observed = await run(source, mode);
      }, 180_000);

      it("should produce exactly the values the source defines", () => {
        expect(hex(observed.output)).toEqual(hex(expected()));
      });

      it("should make every call the source makes", () => {
        expect(observed.calls).toBe(calls);
      });
    });
  }
});

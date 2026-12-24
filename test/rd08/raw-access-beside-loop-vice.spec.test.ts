import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceCpuRegisters, ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * A function that holds both a raw hardware access and a loop must still
 * make every `peek` and `poke` happen once per executed source access, with
 * the same value and in source order, in every optimization mode. The
 * language guarantees this for raw accesses: each one happens exactly once,
 * in source order relative to every other raw access, call and CPU-control
 * effect, and is never removed or merged.
 *
 * Eight programs check it in the emulator:
 * - a SID write and a typed loop over a global array;
 * - a raw loop whose trip count is only known at run time;
 * - a complete voice set-up with a loop in the same function;
 * - raster polling and a VIC acknowledgement, on PAL and NTSC;
 * - a CIA flag that reading clears;
 * - an interrupt that publishes a value and a flag;
 * - a sprite that is completely filled before it is switched on;
 * - raw writes through counted loops, across a page and over every SID register.
 *
 * Watching starts at the program's entry, before platform start-up, so a
 * source access that ends up before `main` is seen too. Before `main` only
 * start-up's own work is allowed, named by address for each program.
 *
 * Every raw write whose value matters stops the emulator. The value comes
 * from the register the store instruction wrote, because sound and VIC
 * registers cannot be read back; a store that is not a plain store of a
 * register has no value and fails every check that names one. An ordinary
 * variable's value is read from memory instead. Reads whose value matters
 * stop too and are decoded the same way. Other reads, and stores whose value
 * does not matter, are counted in order without stopping. The monitor never
 * reads a register whose read has a side effect. Polling counts and cycles
 * differ between modes and are not compared. A passing run is evidence from
 * VICE only, not from real hardware.
 *
 * The same eight programs are built on the host in
 * `raw-access-beside-loop-size.spec.test.ts`, which bounds their code size;
 * a change to a program here belongs there too.
 */

type Profile = "c64-pal-prg-kernal-6581" | "c64-ntsc-prg-kernal-8580";
const PAL: Profile = "c64-pal-prg-kernal-6581";
const NTSC: Profile = "c64-ntsc-prg-kernal-8580";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** The BASIC stub's `SYS 2061` enters generated start-up here. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;
/** Where the pinned KERNAL's IRQ and NMI paths start, before they save any register. */
const INTERRUPT_ENTRIES: readonly number[] = [0xff48, 0xfe43];
/** How long a program that ends in an endless loop must keep running without stopping. */
const SETTLE_MS = 500;
/** Passes through the endless loop that must together cross a raster line. */
const LOOP_PASSES = 30;
/** Opcodes that halt an NMOS 6502. */
const JAMS: ReadonlySet<number> = new Set([
  0x02, 0x12, 0x22, 0x32, 0x42, 0x52, 0x62, 0x72, 0x92, 0xb2, 0xd2, 0xf2,
]);
/** Zero bit of the status register. */
const ZERO = 0x02;
/** Interrupt-disable bit of the status register. */
const INTERRUPT_DISABLE = 0x04;
/** Break bit of a pushed status byte; clear when a hardware interrupt pushed it. */
const BREAK = 0x10;

/**
 * What a decoded read returned: the exact byte for a load, or for a compare
 * only whether the byte equalled the compared register.
 */
type Read = { readonly value: number } | { readonly register: number; readonly equal: boolean };

/** One access the machine made, in order. */
interface Access {
  readonly operation: "load" | "store";
  readonly address: number;
  /**
   * The byte written, for a store the emulator stopped at; `null` when a raw
   * store was not a plain store of a register. Absent for counted accesses.
   */
  readonly value?: number | null;
  /** What a stopped read returned; `null` when it could not be decoded. */
  readonly read?: Read | null;
  /** Main memory read when the store happened, where the plan asks for it. */
  readonly memory?: Uint8Array;
  /** I/O bytes read when the store happened, where the plan asks for them. */
  readonly io?: readonly number[];
  /** Before `main`: the address the emulator stopped at after the access. */
  readonly at?: number;
}

/** What to watch while a program runs. */
interface Plan {
  /** Raw store addresses to stop at; the value comes from the storing instruction. */
  readonly stops: readonly number[];
  /** Ordinary variable addresses to stop at; the value is read back from memory. */
  readonly memoryStops?: readonly number[];
  /** Load addresses to stop at and decode what each read returned. */
  readonly readStops?: readonly number[];
  /** Load addresses to count without stopping. */
  readonly loads?: readonly number[];
  /** Store ranges to count without stopping; a hit is reported at the range's start. */
  readonly quietStores?: readonly (readonly [start: number, end: number])[];
  /** Main memory range read at every stop after `main` starts. */
  readonly snapshot?: readonly [start: number, end: number];
  /** I/O addresses without read side effects, read at every stop after `main` starts. */
  readonly ioSnapshot?: readonly number[];
  /** Memory range read when `main` starts and when it returns, before start-up's own restore. */
  readonly watch?: readonly [start: number, end: number];
  /** Memory written at the program's entry, before its first instruction. */
  readonly writes?: readonly (readonly [address: number, bytes: readonly number[]])[];
  /** The program returns to BASIC, or it ends with a given store and then loops forever. */
  readonly end:
    | { readonly kind: "return" }
    | { readonly kind: "store"; readonly address: number; readonly occurrence: number };
}

/** Watched accesses that platform start-up may make before `main`. */
interface StartUpWork {
  /** Inclusive store ranges: the program's own initialized storage. */
  readonly stores?: readonly (readonly [start: number, end: number])[];
  /** Loads made by the system interrupt while interrupts are still on. */
  readonly loads?: readonly number[];
  /** Device registers start-up may clear: one store of exactly $00 each, from start-up code. */
  readonly clears?: readonly number[];
}

/** Everything observed in one run. */
interface Observation {
  /** Watched accesses from the program's entry until `main` starts. */
  readonly beforeMain: readonly Access[];
  /** Watched accesses from the start of `main` until the program ends. */
  readonly accesses: readonly Access[];
  /** Accesses while a program that loops forever was confirmed to keep looping. */
  readonly trailing: readonly Access[];
  /** The watched range when `main` starts. */
  readonly atEntry?: Uint8Array;
  /** The watched range when `main` returns, before start-up's own restore. */
  readonly atExit?: Uint8Array;
  /** Where `main`'s hand-back was recognized: a start-up address, or BASIC's return. */
  readonly handedBackAt?: number;
}

/** Where the build put what the observation needs. */
interface Layout {
  /** Address of `main`'s first instruction. */
  readonly main: number;
  /** Address of each module-level `let` declared without `place`. */
  readonly globals: ReadonlyMap<string, number>;
  /** Code of the program's own functions, as start and end-exclusive address pairs. */
  readonly code: readonly (readonly [start: number, end: number])[];
  /** Code of platform start-up, as start and end-exclusive address pairs. */
  readonly startUp: readonly (readonly [start: number, end: number])[];
}

interface Run {
  readonly layout: Layout;
  readonly observation: Observation;
}

interface Witness {
  readonly name: string;
  readonly source: string;
  readonly profiles: readonly Profile[];
  readonly plan: (layout: Layout) => Plan;
  readonly startUp?: (layout: Layout) => StartUpWork;
  readonly checks: readonly { readonly name: string; readonly verify: (run: Run) => void }[];
}

const hex = (value: number, digits: number) => `$${value.toString(16).padStart(digits, "0")}`;

/** One access as text, so a failed comparison reads like a trace. Read results are left out. */
function show(access: Access): string {
  const value =
    access.value === undefined ? "" : access.value === null ? " = ?" : ` = ${hex(access.value, 2)}`;
  const at = access.at === undefined ? "" : ` (stopped at ${hex(access.at, 4)})`;
  return `${access.operation} ${hex(access.address, 4)}${value}${at}`;
}

const store = (address: number, value: number) => `store ${hex(address, 4)} = ${hex(value, 2)}`;
const load = (address: number) => `load ${hex(address, 4)}`;

/** Every access to the given addresses after `main` starts, in order, including trailing ones. */
function trace(run: Run, addresses: readonly number[]): string[] {
  return [...run.observation.accesses, ...run.observation.trailing]
    .filter((access) => addresses.includes(access.address))
    .map(show);
}

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

const inProgram = (code: Layout["code"], address: number) =>
  code.some(([start, end]) => address >= start && address < end);

// One SID write, a typed loop over a global array, then a write of its last
// element. The array starts filled with $EE, so each of the eight element
// writes is visible in the final memory.
const ARRAY_FILL: Witness = {
  name: "one SID write and a typed loop",
  source: `module Game;
let data: byte[8] = [; $EE];
function main(): void {
  poke($D400, 7);
  for (let i: byte = 0; i < 8; i += 1) {
    data[i] = i;
  }
  poke($C000, data[7]);
}`,
  profiles: [PAL],
  plan: (layout) => {
    const data = required(layout.globals.get("data"), "address of data");
    return { stops: [0xd400, 0xc000], watch: [data, data + 7], end: { kind: "return" } };
  },
  checks: [
    {
      name: "should write the SID register once with 7, then $C000 with the last element",
      verify: (run) =>
        expect(trace(run, [0xd400, 0xc000])).toEqual([store(0xd400, 7), store(0xc000, 7)]),
    },
    {
      name: "should fill the array with 0 to 7",
      verify: (run) =>
        expect([...required(run.observation.atExit, "array at exit")]).toEqual([
          0, 1, 2, 3, 4, 5, 6, 7,
        ]),
    },
  ],
};

const TRIP_INPUTS = [0xc010, 0xc011, 0xc012] as const;

// A raw loop whose trip count is read from memory, run with 0, 1 and 5
// trips. Each trip count is read once, as the argument of its call, after
// the previous call has finished. The value written is `(i >> 1) | $10`, so
// the five-trip run writes $10, $10, $11, $11, $12: two equal writes in a
// row, twice, and neither may be merged away. A marker write after each run
// separates the runs.
const RUNTIME_TRIPS: Witness = {
  name: "a raw loop with a trip count known only at run time",
  source: `module Game;
function play(trips: byte, mark: byte): void {
  for (let i: byte = 0; i < trips; i += 1) {
    poke($D404, (i >> 1) | $10);
  }
  poke($C030, mark);
}
function main(): void {
  play(peek($C010), 1);
  play(peek($C011), 2);
  play(peek($C012), 3);
}`,
  profiles: [PAL],
  plan: () => ({
    stops: [0xd404, 0xc030],
    loads: TRIP_INPUTS,
    writes: [[0xc010, [0, 1, 5]]],
    end: { kind: "return" },
  }),
  checks: [
    {
      name: "should read each trip count once, then write every trip's value, equal neighbours included",
      verify: (run) =>
        expect(trace(run, [...TRIP_INPUTS, 0xd404, 0xc030])).toEqual([
          load(0xc010),
          store(0xc030, 1),
          load(0xc011),
          store(0xd404, 0x10),
          store(0xc030, 2),
          load(0xc012),
          ...[0x10, 0x10, 0x11, 0x11, 0x12].map((value) => store(0xd404, value)),
          store(0xc030, 3),
        ]),
    },
  ],
};

/** Inputs of the voice set-up: frequency low and high, then four sweep values for the high byte. */
const VOICE_INPUT = [0x31, 0x1c, 0x1d, 0x1f, 0x22, 0x26] as const;
const VOICE_INPUTS = VOICE_INPUT.map((_, index) => 0xc010 + index);
const SID_REGISTERS = Array.from({ length: 0x19 }, (_, index) => 0xd400 + index);

// A complete set-up of voice 1 and a loop in the same function that sweeps
// the frequency high byte. Every SID register and every input byte is
// watched, so a read or write that is missing, extra, moved or wrong shows.
const VOICE_SETUP: Witness = {
  name: "a complete voice set-up",
  source: `module Game;
function main(): void {
  let low: byte = peek($C010);
  let high: byte = peek($C011);
  poke($D418, $0F);
  poke($D400, low);
  poke($D401, high);
  poke($D402, $00);
  poke($D403, $08);
  poke($D405, $09);
  poke($D406, $F0);
  poke($D404, $41);
  for (let step: byte = 0; step < 4; step += 1) {
    poke($D401, peek($C012 + step));
  }
  poke($D404, $40);
}`,
  profiles: [PAL],
  plan: () => ({
    stops: SID_REGISTERS,
    loads: VOICE_INPUTS,
    writes: [[0xc010, VOICE_INPUT]],
    end: { kind: "return" },
  }),
  checks: [
    {
      name: "should read every input and write every voice register with its value, in source order",
      verify: (run) =>
        expect(trace(run, [...SID_REGISTERS, ...VOICE_INPUTS])).toEqual([
          load(0xc010),
          load(0xc011),
          store(0xd418, 0x0f),
          store(0xd400, VOICE_INPUT[0]),
          store(0xd401, VOICE_INPUT[1]),
          store(0xd402, 0x00),
          store(0xd403, 0x08),
          store(0xd405, 0x09),
          store(0xd406, 0xf0),
          store(0xd404, 0x41),
          ...VOICE_INPUT.slice(2).flatMap((value, step) => [
            load(0xc012 + step),
            store(0xd401, value),
          ]),
          store(0xd404, 0x40),
        ]),
    },
  ],
};

/** Whether a raster read returned 200; `null` when the decoded read cannot tell. */
function readLine200(read: Read | null | undefined): boolean | null {
  if (read === undefined || read === null) return null;
  if ("value" in read) return read.value === 200;
  if (read.register === 200) return read.equal;
  return read.equal ? false : null;
}

// Raster polling and a VIC acknowledgement, on PAL and NTSC. Every raster
// read stops and is decoded: the first loop runs while the reads return 200
// and ends on a read that does not; the second loop runs while the reads do
// not return 200 and ends on a read that does. The source promises the
// acknowledgement after that read, not that it lands on line 200, so the
// line at the acknowledgement is not checked. The acknowledgement must be a
// plain store: a read-modify-write would also read the register and write
// it twice.
const RASTER_WAIT: Witness = {
  name: "raster polling and VIC acknowledgement",
  source: `module Game;
const RASTER: word = $D012;
const VIC_IRQ: word = $D019;
const RESULT: word = $C000;

function waitLine(): void {
  while (peek(RASTER) == 200) {}
  while (peek(RASTER) != 200) {}
  poke(VIC_IRQ, 1);
  poke(RESULT, $A1);
}

function main(): void {
  asm_sei();
  waitLine();
  while (true) {}
}`,
  profiles: [PAL, NTSC],
  plan: () => ({
    stops: [0xd019, 0xc000],
    readStops: [0xd012],
    loads: [0xd019],
    end: { kind: "store", address: 0xc000, occurrence: 1 },
  }),
  checks: [
    {
      name: "should poll until a read other than 200, then until a read of 200",
      verify: (run) => {
        const reads = run.observation.accesses
          .filter((access) => access.address === 0xd012)
          .map((access) => readLine200(access.read));
        expect(reads, "a raster read could not be decoded").not.toContain(null);
        const shape = reads.map((line200) => (line200 ? "=" : "x")).join("");
        // "=" is a read of 200 and "x" any other line.
        expect(shape).toMatch(/^=*x+=$/u);
      },
    },
    {
      name: "should acknowledge exactly once, with a plain store of 1",
      verify: (run) => expect(trace(run, [0xd019])).toEqual([store(0xd019, 1)]),
    },
    {
      name: "should acknowledge right after the last raster read, then write the result and nothing more",
      verify: (run) => {
        const accesses = run.observation.accesses.map(show);
        expect(accesses.slice(accesses.lastIndexOf(load(0xd012)) + 1)).toEqual([
          store(0xd019, 1),
          store(0xc000, 0xa1),
        ]);
        expect(run.observation.trailing.map(show)).toEqual([]);
      },
    },
  ],
};

const CIA_TIMER = [0xdc04, 0xdc05, 0xdc0d, 0xdc0e, 0xdc0f] as const;

// A CIA flag that reading clears. Timer A counts 4000 cycles once ($19 =
// start, one-shot, load the latch); its underflow sets bit 0 of the
// interrupt flags even though the interrupt itself is masked, and reading
// the flags clears them. So the wait loop ends with bit 0 set and the read
// after it finds it clear: results 1 and 0. An extra read of the flags
// outside the wait loop shows in the access order. Inside the loop an extra
// read cannot be told from an extra trip, because the number of trips
// varies; the results show only that no read swallowed the flag the loop
// waits for.
//
// `pokew` writes the low byte first: the language shows its emitted sequence
// as a store to the address followed by a store to the next address, raw
// accesses keep that instruction order, and the platform's own timer reload
// writes low byte then high byte the same way.
const TIMER_FLAG: Witness = {
  name: "a CIA flag that is cleared by reading it",
  source: `module Game;
const TIMER_A: word = $DC04;
const ICR: word = $DC0D;
const CRA: word = $DC0E;
const CRB: word = $DC0F;
const RESULT: word = $C000;

function main(): void {
  asm_sei();
  poke(CRA, 0);
  poke(CRB, 0);
  poke(ICR, $7F);
  let status: byte = peek(ICR);
  pokew(TIMER_A, 4000);
  poke(CRA, $19);

  status = peek(ICR);
  while ((status & 1) == 0) {
    status = peek(ICR);
  }

  poke(RESULT, status & 1);
  poke(RESULT + 1, peek(ICR) & 1);
  while (true) {}
}`,
  profiles: [PAL],
  plan: () => ({
    stops: [0xdc04, 0xdc05, 0xdc0d, 0xdc0e, 0xdc0f, 0xc000, 0xc001],
    loads: CIA_TIMER,
    end: { kind: "store", address: 0xc001, occurrence: 1 },
  }),
  // The system interrupt acknowledges itself by reading the flags while
  // interrupts are still on.
  startUp: () => ({ loads: [0xdc0d] }),
  checks: [
    {
      name: "should set the timer up low byte first, read the flags only where the source does and never write them back",
      // The same system interrupt may also arrive just before the program
      // masks interrupts. The program's own first access to the timer is its
      // first write, so reads before that are not the program's.
      verify: (run) => {
        const everything = trace(run, [...CIA_TIMER, 0xc000, 0xc001]);
        const first = everything.findIndex((access) => access.startsWith("store"));
        expect(new Set(everything.slice(0, first)), everything.join(", ")).toEqual(
          new Set(first === 0 ? [] : [load(0xdc0d)]),
        );
        const accesses = everything.slice(first);
        const setUp = [
          store(0xdc0e, 0),
          store(0xdc0f, 0),
          store(0xdc0d, 0x7f),
          load(0xdc0d),
          store(0xdc04, 0xa0),
          store(0xdc05, 0x0f),
          store(0xdc0e, 0x19),
        ];
        const finish = [store(0xc000, 1), load(0xdc0d), store(0xc001, 0)];
        const shown = accesses.join(", ");
        expect(accesses.slice(0, setUp.length), shown).toEqual(setUp);
        expect(accesses.slice(-finish.length), shown).toEqual(finish);
        const waiting = accesses.slice(setUp.length, accesses.length - finish.length);
        expect(waiting.length, shown).toBeGreaterThanOrEqual(1);
        expect(new Set(waiting), shown).toEqual(new Set([load(0xdc0d)]));
      },
    },
  ],
};

// An interrupt handler publishes a value and a flag; with $C002 = 21 the
// value is 42. Globals are shared program state that the language never
// clones per execution domain, and a byte access cannot be split by an
// interrupt, so the main program's loop must see the handler's flag and then
// the value. The order of the two stores inside the handler is not checked:
// the main program cannot run between them, so it cannot tell. The flag is
// an ordinary variable, so its value is read from memory rather than from
// the storing instruction. The interrupt vector is compared when `main`
// starts and when it returns, before start-up's own restore runs, so the
// comparison checks `restoreIRQ` itself.
const INTERRUPT_PUBLICATION: Witness = {
  name: "an interrupt publishes a value and a flag",
  source: `module Game;
import {setIRQ, restoreIRQ} from c64.system;

let ready: byte = 0;
let payload: byte = 0;

interrupt function handler(): void {
  let value: byte = peek($C002);
  payload = value + value;
  ready = 1;
}

function waitReady(): void {
  while (ready == 0) {}
  poke($C000, payload);
}

function main(): void {
  asm_sei();
  setIRQ(&handler);
  asm_cli();
  waitReady();
  asm_sei();
  restoreIRQ();
  asm_cli();
}`,
  profiles: [PAL],
  plan: (layout) => {
    const ready = required(layout.globals.get("ready"), "address of ready");
    return {
      stops: [0xc000],
      memoryStops: [ready],
      loads: [ready],
      snapshot: [0x0314, 0x0315],
      watch: [0x0314, 0x0315],
      writes: [[0xc002, [21]]],
      end: { kind: "return" },
    };
  },
  // Start-up evaluates the flag's initializer.
  startUp: (layout) => {
    const ready = required(layout.globals.get("ready"), "address of ready");
    return { stores: [[ready, ready]] };
  },
  checks: [
    {
      name: "should write the doubled input to $C000 once",
      verify: (run) => expect(trace(run, [0xc000])).toEqual([store(0xc000, 42)]),
    },
    {
      name: "should read the flag again after the interrupt has set it",
      verify: (run) => {
        const ready = required(run.layout.globals.get("ready"), "address of ready");
        const accesses = run.observation.accesses.map(show);
        const raised = accesses.indexOf(store(ready, 1));
        const written = accesses.indexOf(store(0xc000, 42));
        expect(raised, accesses.slice(0, 40).join(", ")).toBeGreaterThanOrEqual(0);
        expect(written).toBeGreaterThan(raised);
        expect(accesses.slice(raised, written)).toContain(load(ready));
      },
    },
    {
      name: "should run the handler through its own vector and restore the previous one",
      verify: (run) => {
        // The vector at exit must be read when `main` hands control back to
        // start-up code, before start-up's own restore runs.
        expect(
          inProgram(run.layout.startUp, required(run.observation.handedBackAt, "hand-back")),
        ).toBe(true);
        const ready = required(run.layout.globals.get("ready"), "address of ready");
        const before = [...required(run.observation.atEntry, "vector at entry")];
        const handled = run.observation.accesses.find(
          (access) => access.address === ready && access.value === 1,
        );
        expect([...required(handled?.memory, "vector in the handler")]).not.toEqual(before);
        expect([...required(run.observation.atExit, "vector at exit")]).toEqual(before);
      },
    },
  ],
};

const SPRITE = 0x3000;
const SPRITE_END = 0x303f;
/** Sprite set-up writes in source order, then the enabling write. */
const SPRITE_WRITES = [
  [0xd015, 0x00],
  [0xd010, 0x00],
  [0xd017, 0x00],
  [0xd01c, 0x00],
  [0xd01d, 0x00],
  [0x07f8, 0xc0],
  [0xd000, 0xa0],
  [0xd001, 0x8c],
  [0xd027, 0x01],
  [0xd015, 0x01],
] as const;
const SPRITE_REGISTERS = [...new Set(SPRITE_WRITES.map(([address]) => address))];

// A sprite is filled, then switched on. Before the fill the program turns
// sprites off and makes sprite 0 a normal one: hires, unexpanded, on screen
// at (160, 140), white, with its image pointer $C0 selecting $3000. With the
// screen at $0400 in VIC bank 0, as after a cooperative start, the pointer
// lives at $07F8. From the enabling write on, the VIC reads this array as
// sprite 0's image, so for this program the difference between a complete
// and an incomplete fill is visible on screen.
//
// The basis is a combination. A raw access keeps its order relative to the
// program's other effects, and the enabling write has a hardware effect that
// reads the array. The language gives no operation leave to reorder
// surrounding code, lets ordinary stores move only where alias and effect
// rules allow, and treats module-level storage as possibly visible to the
// hardware. No single clause says this outright. The check claims it only
// for this program, where the hardware reads the array; it does not make
// ordinary stores ordered against raw accesses in general.
const SPRITE_FILL: Witness = {
  name: "a sprite is completely filled before it is switched on",
  source: `module Game;
const SPRITE_ENABLE: word = $D015;
const SPRITE_X_HIGH: word = $D010;
const SPRITE_TALL: word = $D017;
const SPRITE_MULTICOLOR: word = $D01C;
const SPRITE_WIDE: word = $D01D;
const SPRITE0_POINTER: word = $07F8;
const SPRITE0_X: word = $D000;
const SPRITE0_Y: word = $D001;
const SPRITE0_COLOR: word = $D027;
place(at: $3000) let sprite: byte[64] = [;0];

function main(): void {
  asm_sei();
  poke(SPRITE_ENABLE, 0);
  poke(SPRITE_X_HIGH, 0);
  poke(SPRITE_TALL, 0);
  poke(SPRITE_MULTICOLOR, 0);
  poke(SPRITE_WIDE, 0);
  poke(SPRITE0_POINTER, $C0);
  poke(SPRITE0_X, 160);
  poke(SPRITE0_Y, 140);
  poke(SPRITE0_COLOR, 1);

  let i: byte = 0;
  while (i < 63) {
    sprite[i] = $A5;
    i = i + 1;
  }

  poke(SPRITE_ENABLE, 1);
  while (true) {}
}`,
  profiles: [PAL],
  plan: () => ({
    stops: SPRITE_REGISTERS,
    quietStores: [[SPRITE, SPRITE_END]],
    snapshot: [SPRITE, SPRITE_END],
    ioSnapshot: [0xdd00, 0xd018],
    end: { kind: "store", address: 0xd015, occurrence: 2 },
  }),
  // Start-up may evaluate the sprite's initializer. It may also clear sprite
  // enable, tall, multicolour and wide. The C64 appendix's start-up section
  // makes start-up responsible in general for setting up declared device
  // state before `main`, without naming registers. The start-up display
  // contract does name them: for a program that uses the display, start-up's
  // entry code writes the display defaults, among them $00 to each of these
  // four, and they hold when `main` starts. So each may receive exactly one
  // store of $00, from start-up code, before `main` starts; any other value,
  // a second store or a store from elsewhere still fails.
  startUp: () => ({
    stores: [[SPRITE, SPRITE_END]],
    clears: [0xd015, 0xd017, 0xd01c, 0xd01d],
  }),
  checks: [
    {
      name: "should set sprite 0 up, switch it on once and never again",
      verify: (run) =>
        expect(trace(run, SPRITE_REGISTERS)).toEqual(
          SPRITE_WRITES.map(([address, value]) => store(address, value)),
        ),
    },
    {
      name: "should show the VIC its image at $3000 through a screen at $0400 in bank 0",
      // Port A bits 0-1 of the second CIA select the VIC bank, inverted: %11 is
      // bank 0. The upper nibble of $D018 selects the screen in 1 KiB steps.
      verify: (run) => {
        const enabling = run.observation.accesses.filter((access) => access.address === 0xd015)[1];
        const [port, memorySetup] = required(enabling?.io, "VIC set-up at the enabling write");
        expect(required(port, "CIA2 port A") & 0x03).toBe(0x03);
        expect(required(memorySetup, "VIC memory set-up") >> 4).toBe(1);
      },
    },
    {
      name: "should hold the complete sprite at the write that switches it on",
      verify: (run) => {
        const enabling = run.observation.accesses.filter((access) => access.address === 0xd015)[1];
        expect([...required(enabling?.memory, "sprite at the enabling write")]).toEqual([
          ...Array.from({ length: 63 }, () => 0xa5),
          0,
        ]);
      },
    },
    {
      name: "should store nothing to the sprite after switching it on",
      verify: (run) =>
        expect(
          run.observation.trailing.filter((access) => access.address === SPRITE).map(show),
        ).toEqual([]),
    },
  ],
};

const RANGE_BYTES = Array.from({ length: 16 }, (_, index) => 0xc0f8 + index);
const RANGE_BEFORE = 0xc0f7;
const RANGE_AFTER = 0xc108;
const MARKER = 0xee;

// Raw writes through counted loops. The first loop writes `i ^ $5A` to
// $C0F8 + i for i from 0 to 15, so the range crosses from page $C0 into page
// $C1. The second clears the 25 SID registers $D400-$D418 one by one. Raw
// accesses keep source order, so both run in rising order. The bytes on
// either side of the first range and every SID page slot after $D418 must
// not be written; the test marks $C0F7-$C108 with $EE at the start.
const RAW_RANGES: Witness = {
  name: "raw writes through counted loops",
  source: `module Game;
function main(): void {
  for (let i: byte = 0; i < 16; i += 1) {
    poke($C0F8 + i, i ^ $5A);
  }
  for (let r: byte = 0; r < 25; r += 1) {
    poke($D400 + r, 0);
  }
}`,
  profiles: [PAL],
  plan: () => ({
    stops: [...RANGE_BYTES, ...SID_REGISTERS],
    quietStores: [
      [RANGE_BEFORE, RANGE_BEFORE],
      [RANGE_AFTER, RANGE_AFTER],
      [0xd419, 0xd4ff],
    ],
    watch: [RANGE_BEFORE, RANGE_AFTER],
    writes: [[RANGE_BEFORE, Array.from({ length: 18 }, () => MARKER)]],
    end: { kind: "return" },
  }),
  checks: [
    {
      name: "should write the range across the page, then every SID register, each once in rising order",
      verify: (run) =>
        expect(
          trace(run, [RANGE_BEFORE, ...RANGE_BYTES, RANGE_AFTER, ...SID_REGISTERS, 0xd419]),
        ).toEqual([
          ...RANGE_BYTES.map((address, index) => store(address, index ^ 0x5a)),
          ...SID_REGISTERS.map((address) => store(address, 0)),
        ]),
    },
    {
      name: "should leave the bytes on either side of the range unchanged",
      verify: (run) =>
        expect([...required(run.observation.atExit, "range at exit")]).toEqual([
          MARKER,
          ...RANGE_BYTES.map((_, index) => index ^ 0x5a),
          MARKER,
        ]),
    },
  ],
};

const WITNESSES = [
  ARRAY_FILL,
  RUNTIME_TRIPS,
  VOICE_SETUP,
  RASTER_WAIT,
  TIMER_FLAG,
  INTERRUPT_PUBLICATION,
  SPRITE_FILL,
  RAW_RANGES,
] as const;

/** True when code belongs to one of the program's own functions, not to platform start-up. */
function ownedByProgram(owner: Record<string, unknown>): boolean {
  return (
    owner.kind === "function" &&
    typeof owner.id === "string" &&
    owner.id.startsWith("src/game.blend::")
  );
}

/** Read `main`'s entry, the program's globals and its own code ranges from the public build output. */
function readLayout(
  artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>,
  source: string,
): Layout {
  const { debug, memory } = artifacts;
  const sources = profileRecords(debug.sources);
  const spaces = profileRecords(debug.addressSpaces);
  const locations = profileRecords(debug.locations);
  let main: number | undefined;
  const globals = new Map<string, number>();
  for (const symbol of profileRecords(debug.symbols)) {
    if (!Array.isArray(symbol.locationIndexes) || symbol.locationIndexes.length !== 1) continue;
    const location = required(locations[symbol.locationIndexes[0] as number], "symbol location");
    const availability = profileRecord(location.availability);
    if (symbol.kind === "function" && symbol.qualifiedName === "src/game.blend::Game.main") {
      const bytes = availability.bytesHex;
      if (
        availability.kind !== "constant" ||
        typeof bytes !== "string" ||
        !/^[0-9a-f]{4}$/u.test(bytes)
      )
        throw new TypeError("main has no constant entry address");
      main = Number.parseInt(bytes.slice(0, 2), 16) | (Number.parseInt(bytes.slice(2), 16) << 8);
    }
    if (symbol.kind !== "global" || availability.kind !== "available") continue;
    const span = profileRecord(profileRecord(symbol.origin).span);
    if (sources[span.sourceIndex as number]?.path !== "src/game.blend") continue;
    const text = source.slice(span.startByte as number, span.endByte as number);
    const name = /^let\s+([A-Za-z_]\w*)/u.exec(text)?.[1];
    const piece = profileRecords(availability.pieces).find((entry) => entry.kind === "memory");
    if (name === undefined || piece === undefined) continue;
    const machine = profileRecord(piece.machine);
    if (spaces[machine.addressSpaceIndex as number]?.id === "cpu16")
      globals.set(name, machine.start as number);
  }
  const codeOf = (owned: (owner: Record<string, unknown>) => boolean) =>
    profileRecords(memory.intervals)
      .filter(
        (interval) =>
          interval.addressSpaceId === "cpu16" &&
          interval.kind === "code" &&
          owned(profileRecord(interval.owner)),
      )
      .map((interval) => [interval.start as number, interval.end as number] as const);
  const code = codeOf(ownedByProgram);
  const startUp = codeOf((owner) => owner.kind === "platform" && owner.id === "startup");
  if (code.length === 0) throw new Error("The build reports no code for the program");
  if (startUp.length === 0) throw new Error("The build reports no start-up code");
  return { main: required(main, "entry of main"), globals, code, startUp };
}

type Addressing =
  | "absolute"
  | "absoluteX"
  | "absoluteY"
  | "zeroPage"
  | "zeroPageX"
  | "zeroPageY"
  | "indirectY"
  | "indirectX";

/** What an instruction does with the memory byte it addresses. */
interface Form {
  readonly action: "store" | "load" | "compare";
  readonly register: "a" | "x" | "y";
  readonly mode: Addressing;
  readonly length: 2 | 3;
}

/** NMOS 6502 instructions that store, load or compare one register against memory. */
const FORMS: ReadonlyMap<number, Form> = new Map(
  (
    [
      [0x8d, "store", "a", "absolute"],
      [0x9d, "store", "a", "absoluteX"],
      [0x99, "store", "a", "absoluteY"],
      [0x85, "store", "a", "zeroPage"],
      [0x95, "store", "a", "zeroPageX"],
      [0x91, "store", "a", "indirectY"],
      [0x81, "store", "a", "indirectX"],
      [0x8e, "store", "x", "absolute"],
      [0x86, "store", "x", "zeroPage"],
      [0x96, "store", "x", "zeroPageY"],
      [0x8c, "store", "y", "absolute"],
      [0x84, "store", "y", "zeroPage"],
      [0x94, "store", "y", "zeroPageX"],
      [0xad, "load", "a", "absolute"],
      [0xbd, "load", "a", "absoluteX"],
      [0xb9, "load", "a", "absoluteY"],
      [0xa5, "load", "a", "zeroPage"],
      [0xb5, "load", "a", "zeroPageX"],
      [0xb1, "load", "a", "indirectY"],
      [0xa1, "load", "a", "indirectX"],
      [0xae, "load", "x", "absolute"],
      [0xbe, "load", "x", "absoluteY"],
      [0xa6, "load", "x", "zeroPage"],
      [0xb6, "load", "x", "zeroPageY"],
      [0xac, "load", "y", "absolute"],
      [0xbc, "load", "y", "absoluteX"],
      [0xa4, "load", "y", "zeroPage"],
      [0xb4, "load", "y", "zeroPageX"],
      [0xcd, "compare", "a", "absolute"],
      [0xdd, "compare", "a", "absoluteX"],
      [0xd9, "compare", "a", "absoluteY"],
      [0xc5, "compare", "a", "zeroPage"],
      [0xd5, "compare", "a", "zeroPageX"],
      [0xd1, "compare", "a", "indirectY"],
      [0xc1, "compare", "a", "indirectX"],
      [0xec, "compare", "x", "absolute"],
      [0xe4, "compare", "x", "zeroPage"],
      [0xcc, "compare", "y", "absolute"],
      [0xc4, "compare", "y", "zeroPage"],
    ] as const
  ).map(([opcode, action, register, mode]) => [
    opcode,
    { action, register, mode, length: mode.startsWith("absolute") ? 3 : 2 },
  ]),
);

/** Read one byte of main memory. */
async function byteAt(monitor: ViceMonitor, address: number): Promise<number> {
  const [value] = await monitor.readMemory(address, address);
  return required(value, `byte at ${hex(address, 4)}`);
}

/** Read a zero-page pointer, wrapping inside page zero like the CPU does. */
async function pointer(monitor: ViceMonitor, address: number): Promise<number> {
  return (await byteAt(monitor, address)) | ((await byteAt(monitor, (address + 1) & 0xff)) << 8);
}

/** The address an instruction form accesses with the given operand and registers. */
async function effectiveAddress(
  monitor: ViceMonitor,
  mode: Addressing,
  operand: number,
  cpu: ViceCpuRegisters,
): Promise<number> {
  switch (mode) {
    case "absolute":
    case "zeroPage":
      return operand;
    case "absoluteX":
      return (operand + cpu.x) & 0xffff;
    case "absoluteY":
      return (operand + cpu.y) & 0xffff;
    case "zeroPageX":
      return (operand + cpu.x) & 0xff;
    case "zeroPageY":
      return (operand + cpu.y) & 0xff;
    case "indirectY":
      return ((await pointer(monitor, operand)) + cpu.y) & 0xffff;
    case "indirectX":
      return pointer(monitor, (operand + cpu.x) & 0xff);
  }
}

/** Where an access was made: the address after its instruction, with the registers it used. */
interface Site {
  readonly after: number;
  readonly cpu: ViceCpuRegisters;
  /** Status flags as the instruction left them. */
  readonly status: number;
}

/**
 * Locate the instruction that made the access the emulator just stopped
 * for. The reading expects the emulator to stop once that instruction has
 * finished, so in the program's own code the instruction ends at the stop
 * address.
 *
 * An interrupt may be taken between the access and the stop. Then the
 * machine stops at the KERNAL's interrupt entry, before it saves any
 * register, with interrupts masked; the address after the access and the
 * status it left lie on the stack, pushed by the hardware with the break
 * bit clear. Entering an interrupt changes no data register. Any other stop
 * has no site, so the access has no value and fails every check that names
 * one; it cannot pass by accident.
 */
async function accessSite(
  monitor: ViceMonitor,
  stop: number,
  code: Layout["code"],
): Promise<Site | undefined> {
  const cpu = await monitor.readCpuRegisters();
  if (inProgram(code, stop - 1)) return { after: stop, cpu, status: cpu.p };
  if (!INTERRUPT_ENTRIES.includes(stop) || (cpu.p & INTERRUPT_DISABLE) === 0) return undefined;
  const status = await byteAt(monitor, 0x100 | ((cpu.sp + 1) & 0xff));
  const low = await byteAt(monitor, 0x100 | ((cpu.sp + 2) & 0xff));
  const high = await byteAt(monitor, 0x100 | ((cpu.sp + 3) & 0xff));
  if ((status & BREAK) !== 0) return undefined;
  const after = low | (high << 8);
  return inProgram(code, after - 1) ? { after, cpu, status } : undefined;
}

/**
 * The instruction forms that end just before `site.after` and access
 * `target`: a three-byte form starts three bytes earlier, a two-byte form
 * two bytes earlier. Anything else, such as a read-modify-write, matches no
 * form.
 */
async function formsAt(monitor: ViceMonitor, site: Site, target: number): Promise<Form[]> {
  const code = await monitor.readMemory(site.after - 3, site.after - 1);
  const matches: Form[] = [];
  for (const offset of [0, 1]) {
    const form = FORMS.get(required(code[offset], "opcode"));
    if (form === undefined || form.length !== 3 - offset) continue;
    const operand = form.length === 3 ? code[1]! | (code[2]! << 8) : code[2]!;
    if ((await effectiveAddress(monitor, form.mode, operand, site.cpu)) === target)
      matches.push(form);
  }
  return matches;
}

/** The byte a plain store wrote; `null` without a site, a store form, or with disagreeing readings. */
async function storedValue(
  monitor: ViceMonitor,
  stop: number,
  target: number,
  code: Layout["code"],
): Promise<number | null> {
  const site = await accessSite(monitor, stop, code);
  if (site === undefined) return null;
  const values = new Set(
    (await formsAt(monitor, site, target))
      .filter((form) => form.action === "store")
      .map((form) => site.cpu[form.register]),
  );
  return values.size === 1 ? required([...values][0], "stored value") : null;
}

/**
 * The byte a store wrote when the instruction ending at the stop address
 * made it, wherever that instruction lies; for reporting accesses before
 * `main`, which no check reads a value from.
 */
async function valueAtStop(
  monitor: ViceMonitor,
  stop: number,
  target: number,
): Promise<number | null> {
  const cpu = await monitor.readCpuRegisters();
  const site = { after: stop, cpu, status: cpu.p };
  const values = new Set(
    (await formsAt(monitor, site, target))
      .filter((form) => form.action === "store")
      .map((form) => cpu[form.register]),
  );
  return values.size === 1 ? required([...values][0], "stored value") : null;
}

/** What a read returned; `null` without a site, a read form, or with disagreeing readings. */
async function readResult(
  monitor: ViceMonitor,
  stop: number,
  target: number,
  code: Layout["code"],
): Promise<Read | null> {
  const site = await accessSite(monitor, stop, code);
  if (site === undefined) return null;
  const results = new Map<string, Read>();
  for (const form of await formsAt(monitor, site, target)) {
    if (form.action === "store") continue;
    const register = site.cpu[form.register];
    const read: Read =
      form.action === "load"
        ? { value: register }
        : { register, equal: (site.status & ZERO) !== 0 };
    results.set(JSON.stringify(read), read);
  }
  return results.size === 1 ? required([...results.values()][0], "read result") : null;
}

/**
 * Resume and wait for the next stop, which must bring the expected
 * checkpoint hits; return its address and every hit taken. A stop without
 * them fails.
 */
async function resumeToHit(
  monitor: ViceMonitor,
  timeoutMs: number,
  expected: (hits: readonly number[]) => boolean,
): Promise<{ readonly stop: number; readonly hits: readonly number[] }> {
  const stopped = monitor.waitForStop(timeoutMs);
  await monitor.resume();
  const stop = await stopped;
  const hits = monitor.takeCheckpointHits();
  if (!expected(hits))
    throw new Error(
      `Stopped at ${hex(stop, 4)} without the expected checkpoint: ${hits.join(", ")}`,
    );
  return { stop, hits };
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const { stop } = await resumeToHit(monitor, 30_000, (hits) => hits.includes(checkpoint));
    expect(stop).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/** One installed checkpoint or tracepoint and how its hits are recorded. */
interface Watch {
  readonly operation: Access["operation"];
  readonly address: number;
  readonly record: "instruction" | "memory" | "count";
}

/** The nine-bit raster line, from VIC registers whose reads have no side effect. */
async function rasterLine(monitor: ViceMonitor): Promise<number> {
  const [control, low] = await monitor.readIo(0xd011, 0xd012);
  return ((required(control, "raster high bit") & 0x80) << 1) | required(low, "raster");
}

/**
 * Confirm, for a bounded time, that a program which should loop forever
 * keeps running inside its own code, and return every checkpoint hit taken
 * meanwhile. The machine runs for half a second; a return to BASIC in that
 * time fails. Then one pause by a monitor request
 * must land in the program's code on an instruction that is not a halting
 * opcode. An execute checkpoint there then stops the machine on each of a
 * fixed number of passes through the loop. A pass takes at least three
 * cycles, the shortest jump, and a raster line takes 63 cycles on PAL and 65
 * on NTSC, so those passes cover at least one line change; a machine that is
 * not executing never shows one. When the pause request is served does not
 * matter. A lost connection fails a request.
 */
async function confirmLooping(
  monitor: ViceMonitor,
  code: Layout["code"],
  basicReturn: number,
): Promise<number[]> {
  await monitor.resume();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const hits = [...monitor.takeCheckpointHits()];
  if (hits.includes(basicReturn)) throw new Error("The program returned to BASIC while looping");
  const paused = monitor.waitForStop(5_000);
  await monitor.readCpuRegisters();
  const loop = await paused;
  hits.push(...monitor.takeCheckpointHits());
  if (hits.includes(basicReturn)) throw new Error("The program returned to BASIC while looping");
  if (!inProgram(code, loop))
    throw new Error(`The loop left the program's code at ${hex(loop, 4)}`);
  if (JAMS.has(await byteAt(monitor, loop)))
    throw new Error(`The processor halted at ${hex(loop, 4)}`);
  const checkpoint = await monitor.setExecuteCheckpoint(loop);
  try {
    const lines = new Set([await rasterLine(monitor)]);
    for (let pass = 0; pass < LOOP_PASSES; pass += 1) {
      const passed = await resumeToHit(monitor, 5_000, (taken) => taken.includes(checkpoint));
      hits.push(...passed.hits.filter((hit) => hit !== checkpoint));
      if (passed.stop !== loop)
        throw new Error(`Pass ${pass + 1} stopped at ${hex(passed.stop, 4)}, not ${hex(loop, 4)}`);
      lines.add(await rasterLine(monitor));
    }
    if (lines.size < 2)
      throw new Error(`${LOOP_PASSES} passes through ${hex(loop, 4)} took no raster time`);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
  return hits;
}

/**
 * Watch for `main` handing control back. Start-up may call `main` or jump
 * to it, and `main` may return or jump on into start-up's restore, so no
 * single address marks the moment. Instead every byte of start-up code gets
 * an execute checkpoint while `main` runs. `main` has handed back at the
 * first start-up instruction that runs with the stack no deeper than when
 * `main` started; a deeper stack means `main` called it and still runs. If
 * no start-up code runs first, `main` returned straight to BASIC.
 */
async function watchMainReturn(
  monitor: ViceMonitor,
  layout: Layout,
): Promise<{ readonly stack: number; readonly checkpoints: ReadonlySet<number> }> {
  const { sp: stack } = await monitor.readCpuRegisters();
  const checkpoints = new Set<number>();
  for (const [start, end] of layout.startUp)
    for (let address = start; address < end; address += 1)
      checkpoints.add(await monitor.setExecuteCheckpoint(address));
  return { stack, checkpoints };
}

/**
 * Run a program from its entry and record what the plan asks for, keeping
 * accesses before `main` apart from those after.
 */
async function observe(monitor: ViceMonitor, layout: Layout, plan: Plan): Promise<Observation> {
  await stopAt(monitor, PROGRAM_ENTRY);
  for (const [address, bytes] of plan.writes ?? [])
    await monitor.writeMemory(address, Uint8Array.from(bytes));
  let atEntry: Uint8Array | undefined;
  let atExit: Uint8Array | undefined;
  let handBack: Awaited<ReturnType<typeof watchMainReturn>> | undefined;
  let handedBackAt: number | undefined;
  const endHandBack = async (at: number) => {
    for (const checkpoint of handBack?.checkpoints ?? [])
      await monitor.deleteCheckpoint(checkpoint);
    handBack = undefined;
    handedBackAt = at;
    if (plan.watch !== undefined) atExit = await monitor.readMemory(...plan.watch);
  };
  const watches = new Map<number, Watch>();
  for (const address of plan.stops)
    watches.set(await monitor.setStoreCheckpoint(address), {
      operation: "store",
      address,
      record: "instruction",
    });
  for (const address of plan.memoryStops ?? [])
    watches.set(await monitor.setStoreCheckpoint(address), {
      operation: "store",
      address,
      record: "memory",
    });
  for (const address of plan.readStops ?? [])
    watches.set(await monitor.setLoadCheckpoint(address), {
      operation: "load",
      address,
      record: "instruction",
    });
  for (const address of plan.loads ?? [])
    watches.set(await monitor.setAccessTracepoint(address, "load"), {
      operation: "load",
      address,
      record: "count",
    });
  for (const [start, end] of plan.quietStores ?? [])
    watches.set(await monitor.setAccessTracepointRange(start, end, "store"), {
      operation: "store",
      address: start,
      record: "count",
    });
  let mainEntry: number | undefined = await monitor.setExecuteCheckpoint(layout.main);
  const basicReturn = await monitor.setExecuteCheckpoint(BASIC_SYS_RETURN);
  monitor.takeCheckpointHits();

  const beforeMain: Access[] = [];
  const accesses: Access[] = [];
  let returned = false;
  let finished = false;
  let endings = 0;
  const stops = (hit: number) =>
    hit === basicReturn ||
    hit === mainEntry ||
    handBack?.checkpoints.has(hit) === true ||
    (watches.get(hit)?.record ?? "count") !== "count";
  while (!finished) {
    const { stop, hits } = await resumeToHit(monitor, 30_000, (taken) => taken.some(stops));
    for (const hit of hits) {
      if (hit === basicReturn) {
        if (handBack !== undefined) await endHandBack(BASIC_SYS_RETURN);
        returned = true;
        finished = true;
        continue;
      }
      if (hit === mainEntry) {
        await monitor.deleteCheckpoint(mainEntry);
        mainEntry = undefined;
        if (plan.watch !== undefined) atEntry = await monitor.readMemory(...plan.watch);
        if (plan.end.kind === "return") handBack = await watchMainReturn(monitor, layout);
        continue;
      }
      if (handBack?.checkpoints.has(hit)) {
        if ((await monitor.readCpuRegisters()).sp >= handBack.stack) await endHandBack(stop);
        continue;
      }
      const watch = watches.get(hit);
      if (watch === undefined) continue;
      if (watch.record === "count") {
        (mainEntry === undefined ? accesses : beforeMain).push({
          operation: watch.operation,
          address: watch.address,
        });
        continue;
      }
      if (mainEntry !== undefined) {
        // A store made by start-up code is read like one in the program's
        // own code, so an interrupt taken right after it changes nothing.
        const site = await accessSite(monitor, stop, layout.startUp);
        beforeMain.push({
          operation: watch.operation,
          address: watch.address,
          at: site?.after ?? stop,
          ...(watch.operation === "store"
            ? {
                value:
                  site === undefined
                    ? await valueAtStop(monitor, stop, watch.address)
                    : await storedValue(monitor, stop, watch.address, layout.startUp),
              }
            : {}),
        });
        continue;
      }
      const observed =
        watch.operation === "load"
          ? { read: await readResult(monitor, stop, watch.address, layout.code) }
          : {
              value:
                watch.record === "memory"
                  ? await byteAt(monitor, watch.address)
                  : await storedValue(monitor, stop, watch.address, layout.code),
            };
      const io: number[] = [];
      for (const address of plan.ioSnapshot ?? [])
        io.push(required((await monitor.readIo(address, address))[0], "I/O byte"));
      accesses.push({
        operation: watch.operation,
        address: watch.address,
        ...observed,
        ...(plan.snapshot === undefined
          ? {}
          : { memory: await monitor.readMemory(...plan.snapshot) }),
        ...(plan.ioSnapshot === undefined ? {} : { io }),
      });
      if (
        plan.end.kind === "store" &&
        watch.operation === "store" &&
        watch.address === plan.end.address
      ) {
        endings += 1;
        if (endings === plan.end.occurrence) finished = true;
      }
    }
  }

  if (plan.end.kind === "return") {
    return {
      beforeMain,
      accesses,
      trailing: [],
      ...(atEntry && { atEntry }),
      ...(atExit && { atExit }),
      ...(handedBackAt === undefined ? {} : { handedBackAt }),
    };
  }
  if (returned) throw new Error("The program returned to BASIC instead of looping forever");
  // Count, without stopping, everything that follows the last expected store.
  for (const [checkpoint, watch] of [...watches].filter(([, entry]) => entry.record !== "count")) {
    await monitor.deleteCheckpoint(checkpoint);
    watches.delete(checkpoint);
    watches.set(await monitor.setAccessTracepoint(watch.address, watch.operation), {
      ...watch,
      record: "count",
    });
  }
  monitor.takeCheckpointHits();
  const looping = await confirmLooping(monitor, layout.code, basicReturn);
  const trailing = [...looping, ...monitor.takeCheckpointHits()].flatMap((hit) => {
    if (hit === basicReturn) throw new Error("The program returned to BASIC while looping");
    const watch = watches.get(hit);
    return watch === undefined ? [] : [{ operation: watch.operation, address: watch.address }];
  });
  return { beforeMain, accesses, trailing, ...(atEntry && { atEntry }) };
}

/** Build a source for one profile and mode, start it in the emulator and inspect it once. */
async function withRunningBuild<T>(
  source: string,
  profile: Profile,
  mode: Mode,
  inspect: (monitor: ViceMonitor, layout: Layout) => Promise<T>,
): Promise<T> {
  return withProfileProject(source, profile, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const layout = readLayout(await readProfileArtifacts(built), source);
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      profile,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    try {
      return await inspect(runtime.monitor, layout);
    } finally {
      await stopVice(runtime);
    }
  });
}

/** Build one witness for one profile and mode, run it once and keep what it showed. */
async function launch(witness: Witness, profile: Profile, mode: Mode): Promise<Run> {
  return withRunningBuild(witness.source, profile, mode, async (monitor, layout) => ({
    layout,
    observation: await observe(monitor, layout, witness.plan(layout)),
  }));
}

/** Address of a plain absolute store to `target` in the program's own code. */
async function findStore(monitor: ViceMonitor, layout: Layout, target: number): Promise<number> {
  for (const [start, end] of layout.code) {
    const bytes = await monitor.readMemory(start, end - 1);
    for (let index = 0; index + 2 < bytes.length; index += 1) {
      const form = FORMS.get(required(bytes[index], "opcode"));
      if (
        form?.action === "store" &&
        form.mode === "absolute" &&
        (bytes[index + 1]! | (bytes[index + 2]! << 8)) === target
      )
        return start + index;
    }
  }
  throw new Error(`No absolute store to ${hex(target, 4)} in the program's code`);
}

/** The watched accesses before `main` that are not start-up's own work for this program. */
function beyondStartUpWork(
  accesses: readonly Access[],
  work: StartUpWork,
  layout: Layout,
): Access[] {
  const cleared = new Set<number>();
  return accesses.filter((access) => {
    if (access.operation === "load") return !(work.loads ?? []).includes(access.address);
    if (
      (work.stores ?? []).some(([start, end]) => access.address >= start && access.address <= end)
    )
      return false;
    const clear =
      (work.clears ?? []).includes(access.address) &&
      !cleared.has(access.address) &&
      access.value === 0x00 &&
      access.at !== undefined &&
      inProgram(layout.startUp, access.at - 1);
    if (clear) cleared.add(access.address);
    return !clear;
  });
}

describe.sequential("raw access beside a loop in VICE", () => {
  for (const witness of WITNESSES)
    for (const profile of witness.profiles)
      describe.each(MODES)(`${witness.name} on ${profile} in %s`, (mode) => {
        let run: Run | undefined;
        beforeAll(async () => {
          run = await launch(witness, profile, mode);
        }, 240_000);

        it("should make no watched access before main except start-up's own work", () => {
          const { layout, observation } = required(run, "the run");
          const work = witness.startUp?.(layout) ?? {};
          expect(
            beyondStartUpWork(observation.beforeMain, work, layout).map(
              (access) =>
                show(access) +
                (access.at !== undefined && inProgram(layout.startUp, access.at - 1)
                  ? " in start-up code"
                  : ""),
            ),
          ).toEqual([]);
        });

        for (const { name, verify } of witness.checks)
          it(name, () => verify(required(run, "the run")));
      });
});

describe.sequential("raw access beside a loop: reading a store followed by an interrupt", () => {
  // The observation code must still read a store's value when an interrupt
  // is taken right after it. This makes that happen on purpose in the voice
  // set-up, which runs with interrupts on. The VIC latches its raster flag
  // once a frame and this program never acknowledges it, so enabling the
  // raster interrupt just before the store of $09 to $D405 raises the
  // interrupt at once, while the store runs. VICE then reports the store's
  // stop at the KERNAL's interrupt entry, with the address right after the
  // store pushed as the return address: the interrupt followed the store
  // with no instruction between. The observation code must take the store
  // from the stack there and still read $09. The raster interrupt is then
  // disabled again.
  it("should read the stored $09 at the interrupt entry that follows the store", async () => {
    await withRunningBuild(VOICE_SETUP.source, PAL, "none", async (monitor, layout) => {
      await stopAt(monitor, PROGRAM_ENTRY);
      await monitor.writeMemory(0xc010, Uint8Array.from(VOICE_INPUT));
      await stopAt(monitor, layout.main);
      const storeAt = await findStore(monitor, layout, 0xd405);
      await stopAt(monitor, storeAt);
      expect((await monitor.readCpuRegisters()).p & INTERRUPT_DISABLE).toBe(0);
      const [flags, enabled] = await monitor.readIo(0xd019, 0xd01a);
      expect(required(flags, "VIC interrupt flags") & 0x01, "raster flag latched").toBe(0x01);
      const store = await monitor.setStoreCheckpoint(0xd405);
      await monitor.writeIo(0xd01a, Uint8Array.from([required(enabled, "VIC enable") | 0x01]));
      const { stop } = await resumeToHit(monitor, 30_000, (hits) => hits.includes(store));
      const { sp } = await monitor.readCpuRegisters();
      const pushed =
        (await byteAt(monitor, 0x100 | ((sp + 2) & 0xff))) |
        ((await byteAt(monitor, 0x100 | ((sp + 3) & 0xff))) << 8);
      const value = await storedValue(monitor, stop, 0xd405, layout.code);
      await monitor.deleteCheckpoint(store);
      await monitor.writeIo(0xd01a, Uint8Array.from([required(enabled, "VIC enable")]));
      expect(stop).toBe(INTERRUPT_ENTRIES[0]);
      expect(pushed).toBe(storeAt + 3);
      expect(value).toBe(0x09);
    });
  }, 240_000);
});

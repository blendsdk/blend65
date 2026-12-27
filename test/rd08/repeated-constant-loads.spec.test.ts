import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { runPrg } from "../../packages/compiler/test-support/mos6502-model.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * Within one function, an expert does not load a value into a register
 * again while that register, or another one, provably still holds it. A
 * constant stored to several places in a row is loaded once for the row,
 * even when other values are stored in between and a second register is
 * free to keep it. The order, number and values of every raw store and
 * every volatile read stay exactly as the source wrote them.
 *
 * The measured programs below have no local variables, so their limits
 * count only repeated loads, never whether a variable keeps its memory.
 * Built for `size`, each must fit the code bytes of the hand-written
 * assembly shown next to it; built for `speed`, it must also reach its last
 * store in no more clocks. Code bytes count every code block of the build
 * except platform start-up and the BASIC stub that launches it.
 *
 * Every published program, in every mode, also runs on a plain 6502 model
 * from `main`. The model has no KERNAL ROM, I/O chips or interrupts, so the
 * platform's start-up code cannot run in it; each program therefore ends in
 * an endless loop, and the run stops after a fixed clock budget. The run
 * records, in order, the volatile reads, the stores to the watched
 * addresses and every store to the I/O area, asked for or not, and
 * compares them with the source. The two byte stores of one `pokew` are
 * compared as a pair; their order inside the pair is not checked. A read
 * from an I/O register the source does not read is refused, so a value
 * cannot be fetched back from a device. A read-modify-write instruction on
 * a watched address is refused too: on the 6510 it writes twice, and the
 * model would show only one write.
 *
 * The counterexamples are places where a value must not be reused. They
 * are checked by their traces only.
 *
 * The raster programs at the end wait for a screen line and then write
 * colours with repeated constants. Their write times, measured from the
 * start of the line, may not grow beyond the times recorded for the
 * current compiler.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

const MAIN = "src/game.blend::Game.main";
const IO_FIRST = 0xd000;
const IO_LAST = 0xdfff;
const CLOCK_BUDGET = 50_000;

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/** One traced event, or a group of events whose order inside the group is not checked. */
type Step = string | readonly string[];

interface Run {
  /** Values returned by successive volatile reads of each address the source reads. */
  readonly inputs: Readonly<Record<number, readonly number[]>>;
  /** The source's ordered reads (`read $c010`) and watched stores (`$d020=6`). */
  readonly trace: readonly Step[];
}

interface Program {
  readonly name: string;
  readonly source: string;
  /** Inclusive address ranges whose stores are traced besides the I/O area. */
  readonly watched: readonly (readonly [number, number])[];
  readonly runs: readonly Run[];
}

interface Limited extends Program {
  /** Code bytes of the hand-written assembly in `size`. */
  readonly size: number;
  /** Code bytes and clocks up to and including the last store in `speed`. */
  readonly speed: { readonly bytes: number; readonly clocks: number };
}

/** The two byte stores of one `pokew`, low byte at `address`; their order is not checked. */
function word(address: number, value: number): readonly string[] {
  return [store(address, value & 0xff), store(address + 1, value >> 8)];
}

function store(address: number, value: number): string {
  return `$${address.toString(16)}=${value}`;
}

function read(address: number): string {
  return `read $${address.toString(16)}`;
}

// ---------------------------------------------------------------------------
// Measured programs

// Hand-written, `size` and `speed`: 37 bytes, 42 clocks to the last store.
//   lda #5 / sta $C100 / ldx #0 / stx $C101         2+3+2+3   2+4+2+4
//   lda #3 / sta $C102 / stx $C103                  2+3+3     2+4+4
//   lda #1 / sta $C104 / stx $C105                  2+3+3     2+4+4
//   lda #200 / sta $C106 / stx $C107                2+3+3     2+4+4
//   loop: jmp loop                                  3         (after the last store)
// Every high byte is zero; X keeps it while A carries the low bytes.
const PLAYER_SCORES: Limited = {
  name: "four word counters reset to small values",
  source: `module Game;
function main(): void {
  pokew($C100, 5);
  pokew($C102, 3);
  pokew($C104, 1);
  pokew($C106, 200);
  while (true) {}
}`,
  watched: [[0xc100, 0xc107]],
  runs: [
    {
      inputs: {},
      trace: [word(0xc100, 5), word(0xc102, 3), word(0xc104, 1), word(0xc106, 200)],
    },
  ],
  size: 37,
  speed: { bytes: 37, clocks: 42 },
};

// Hand-written, `size` and `speed`: 45 bytes, 52 clocks to the last store.
//   ldx #1 / stx $D027                              2+3       2+4
//   lda #100 / sta $D000 / stx $D028                2+3+3     2+4+4
//   lda #140 / sta $D002 / stx $D029                2+3+3     2+4+4
//   lda #180 / sta $D004                            2+3       2+4
//   lda #150 / sta $D001 / sta $D003 / sta $D005    2+3+3+3   2+4+4+4
//   lda #7 / sta $D015                              2+3       2+4
//   loop: jmp loop                                  3         (after the last store)
// The colour stays in X across the positions; the shared row stays in A.
const SPRITE_SETUP: Limited = {
  name: "three sprites with one colour and one row",
  source: `module Game;
function main(): void {
  poke($D027, 1);
  poke($D000, 100);
  poke($D028, 1);
  poke($D002, 140);
  poke($D029, 1);
  poke($D004, 180);
  poke($D001, 150);
  poke($D003, 150);
  poke($D005, 150);
  poke($D015, 7);
  while (true) {}
}`,
  watched: [[0xd000, 0xd02e]],
  runs: [
    {
      inputs: {},
      trace: [
        store(0xd027, 1),
        store(0xd000, 100),
        store(0xd028, 1),
        store(0xd002, 140),
        store(0xd029, 1),
        store(0xd004, 180),
        store(0xd001, 150),
        store(0xd003, 150),
        store(0xd005, 150),
        store(0xd015, 7),
      ],
    },
  ],
  size: 45,
  speed: { bytes: 45, clocks: 52 },
};

// Hand-written, `size` and `speed`: 15 bytes, 16 clocks to the last store.
//   lda $C010 / sta $C100 / sta $0400 / sta $D020   3+3+3+3   4+4+4+4
//   loop: jmp loop                                  3         (after the last store)
// `lives` keeps its memory; the value is still in A for both uses.
const STORED_THEN_SHOWN: Limited = {
  name: "a counter stored and shown right away",
  source: `module Game;
place(at: $C100) let lives: byte;
function main(): void {
  lives = peek($C010);
  poke($0400, lives);
  poke($D020, lives);
  while (true) {}
}`,
  watched: [
    [0x0400, 0x0400],
    [0xd020, 0xd020],
  ],
  runs: [{ inputs: { 0xc010: [9] }, trace: [read(0xc010), store(0x0400, 9), store(0xd020, 9)] }],
  size: 15,
  speed: { bytes: 15, clocks: 16 },
};

const MEASURED = [PLAYER_SCORES, SPRITE_SETUP, STORED_THEN_SHOWN] as const;

// ---------------------------------------------------------------------------
// Counterexamples: a value that must not be reused

const BORDER: readonly (readonly [number, number])[] = [[0xd020, 0xd021]];

const RASTER_READ_TWICE: Program = {
  name: "a volatile register read twice",
  source: `module Game;
function main(): void {
  poke($D020, peek($D012));
  poke($D021, peek($D012));
  while (true) {}
}`,
  watched: BORDER,
  runs: [
    {
      inputs: { 0xd012: [10, 20] },
      trace: [read(0xd012), store(0xd020, 10), read(0xd012), store(0xd021, 20)],
    },
  ],
};

const CHANGED_BY_CALL: Program = {
  name: "a variable changed by a called function",
  source: `module Game;
let level: byte = 0;
function nextLevel(): void {
  level = level + 1;
}
function main(): void {
  level = 4;
  poke($D020, level);
  nextLevel();
  poke($D021, level);
  while (true) {}
}`,
  watched: BORDER,
  runs: [{ inputs: {}, trace: [store(0xd020, 4), store(0xd021, 5)] }],
};

/**
 * `fill` reads a word and walks its table with two indexes, so it is
 * expected to leave other values in A, X and Y; none of them can be 3, the
 * caller's colour, which is needed again after the call.
 */
const NEEDED_AFTER_A_BUSY_CALL: Program = {
  name: "a caller's value needed again after a call that uses the registers",
  source: `module Game;
let table: byte[8];
function fill(): void {
  let seed: word = peekw($C030);
  for (let i: byte = 0; i < 8; i += 1) {
    table[i] = table[7 - i] ^ lo(seed);
  }
  poke($D021, hi(seed));
}
function main(): void {
  let colour: byte = peek($C010);
  poke($D020, colour);
  fill();
  poke($D020, colour);
  poke($D022, colour);
  while (true) {}
}`,
  watched: [[0xd020, 0xd022]],
  runs: [
    {
      inputs: { 0xc010: [3], 0xc030: [0x77], 0xc031: [0x99] },
      trace: [
        read(0xc010),
        store(0xd020, 3),
        [read(0xc030), read(0xc031)],
        store(0xd021, 0x99),
        store(0xd020, 3),
        store(0xd022, 3),
      ],
    },
  ],
};

const CHANGED_THROUGH_ARRAY: Program = {
  name: "an array element changed through a run-time index",
  source: `module Game;
let slots: byte[4];
function main(): void {
  slots[1] = 7;
  poke($D020, slots[1]);
  slots[peek($C010) & 3] = 9;
  poke($D021, slots[1]);
  while (true) {}
}`,
  watched: BORDER,
  runs: [
    { inputs: { 0xc010: [1] }, trace: [store(0xd020, 7), read(0xc010), store(0xd021, 9)] },
    { inputs: { 0xc010: [2] }, trace: [store(0xd020, 7), read(0xc010), store(0xd021, 7)] },
  ],
};

const DIFFERENT_ARMS: Program = {
  name: "different values from the two arms of an if",
  source: `module Game;
function main(): void {
  let color: byte = 0;
  if (peek($C010) == 0) {
    color = 6;
  } else {
    color = 2;
  }
  poke($D020, color);
  poke($D021, 6);
  while (true) {}
}`,
  watched: BORDER,
  runs: [
    { inputs: { 0xc010: [0] }, trace: [read(0xc010), store(0xd020, 6), store(0xd021, 6)] },
    { inputs: { 0xc010: [1] }, trace: [read(0xc010), store(0xd020, 2), store(0xd021, 6)] },
  ],
};

/**
 * `value` may still be in a register at the `if`, but storing the constant
 * through another register changes the zero flag; the test must not use it.
 */
function flagAfterConstant(constant: number): Program {
  return {
    name: `a zero test after storing the constant ${constant}`,
    source: `module Game;
function main(): void {
  let value: byte = peek($C010);
  poke($D020, ${constant});
  if (value == 0) {
    poke($D021, 1);
  } else {
    poke($D021, 2);
  }
  while (true) {}
}`,
    watched: BORDER,
    runs: [
      {
        inputs: { 0xc010: [0] },
        trace: [read(0xc010), store(0xd020, constant), store(0xd021, 1)],
      },
      {
        inputs: { 0xc010: [5] },
        trace: [read(0xc010), store(0xd020, constant), store(0xd021, 2)],
      },
    ],
  };
}

const COUNTEREXAMPLES = [
  RASTER_READ_TWICE,
  CHANGED_BY_CALL,
  NEEDED_AFTER_A_BUSY_CALL,
  CHANGED_THROUGH_ARRAY,
  DIFFERENT_ARMS,
  flagAfterConstant(0),
  flagAfterConstant(1),
] as const;

// ---------------------------------------------------------------------------
// Building, measuring and running

const builds = new Map<string, Promise<Artifacts>>();

/** Build a program once per mode and require the build to be for the requested machine. */
function build(program: Pick<Program, "name" | "source">, mode: Mode): Promise<Artifacts> {
  const key = `${mode}\n${program.source}`;
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(program.source, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success")
        throw new Error(`${program.name} in ${mode}: ${JSON.stringify(built.diagnostics)}`);
      const artifacts = await readProfileArtifacts(built);
      expect(artifacts.memory.profileId, `${program.name} in ${mode}`).toBe(PROFILE);
      return artifacts;
    });
    builds.set(key, pending);
  }
  return pending;
}

/** True for the two code blocks that are not the program's: platform start-up and the BASIC stub. */
function launcherCode(owner: Record<string, unknown>): boolean {
  return (
    (owner.kind === "platform" && owner.id === "startup") ||
    (owner.kind === "compiler" && owner.id === "basic.stub")
  );
}

/** Code bytes of the program: every CPU code block except start-up and the BASIC stub. */
function programCode({ memory }: Artifacts): { bytes: number; owners: string } {
  const code = profileRecords(memory.intervals).filter(
    (block) =>
      block.addressSpaceId === "cpu16" &&
      block.kind === "code" &&
      !launcherCode(profileRecord(block.owner)),
  );
  if (code.length === 0) throw new Error("The build reports no code for the program");
  let bytes = 0;
  for (const block of code) {
    const { start, end, size } = block;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      typeof size !== "number" ||
      !Number.isInteger(size) ||
      size <= 0 ||
      size !== end - start
    )
      throw new TypeError(`Block has no valid extent: ${JSON.stringify(block)}`);
    bytes += size;
  }
  return {
    bytes,
    owners: code.map((block) => `${String(block.id)}: ${String(block.size)}`).join(", "),
  };
}

/** The entry address of `main`, from the published debug symbols. */
function mainEntry({ debug }: Artifacts): number {
  const locations = profileRecords(debug.locations);
  for (const symbol of profileRecords(debug.symbols)) {
    if (symbol.kind !== "function" || symbol.qualifiedName !== MAIN) continue;
    const indexes: unknown = symbol.locationIndexes;
    if (!Array.isArray(indexes) || indexes.length !== 1) break;
    const location = locations[Number(indexes[0])];
    if (location === undefined) break;
    const availability = profileRecord(location.availability);
    const bytes = availability.bytesHex;
    if (availability.kind !== "constant" || typeof bytes !== "string") break;
    if (!/^[0-9a-f]{4}$/u.test(bytes)) break;
    return Number.parseInt(bytes.slice(0, 2), 16) | (Number.parseInt(bytes.slice(2), 16) << 8);
  }
  throw new TypeError("main has no constant entry address");
}

interface Traced {
  readonly events: readonly string[];
  /** Clocks from `main` up to and including the last traced store. */
  readonly lastStore: number;
}

interface Event {
  readonly text: string;
  /** Clocks from the start of the run up to and including the accessing instruction. */
  readonly clock: number;
}

function inIo(address: number): boolean {
  return address >= IO_FIRST && address <= IO_LAST;
}

/**
 * Run a PRG from `entry` until the clock budget and record, in order, the
 * reads `input` answers and the stores to the I/O area or a watched range.
 * Any other I/O read is refused, and so is a store that the same
 * instruction made right after reading the same address, which only a
 * read-modify-write instruction does.
 */
function observe(
  prg: Uint8Array,
  entry: number,
  until: number,
  watched: Program["watched"],
  input: (address: number, clock: number) => number | undefined,
): Event[] {
  const events: Event[] = [];
  let lastRead: { address: number; clock: number } | undefined;
  runPrg(prg, entry, {}, 2_000_000, {
    until,
    read: (address, clock) => {
      lastRead = { address, clock };
      const value = input(address, clock);
      if (value !== undefined) {
        events.push({ text: read(address), clock });
        return value;
      }
      if (inIo(address)) throw new Error(`I/O register $${address.toString(16)} was read`);
      return undefined;
    },
    write: (address, value, clock) => {
      if (!inIo(address) && !watched.some(([first, last]) => address >= first && address <= last))
        return;
      if (lastRead?.address === address && lastRead.clock === clock)
        throw new Error(`$${address.toString(16)} was changed by a read-modify-write instruction`);
      events.push({ text: store(address, value), clock });
    },
  });
  return events;
}

/**
 * Run a PRG from `entry` for the fixed clock budget. Each input address
 * returns its listed values one read at a time; a further read is refused.
 */
function trace(
  prg: Uint8Array,
  entry: number,
  watched: Program["watched"],
  inputs: Run["inputs"],
): Traced {
  const pending = new Map(
    Object.entries(inputs).map(([address, values]) => [Number(address), [...values]]),
  );
  const events = observe(prg, entry, CLOCK_BUDGET, watched, (address) => {
    const values = pending.get(address);
    if (values === undefined) return undefined;
    const value = values.shift();
    if (value === undefined) throw new Error(`$${address.toString(16)} was read too often`);
    return value;
  });
  const stores = events.filter(({ text }) => !text.startsWith("read "));
  return { events: events.map(({ text }) => text), lastStore: stores.at(-1)?.clock ?? 0 };
}

/**
 * Line the recorded events up with the expected steps: the events of a
 * group are sorted so that their order inside the group does not matter.
 * Unmatched events are kept, so missing and extra ones both show.
 */
function lineUp(
  events: readonly string[],
  steps: readonly Step[],
): { actual: string[]; expected: string[] } {
  const actual: string[] = [];
  const expected: string[] = [];
  let next = 0;
  for (const step of steps) {
    const group = typeof step === "string" ? [step] : [...step];
    expected.push([...group].sort().join(" & "));
    actual.push(
      events
        .slice(next, next + group.length)
        .sort()
        .join(" & "),
    );
    next += group.length;
  }
  actual.push(...events.slice(next));
  return { actual, expected };
}

/** Build, run every case and compare each trace with the source. */
async function expectTraces(program: Program, mode: Mode): Promise<Traced[]> {
  const artifacts = await build(program, mode);
  const entry = mainEntry(artifacts);
  return program.runs.map((run, index) => {
    const traced = trace(artifacts.prg, entry, program.watched, run.inputs);
    const { actual, expected } = lineUp(traced.events, run.trace);
    expect(actual, `${program.name} in ${mode}, case ${index + 1}`).toEqual(expected);
    return traced;
  });
}

// ---------------------------------------------------------------------------
// Checks

describe("repeated constant loads: the trace helpers", () => {
  it("should let the halves of a word store come in either order, and show extra events", () => {
    expect(lineUp(["$c101=0", "$c100=5", "$d020=1"], [word(0xc100, 5)])).toEqual({
      actual: ["$c100=5 & $c101=0", "$d020=1"],
      expected: ["$c100=5 & $c101=0"],
    });
  });

  it("should refuse a read of an I/O register the source does not read", () => {
    // Loaded at $C200: LDA #1 / STA $D020 / LDA $D020 / RTS.
    const snippet = Uint8Array.of(0x00, 0xc2, 0xa9, 0x01, 0x8d, 0x20, 0xd0, 0xad, 0x20, 0xd0, 0x60);
    expect(() => trace(snippet, 0xc200, BORDER, {})).toThrow("I/O register $d020 was read");
  });

  it("should trace a store to an I/O register nobody asked for", () => {
    // Loaded at $C200: LDA #1 / STA $D021 / RTS, with only $D020 watched.
    const snippet = Uint8Array.of(0x00, 0xc2, 0xa9, 0x01, 0x8d, 0x21, 0xd0, 0x60);
    expect(trace(snippet, 0xc200, [[0xd020, 0xd020]], {}).events).toEqual(["$d021=1"]);
  });

  it("should refuse a read-modify-write of a watched address", () => {
    // Loaded at $C200: INC $C100 / RTS.
    const snippet = Uint8Array.of(0x00, 0xc2, 0xee, 0x00, 0xc1, 0x60);
    expect(() => trace(snippet, 0xc200, [[0xc100, 0xc101]], {})).toThrow(
      "$c100 was changed by a read-modify-write instruction",
    );
  });

  it("should count clocks up to and including the last watched store", () => {
    // Loaded at $C200: LDX #1 / STX $D020 / STX $D021 / RTS, 2 + 4 + 4 clocks.
    const snippet = Uint8Array.of(0x00, 0xc2, 0xa2, 0x01, 0x8e, 0x20, 0xd0, 0x8e, 0x21, 0xd0, 0x60);
    expect(trace(snippet, 0xc200, BORDER, {})).toEqual({
      events: ["$d020=1", "$d021=1"],
      lastStore: 10,
    });
  });
});

describe("repeated constant loads: stores and reads keep the source's order", () => {
  for (const program of [...MEASURED, ...COUNTEREXAMPLES])
    describe(program.name, () => {
      it.each(MODES)(
        "should make the source's reads and stores in %s",
        async (mode) => {
          await expectTraces(program, mode);
        },
        180_000,
      );
    });
});

describe("repeated constant loads: code bytes and clocks", () => {
  for (const program of MEASURED)
    describe(program.name, () => {
      it("should fit the hand-written code bytes in size", async () => {
        const code = programCode(await build(program, "size"));
        expect
          .soft(code.bytes, `${program.name} in size: ${code.owners}`)
          .toBeLessThanOrEqual(program.size);
      }, 180_000);

      it("should fit the hand-written code bytes and clocks in speed", async () => {
        const artifacts = await build(program, "speed");
        const code = programCode(artifacts);
        expect
          .soft(code.bytes, `${program.name} in speed: ${code.owners}`)
          .toBeLessThanOrEqual(program.speed.bytes);
        const [run] = await expectTraces(program, "speed");
        if (run === undefined) throw new Error(`${program.name} has no run`);
        expect
          .soft(run.lastStore, `${program.name} in speed: clocks to the last store`)
          .toBeLessThanOrEqual(program.speed.clocks);
      }, 180_000);
    });
});

// ---------------------------------------------------------------------------
// Raster programs

const LINE_CLOCKS = 63;
const PAL_LINES = 312;
const RASTER = 0xd012;
const TIMED_LINE = 251;
const MARK = store(0xd022, 0);
const COLOURS = [
  [0xd020, 6],
  [0xd027, 1],
  [0xd021, 6],
  [0xd028, 1],
] as const;

const COLOUR_WRITES = COLOURS.map(
  ([address, value]) => `    poke($${address.toString(16).toUpperCase()}, ${value});`,
).join("\n");

interface Raster {
  readonly key: "loop" | "function";
  readonly name: string;
  readonly source: string;
  /** Starting offsets of the line clock: every clock of one line, more if the wait loop is longer. */
  readonly phases: number;
}

const WAIT_IN_LOOP: Raster = {
  key: "loop",
  name: "a wait with the read in the loop",
  source: `module Game;
function main(): void {
  while (true) {
    while (peek($D012) != 249) {}
    poke($D022, 0);
    while (peek($D012) != 251) {}
${COLOUR_WRITES}
  }
}`,
  phases: LINE_CLOCKS,
};

const WAIT_THROUGH_FUNCTION: Raster = {
  key: "function",
  name: "a wait with the read in a function that returns the line",
  source: `module Game;
function rasterLine(): byte {
  return peek($D012);
}
function main(): void {
  while (true) {
    while (rasterLine() != 249) {}
    poke($D022, 0);
    while (rasterLine() != 251) {}
${COLOUR_WRITES}
  }
}`,
  phases: LINE_CLOCKS,
};

/** The clock at which the timed line begins: the event every write is measured from. */
function timedLineStart(phase: number): number {
  return TIMED_LINE * LINE_CLOCKS - phase;
}

interface RasterRun {
  /** Clocks from the start of the timed line to each colour write, in write order. */
  readonly colours: readonly number[];
  /** Clocks from the start of the timed line to the read that ended the wait. */
  readonly ending: number;
  /** The longest time between two reads of the line in the timed wait. */
  readonly gap: number;
}

/** What $D012 returns at `clock`: the low byte of the line, as on a PAL machine. */
function lineAt(clock: number, phase: number): number {
  return (Math.floor((clock + phase) / LINE_CLOCKS) % PAL_LINES) & 0xff;
}

/**
 * Run a raster program with the line counter driven by the clock: the line
 * is floor((clock + phase) / 63) modulo 312. The run stops a few lines after
 * the timed line. The marker must follow a read that returned line 249, and
 * the colours a read that returned line 251 within that line, so a wait for
 * the wrong line cannot pass by writing early.
 */
function rasterRun(prg: Uint8Array, entry: number, phase: number): RasterRun {
  const events = observe(
    prg,
    entry,
    timedLineStart(phase) + 4 * LINE_CLOCKS,
    [],
    (address, clock) => (address === RASTER ? lineAt(clock, phase) : undefined),
  );
  const stores = events.filter(({ text }) => !text.startsWith("read "));
  expect(
    stores.map(({ text }) => text),
    `phase ${phase}: the marker and the colours`,
  ).toEqual([MARK, ...COLOURS.map(([address, value]) => store(address, value))]);
  const mark = stores[0]?.clock ?? 0;
  const first = stores[1]?.clock ?? 0;
  const polls = events
    .filter(({ text, clock }) => text === read(RASTER) && clock > mark && clock < first)
    .map(({ clock }) => clock);
  const ending = polls.at(-1);
  if (ending === undefined)
    throw new Error(`phase ${phase}: no read of the line before the colours`);
  const beforeMark = events
    .filter(({ text, clock }) => text === read(RASTER) && clock < mark)
    .at(-1)?.clock;
  expect(
    beforeMark === undefined ? undefined : lineAt(beforeMark, phase),
    `phase ${phase}: the line read before the marker`,
  ).toBe(249);
  expect(lineAt(ending, phase), `phase ${phase}: the line read that ends the wait`).toBe(
    TIMED_LINE,
  );
  expect(
    ending - timedLineStart(phase),
    `phase ${phase}: clocks into the timed line of the ending read`,
  ).toBeLessThan(LINE_CLOCKS);
  return {
    colours: stores.slice(1).map(({ clock }) => clock - timedLineStart(phase)),
    ending: ending - timedLineStart(phase),
    gap: Math.max(0, ...polls.slice(1).map((clock, index) => clock - (polls[index] ?? clock))),
  };
}

/** Run every phase of a raster program and check that all alignments of the line were seen. */
async function rasterRuns(raster: Raster, mode: Mode): Promise<RasterRun[]> {
  const artifacts = await build(raster, mode);
  const entry = mainEntry(artifacts);
  const runs = Array.from({ length: raster.phases }, (_, phase) =>
    rasterRun(artifacts.prg, entry, phase),
  );
  // The read that ends the wait comes 0 to gap - 1 clocks into the line; each
  // of those offsets must occur once the phases cover the whole wait loop.
  const gap = Math.max(...runs.map((run) => run.gap));
  expect(
    new Set(runs.map((run) => run.ending)).size,
    `${raster.name} in ${mode}: offsets of the ending read seen, for a wait loop of ${gap} clocks`,
  ).toBe(gap);
  return runs;
}

/**
 * Clocks from the start of the timed line to each colour write, recorded
 * for the current compiler, per phase. They are ceilings: a write may come
 * earlier, never later. `first` holds the first write for each phase; in
 * every phase the writes after it came `after` clocks later. `size` and
 * `speed` recorded the same times. Worst case per write: 18, 24, 30 and
 * 36 clocks for the wait in the loop, 36, 42, 48 and 54 for the wait
 * through the function.
 */
const RECORDED_LOOP = {
  first: [
    10, 11, 12, 13, 14, 15, 16, 17, 18, 10, 11, 12, 13, 14, 15, 16, 17, 18, 10, 11, 12, 13, 14, 15,
    16, 17, 18, 10, 11, 12, 13, 14, 15, 16, 17, 18, 10, 11, 12, 13, 14, 15, 16, 17, 18, 10, 11, 12,
    13, 14, 15, 16, 17, 18, 10, 11, 12, 13, 14, 15, 16, 17, 18,
  ],
  after: [0, 6, 12, 18],
} as const;

const RECORDED_FUNCTION = {
  first: [
    31, 32, 33, 34, 35, 36, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33,
    34, 35, 36, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
    16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
  ],
  after: [0, 6, 12, 18],
} as const;

const CEILINGS = {
  loop: { size: RECORDED_LOOP, speed: RECORDED_LOOP },
  function: { size: RECORDED_FUNCTION, speed: RECORDED_FUNCTION },
} as const;

describe("repeated constant loads: colour writes after a raster wait", () => {
  it("should refuse a wait that ends on the wrong line", () => {
    // Loaded at $C200: wait for line 249, mark $D022, then wait for line 250
    // instead of 251 before the four colours, and start again.
    const snippet = Uint8Array.of(
      ...[0x00, 0xc2],
      ...[0xad, 0x12, 0xd0, 0xc9, 0xf9, 0xd0, 0xf9], // LDA $D012 / CMP #249 / BNE
      ...[0xa9, 0x00, 0x8d, 0x22, 0xd0], // LDA #0 / STA $D022
      ...[0xad, 0x12, 0xd0, 0xc9, 0xfa, 0xd0, 0xf9], // LDA $D012 / CMP #250 / BNE
      ...[0xa9, 0x06, 0x8d, 0x20, 0xd0, 0xa9, 0x01, 0x8d, 0x27, 0xd0], // $D020 = 6, $D027 = 1
      ...[0xa9, 0x06, 0x8d, 0x21, 0xd0, 0xa9, 0x01, 0x8d, 0x28, 0xd0], // $D021 = 6, $D028 = 1
      ...[0x4c, 0x00, 0xc2], // JMP $C200
    );
    expect(() => rasterRun(snippet, 0xc200, 0)).toThrow(
      "phase 0: the line read that ends the wait",
    );
  });

  for (const raster of [WAIT_IN_LOOP, WAIT_THROUGH_FUNCTION])
    it.each(["size", "speed"] as const)(
      `should write no colour later than recorded after ${raster.name} in %s`,
      async (mode) => {
        const runs = await rasterRuns(raster, mode);
        const { first, after } = CEILINGS[raster.key][mode];
        expect([first.length, after.length]).toEqual([raster.phases, COLOURS.length]);
        const late = runs.flatMap((run, phase) =>
          run.colours.flatMap((time, write) => {
            const ceiling = (first[phase] ?? 0) + (after[write] ?? 0);
            return time > ceiling
              ? [`phase ${phase}, write ${write + 1}: ${time} > ${ceiling}`]
              : [];
          }),
        );
        const worst = COLOURS.map((_, write) =>
          Math.max(...runs.map((run) => run.colours[write] ?? 0)),
        );
        expect(late, `${raster.name} in ${mode}: worst per write ${worst.join(", ")}`).toEqual([]);
      },
      180_000,
    );
});

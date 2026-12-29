import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCost } from "../../test-support/build-cost-fixture.js";
import * as lifetimes from "../semantic/local-storage-lifetimes.js";
import * as protection from "../storage/run-time-read-protection.js";
import * as knownValues from "./known-values-candidate.js";
import * as registerValues from "./register-values-candidate.js";

/**
 * Programs in which a private value can use the byte of a record or an array that is out of
 * use, and in which a read of a run-time address could find that byte.
 */

const TABLE = `module Game;
struct Actor { x: word; colour: byte; }
let table: byte[4] = [1, 2, 3, 4];
`;

/** The object is built after the private value was used, in the same function. */
const SAME_FUNCTION = `function draw(at: word, offset: byte): void {
  let next: byte = peek(at + offset);
  let sum: byte = next + table[next & 3];
  poke($C203, sum);
  poke($C204, sum ^ next);
  let actor: Actor = { x: peekw($C300) + offset, colour: peek($C302) };
  pokew($C200, actor.x);
  poke($C202, actor.colour);
}
function main(): void { draw(peekw($C110), 2); draw(peekw($C112), 5); }
`;
/** As above, with an array. */
const ARRAY = `function draw(at: word, offset: byte): void {
  let next: byte = peek(at + offset);
  let sum: byte = next + table[next & 3];
  poke($C203, sum);
  poke($C204, sum ^ next);
  let row: byte[3] = [peek($C300) + offset, peek($C301), peek($C302)];
  poke($C200, row[0]);
  poke($C201, row[1]);
  poke($C202, row[2]);
}
function main(): void { draw(peekw($C110), 2); draw(peekw($C112), 5); }
`;
/** The function that builds the record has returned before its caller stores the value. */
const CALLER = `function build(): void {
  let actor: Actor = { x: peekw($C300), colour: peek($C302) };
  pokew($C200, actor.x + 1);
  poke($C202, actor.colour);
}
function main(): void {
  build();
  let next: byte = peek(peekw($C110) + 2);
  let sum: byte = next + table[next & 3];
  poke($C203, sum);
  poke($C204, sum ^ next);
  build();
}
`;
/** Neither of the two functions calls the other. */
const UNRELATED = `function build(): void {
  let actor: Actor = { x: peekw($C300), colour: peek($C302) };
  pokew($C200, actor.x + 1);
  poke($C202, actor.colour);
}
function watch(at: word, offset: byte): void {
  let next: byte = peek(at + offset);
  let sum: byte = next + table[next & 3];
  poke($C203, sum);
  poke($C204, sum ^ next);
}
function main(): void { build(); watch(peekw($C110), 2); build(); watch(peekw($C112), 5); }
`;
/** Every way through `tile` returns, so nothing leads to the code behind its two switches. */
const RETURNING = `function tile(kind: byte, side: byte): byte {
  switch (kind) {
    case 0: switch (side) { case 0: return 1; default: return 2; }
    default: return 3;
  }
}
${SAME_FUNCTION.replace(
  "draw(peekw($C112), 5); }",
  `draw(peekw($C112), 5);
  poke($C205, tile(peek($C120), peek($C121)));
  poke($C206, tile(peek($C122), peek($C123)));
}`,
)}`;
/** `forever` never comes back, so the statements behind its call never run. */
const ENDLESS = `let count: byte = 0;
function forever(): void { while (true) { count = count + 1; } }
${SAME_FUNCTION.replace(
  "draw(peekw($C112), 5); }",
  `draw(peekw($C112), 5);
  forever();
  poke($C206, 1);
  poke($C207, peek($C121));
}`,
)}`;

/** The record is finished before `later` stores its private value. */
const RECORD =
  "let first:S={value:peekw($C300),colour:peek($C302)};pokew($C200,first.value+1);poke($C202,first.colour+1);";
const LATER = `struct S{value:word;colour:byte;}
function tick():void{poke($C205,1);poke($C206,2);}
function later():void{let seed:byte=peek($C121);let w:byte=seed+3;poke($C204,peek(peekw($C110)));poke($C20A,w);poke($C20B,w);}
`;
const irq = (handlers: string, main: string) => `module Game;
import {setIRQ,setIRQExclusive,restoreIRQ,setNMI,setNMIExclusive,restoreNMI} from c64.system;
${LATER}${handlers}
function main():void{${main}}
`;
const HANDLER = "interrupt function handler():void{tick();}";
const SECOND = "interrupt function second():void{poke($C207,1);}";

/** Records and private values that live across calls. */
const ACROSS_CALLS = `module Game;
struct Span { low: word; high: word; tag: byte; }
place(at: $C200) let log: word[64];
place(at: $C280) let count: byte = 0;
function note(value: word): void { log[count] = value; count += 1; }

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
}
`;
/** Records, arrays and private values in one function, also in a loop. */
const ONE_FUNCTION = `module Game;
struct Span { low: word; high: word; tag: byte; }
place(at: $C200) let log: word[64];
place(at: $C280) let count: byte = 0;
function note(value: word): void { log[count] = value; count += 1; }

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
}
`;

/**
 * A record is replaced as a whole and then read through an address. The store into the grid goes
 * to a run-time address, which leaves the cycles of most builds unknown.
 * @param first Statement in front of the calls.
 * @param last Statement behind them.
 */
const REPLACED = (first: string, last: string) => `module Game;
struct Pen { x: word; colour: byte; }
struct Cursor { column: byte; row: byte; }
struct Grid { before: byte; cells: byte[200]; after: byte; }
let wide: word = 500;
let tone: byte = 3;
place(at: $4000) let grid: Grid;
let cursor: Cursor = { column: 0, row: 0 };
function draw(at: const Cursor, value: byte): void {
  grid.cells[word(at.row) * 40 + word(at.column)] = value;
}
function setup(): void { cursor = { column: 3, row: 2 }; }
function main(): void { ${first} asm_sei(); setup(); draw(cursor, 1); ${last} }
`;
const PEN = "let pen: Pen = { x: wide, colour: tone }; wide = pen.x + 1; tone = pen.colour + 1;";

/** Records that are filled from memory, used and finished, one after another. */
const rect = (name: string, at: number) =>
  `let ${name}: Rect = { left: peekw($C00${at}), top: peekw($C00${at + 2}), colour: peek($C00${at + 4}) };`;
const ONE_AFTER_ANOTHER = `module Game;
struct Rect { left: word; top: word; colour: byte; }
function work(): void {
  ${rect("first", 0)}
  pokew($C100, first.left + first.top);
  poke($C102, first.colour + 1);
  ${rect("second", 5)}
  pokew($C103, second.left - second.top);
  poke($C105, second.colour + 2);
}
function main(): void { work(); }
`;

/** Loaded bytes, resident RAM and, when they are known, the most cycles a build may take. */
type Limits = readonly [bytes: number, ram: number, cycles?: number];

interface Program {
  readonly name: string;
  readonly source: string;
  readonly size: Limits;
  readonly speed: Limits;
  readonly balanced?: Limits;
  /** Modes in which sharing the byte saves memory. */
  readonly saves?: readonly string[];
}

const BOTH = ["size", "speed"];

/** What each program cost before a private value could share bytes with such an object. */
const PROGRAMS: readonly Program[] = [
  {
    name: "records that are used one after another",
    source: ONE_AFTER_ANOTHER,
    size: [233, 248, 319],
    speed: [233, 248, 319],
    balanced: [771, 832, 1028],
    saves: [...BOTH, "balanced"],
  },
  {
    name: "a record built after the private value was used",
    source: TABLE + SAME_FUNCTION,
    size: [846, 915, 1319],
    speed: [846, 915, 1319],
  },
  {
    name: "an array built after the private value was used",
    source: TABLE + ARRAY,
    size: [826, 895, 1267],
    speed: [826, 895, 1267],
  },
  {
    name: "a record of a function that has returned",
    source: TABLE + CALLER,
    size: [792, 857, 1143],
    speed: [792, 857, 1143],
  },
  {
    name: "a record of an unrelated function",
    source: TABLE + UNRELATED,
    size: [847, 914, 1325],
    speed: [847, 914, 1325],
  },
  {
    name: "code behind switches that always return",
    source: TABLE + RETURNING,
    size: [895, 964, 1407],
    speed: [895, 964, 1407],
  },
  {
    name: "statements behind a call that never returns",
    source: TABLE + ENDLESS,
    size: [876, 946, 920],
    speed: [876, 946, 920],
  },
  {
    name: "a function value that main calls, and an interrupt handler",
    source: irq(
      `function tock():void{poke($C207,3);}${HANDLER}`,
      `let action:fn():void=&tock;if(peek($C130)!=0){action=&later;}setIRQ(&handler);${RECORD}later();action();restoreIRQ();`,
    ),
    size: [868, 935],
    speed: [868, 943],
  },
  {
    name: "a function value that an interrupt handler calls",
    source: irq(
      `let action:fn():void=&tick;function tock():void{poke($C207,3);}interrupt function handler():void{action();}`,
      `if(peek($C130)!=0){action=&tock;}setIRQ(&handler);${RECORD}later();restoreIRQ();`,
    ),
    size: [893, 958, 1137],
    speed: [893, 958, 1137],
  },
  {
    name: "no interrupt handler",
    source: `module Game;${LATER}function main():void{tick();${RECORD}later();}`,
    size: [774, 835, 1042],
    speed: [774, 835, 1042],
    balanced: [804, 863, 1085],
    saves: BOTH,
  },
  {
    name: "an IRQ handler",
    source: irq(HANDLER, `setIRQ(&handler);${RECORD}later();restoreIRQ();`),
    size: [831, 894, 1109],
    speed: [831, 894, 1109],
    balanced: [854, 915, 1137],
    saves: BOTH,
  },
  {
    name: "two IRQ handlers",
    source: irq(
      `${HANDLER}${SECOND}`,
      `setIRQ(&handler);setIRQ(&second);${RECORD}later();restoreIRQ();restoreIRQ();`,
    ),
    size: [886, 951, 1185],
    speed: [886, 951, 1185],
    saves: BOTH,
  },
  {
    name: "an IRQ handler that is installed twice",
    source: irq(
      HANDLER,
      `setIRQ(&handler);${RECORD}later();restoreIRQ();setIRQ(&handler);later();restoreIRQ();`,
    ),
    size: [878, 941, 1267],
    speed: [878, 941, 1267],
    saves: BOTH,
  },
  {
    name: "an IRQ and an NMI handler",
    source: irq(
      `${HANDLER}${SECOND}`,
      `setIRQ(&handler);setNMI(&second);${RECORD}later();restoreNMI();restoreIRQ();`,
    ),
    size: [891, 956, 1175],
    speed: [891, 956, 1175],
    saves: BOTH,
  },
  {
    name: "an NMI handler",
    source: irq(HANDLER, `setNMI(&handler);${RECORD}later();restoreNMI();`),
    size: [879, 940, 1119],
    speed: [889, 952, 1099],
    saves: ["speed"],
  },
  {
    name: "an exclusive IRQ handler",
    source: irq(HANDLER, `setIRQExclusive(&handler);${RECORD}later();restoreIRQ();`),
    size: [863, 926, 1149],
    speed: [863, 926, 1149],
  },
  {
    name: "an exclusive NMI handler",
    source: irq(HANDLER, `setNMIExclusive(&handler);${RECORD}later();restoreNMI();`),
    size: [875, 936, 1119],
    speed: [880, 943, 1085],
  },
  {
    name: "records and private values that live across calls",
    source: ACROSS_CALLS,
    size: [1623, 1841],
    speed: [1633, 1878],
    balanced: [1829, 2044],
    saves: BOTH,
  },
  {
    // Without a record that lives shorter, the smaller recipe needs no second attempt.
    name: "a record used after a store to a run-time address",
    source: REPLACED("", PEN),
    size: [856, 1126],
    speed: [856, 1126],
  },
  {
    // The smaller recipe always needs a second attempt, so the known cycles stay.
    name: "a record used before a store to a run-time address",
    source: REPLACED(PEN, ""),
    size: [877, 1148],
    speed: [877, 1148, 1200],
  },
  {
    name: "records, arrays and private values in one function",
    source: ONE_FUNCTION,
    size: [2267, 2482],
    speed: [2267, 2505],
    balanced: [2712, 2926],
    saves: BOTH,
  },
];

const CASES = PROGRAMS.flatMap((program) =>
  (["size", "speed", "balanced"] as const).flatMap((mode) => {
    const { [mode]: limits, name, source, saves } = program;
    return limits === undefined
      ? []
      : [{ name, source, mode, limits, saves: saves?.includes(mode) === true }];
  }),
);

/** Let no value share the byte of an object: no recipe is built again, no life starts later. */
function withoutSharing(): void {
  vi.spyOn(protection, "sharesExposedByte").mockReturnValue(false);
  vi.spyOn(lifetimes, "shorterObjectLifetimes").mockReturnValue(new Map());
}

afterEach(() => vi.restoreAllMocks());

describe("a private value that can use the byte of an object out of use", () => {
  it.each(CASES)(
    "should not make a $mode build worse, with $name",
    async ({ source, mode, limits: [bytes, ram, cycles] }) => {
      const found = await buildCost(source, mode);
      expect(found.bytes).toBeLessThanOrEqual(bytes);
      expect(found.ram).toBeLessThanOrEqual(ram);
      if (cycles !== undefined) expect(found.cycles).toBeLessThanOrEqual(cycles);
    },
    60_000,
  );

  // The limits alone would also hold if something else had made these builds smaller.
  it.each(CASES.filter(({ saves }) => saves))(
    "should take less memory in a $mode build than when it cannot, with $name",
    async ({ source, mode }) => {
      // Measure byte sharing itself, without a separate rewrite winning both builds. A value in
      // a register needs no byte to share.
      vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
      vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
      const shared = await buildCost(source, mode);
      withoutSharing();
      const apart = await buildCost(source, mode);
      expect(shared.ram).toBeLessThan(apart.ram);
      expect(shared.bytes).toBeLessThanOrEqual(apart.bytes);
    },
    60_000,
  );
});

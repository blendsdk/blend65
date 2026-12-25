import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * A comparison of converted values must follow the types and values of its
 * operands as the language defines them, in every optimization mode:
 *
 * - Every comparison produces `boolean` and follows the same type-mixing
 *   rules as arithmetic. Two unsigned operands (`byte`, `word`) compare as
 *   unsigned numbers, two signed operands (`sbyte`, `sword`) as signed
 *   numbers, whatever an operand was converted from.
 * - Mixing signed and unsigned operands is a compile-time error, so no
 *   program here compares across signedness without a cast.
 * - A narrower operand of the same signedness widens to the wider type and
 *   keeps its value: `byte` to `word` by zero extension, `sbyte` to
 *   `sword` by sign extension, in a comparison as in an assignment.
 * - An explicit cast widens by the source's signedness, zero extension for
 *   `byte`, sign extension for `sbyte`, takes the low byte when it
 *   narrows, and then reads the bits as the target type. So `sword(200)`
 *   is 200, `word(sbyte -1)` is 65535, `sword(word 40000)` is -25536 and
 *   `sbyte(byte 200)` is -56.
 * - A literal next to a typed operand takes that operand's type when its
 *   value fits.
 *
 * The expected value of every comparison is computed here with ordinary
 * integers from the inputs by these rules. Each program reserves its input
 * tables, its results and a guard on each side of them with placed arrays
 * that have no initial value. It reads its inputs at run time from the
 * tables the test writes, goes through many input pairs in one run, and
 * writes one result byte per comparison from `$C000` on: 1 for true and 0
 * for false, or a count for the loops. Stores to the guards and to the input
 * tables are counted. A passing run is evidence from VICE only, not from
 * real hardware.
 *
 * The rule that a cast from `byte` to `sword` widens by zero extension, so
 * that the value is kept, is stated in the specification's evaluation of
 * signed types; the normative cast table does not list casts that widen
 * across signedness. These expected values follow that evaluation until the
 * pending decision on it settles otherwise.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** The BASIC stub's `SYS 2061` enters generated start-up here. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;

/** Results start here. */
const RESULTS = 0xc000;
/** Input tables: two byte-sized tables, a word table and a sword table, two bytes per entry. */
const FIRST_BYTES = 0xc800;
const SECOND_BYTES = 0xc880;
const WORDS_IN = 0xc900;
const SWORDS_IN = 0xca00;

type Range = readonly [start: number, end: number];
type Bytes = readonly (readonly [address: number, bytes: readonly number[]])[];

/** One comparison result the program writes, and what the rules make it. */
interface Case {
  readonly label: string;
  readonly expected: number;
}

interface Witness {
  readonly name: string;
  readonly source: string;
  readonly inputs: Bytes;
  readonly cases: readonly Case[];
}

const hex = (value: number, digits: number) => `$${value.toString(16).padStart(digits, "0")}`;

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

// ---------------------------------------------------------------------------
// The rules, with ordinary integers

type IntType = "byte" | "sbyte" | "word" | "sword";

/** The value `value` has as type `type`: its low 8 or 16 bits, read signed or unsigned. */
function valueAs(type: IntType, value: number): number {
  const bits = type === "byte" || type === "sbyte" ? 8 : 16;
  const size = 2 ** bits;
  const low = ((value % size) + size) % size;
  return (type === "sbyte" || type === "sword") && low >= size / 2 ? low - size : low;
}

const OPERATORS = [
  ["<", (a: number, b: number) => a < b],
  ["<=", (a: number, b: number) => a <= b],
  [">", (a: number, b: number) => a > b],
  [">=", (a: number, b: number) => a >= b],
  ["==", (a: number, b: number) => a === b],
  ["!=", (a: number, b: number) => a !== b],
] as const;

const truth = (value: boolean) => (value ? 1 : 0);

const BYTES = [0, 1, 127, 128, 200, 255];
const SBYTES = [-128, -1, 0, 1, 127];
const WORDS = [0, 1, 127, 128, 200, 255, 256, 32767, 32768, 65535];
const SWORDS = [-32768, -129, -128, -1, 0, 1, 127, 128, 255, 256, 32767];

/** Every byte against every sword: 66 pairs. */
const PAIRS = BYTES.flatMap((b) => SWORDS.map((s) => ({ b, s })));
/** Every byte against every byte: 36 pairs. */
const BYTE_PAIRS = BYTES.flatMap((a) => BYTES.map((b) => ({ a, b })));
/**
 * 110 mixed inputs. Each word value meets every sword value and every
 * sbyte value; every byte meets every sword, every sbyte and every word.
 */
const MIXED = Array.from({ length: 110 }, (_, k) => ({
  b: required(BYTES[k % 6], "byte"),
  t: required(SBYTES[k % 5], "sbyte"),
  w: required(WORDS[Math.floor(k / 11) % 10], "word"),
  s: required(SWORDS[k % 11], "sword"),
}));

const byteTable = (address: number, values: readonly number[]) =>
  [address, values.map((value) => value & 0xff)] as const;
const wordTable = (address: number, values: readonly number[]) =>
  [address, values.flatMap((value) => [value & 0xff, (value >> 8) & 0xff])] as const;

// ---------------------------------------------------------------------------
// Program text

/** One comparison written out as 1 or 0 through an `if`. */
const ifPoke = (condition: string, index: number) =>
  `    if (${condition}) { poke(out + ${index}, 1); } else { poke(out + ${index}, 0); }`;

/** The input tables a program can read, each placed at its own address. */
const TABLES = {
  values: (count: number) => `place(at: $C800) let values: byte[${count}];`,
  seconds: (count: number) => `place(at: $C880) let seconds: byte[${count}];`,
  words: (count: number) => `place(at: $C900) let words: word[${count}];`,
  limits: (count: number) => `place(at: $CA00) let limits: sword[${count}];`,
} as const;

/**
 * A program whose `main` runs `body` once for each of `count` inputs,
 * index `p`, writing `width` results per input. The program reserves
 * everything the test writes or watches with placed arrays: the input
 * tables it reads, and one array `area` that holds 16 guard bytes, the
 * results from `$C000` on, and 16 more guard bytes. The arrays have no
 * initial value, so their contents stay unknown until run time, and the
 * program names each of them, reading the inputs and writing the results
 * through their addresses.
 */
const program = (
  count: number,
  width: number,
  tables: readonly (keyof typeof TABLES)[],
  body: readonly string[],
  extra = "",
) =>
  `module Game;
place(at: $BFF0) let area: byte[${count * width + 32}];
${tables.map((table) => TABLES[table](count)).join("\n")}
${extra}
function main(): void {
  for (let p: byte = 0; p < ${count}; p += 1) {
    let out: word = &area[16] + word(p) * ${width};
${body.join("\n")}
  }
}`;

const READ_BYTE = "    let b: byte = peek(&values[0] + p);";
const READ_SWORD = "    let s: sword = sword(peekw(&limits[0] + word(p) * 2));";

const describePair = ({ b, s }: { b: number; s: number }) => `b=${b} s=${s}`;

// `sword(b)` on the left of every operator against a sword variable. The
// cast zero-extends the byte and keeps its value; both operands are sword,
// so each comparison is signed.
const LEFT: Witness = {
  name: "sword(byte) on the left against a sword variable",
  source: program(
    66,
    6,
    ["values", "limits"],
    [READ_BYTE, READ_SWORD, ...OPERATORS.map(([op], index) => ifPoke(`sword(b) ${op} s`, index))],
  ),
  inputs: [
    byteTable(
      FIRST_BYTES,
      PAIRS.map(({ b }) => b),
    ),
    wordTable(
      SWORDS_IN,
      PAIRS.map(({ s }) => s),
    ),
  ],
  cases: PAIRS.flatMap((pair) =>
    OPERATORS.map(([op, holds]) => ({
      label: `${describePair(pair)}: sword(b) ${op} s`,
      expected: truth(holds(pair.b, pair.s)),
    })),
  ),
};

// The same cast on the right of every operator.
const RIGHT: Witness = {
  name: "sword(byte) on the right against a sword variable",
  source: program(
    66,
    6,
    ["values", "limits"],
    [READ_BYTE, READ_SWORD, ...OPERATORS.map(([op], index) => ifPoke(`s ${op} sword(b)`, index))],
  ),
  inputs: LEFT.inputs,
  cases: PAIRS.flatMap((pair) =>
    OPERATORS.map(([op, holds]) => ({
      label: `${describePair(pair)}: s ${op} sword(b)`,
      expected: truth(holds(pair.s, pair.b)),
    })),
  ),
};

// The cast on both sides: two bytes, each widened to sword, compared signed.
// Both values stay 0 to 255, so the order is the same as the bytes' own.
const BOTH: Witness = {
  name: "sword(byte) on both sides",
  source: program(
    36,
    6,
    ["values", "seconds"],
    [
      "    let a: byte = peek(&values[0] + p);",
      "    let b: byte = peek(&seconds[0] + p);",
      ...OPERATORS.map(([op], index) => ifPoke(`sword(a) ${op} sword(b)`, index)),
    ],
  ),
  inputs: [
    byteTable(
      FIRST_BYTES,
      BYTE_PAIRS.map(({ a }) => a),
    ),
    byteTable(
      SECOND_BYTES,
      BYTE_PAIRS.map(({ b }) => b),
    ),
  ],
  cases: BYTE_PAIRS.flatMap((pair) =>
    OPERATORS.map(([op, holds]) => ({
      label: `a=${pair.a} b=${pair.b}: sword(a) ${op} sword(b)`,
      expected: truth(holds(pair.a, pair.b)),
    })),
  ),
};

const READ_MIXED = [
  "    let b: byte = peek(&values[0] + p);",
  "    let t: sbyte = sbyte(peek(&seconds[0] + p));",
  "    let w: word = peekw(&words[0] + word(p) * 2);",
  "    let s: sword = sword(peekw(&limits[0] + word(p) * 2));",
];

const mixedInputs: Bytes = [
  byteTable(
    FIRST_BYTES,
    MIXED.map(({ b }) => b),
  ),
  byteTable(
    SECOND_BYTES,
    MIXED.map(({ t }) => t),
  ),
  wordTable(
    WORDS_IN,
    MIXED.map(({ w }) => w),
  ),
  wordTable(
    SWORDS_IN,
    MIXED.map(({ s }) => s),
  ),
];

type Mixed = (typeof MIXED)[number];

/** A comparison over one mixed input: its source text and its value by the rules. */
interface Comparison {
  readonly text: string;
  readonly value: (input: Mixed) => boolean;
}

/** A program that runs the listed comparisons over every mixed input. */
function mixedWitness(
  name: string,
  comparisons: readonly Comparison[],
  setup: string[] = [],
): Witness {
  return {
    name,
    source: program(
      MIXED.length,
      comparisons.length,
      ["values", "seconds", "words", "limits"],
      [...READ_MIXED, ...setup, ...comparisons.map(({ text }, index) => ifPoke(text, index))],
    ),
    inputs: mixedInputs,
    cases: MIXED.flatMap((input) =>
      comparisons.map(({ text, value }) => ({
        label: `b=${input.b} t=${input.t} w=${input.w} s=${input.s}: ${text}`,
        expected: truth(value(input)),
      })),
    ),
  };
}

// Every other explicit conversion between the four integer types, each
// compared with an operand of its target type: widening across signedness
// (`word(sbyte)` sign-extends, so -1 becomes 65535), reinterpreting at the
// same size, explicit widening within one signedness, and narrowing, which
// keeps the low byte.
const EXPLICIT: Witness = mixedWitness("other explicit conversions", [
  { text: "word(t) < w", value: ({ t, w }) => valueAs("word", t) < w },
  { text: "word(t) >= w", value: ({ t, w }) => valueAs("word", t) >= w },
  { text: "sbyte(b) < t", value: ({ b, t }) => valueAs("sbyte", b) < t },
  { text: "byte(t) > b", value: ({ t, b }) => valueAs("byte", t) > b },
  { text: "sword(w) < s", value: ({ w, s }) => valueAs("sword", w) < s },
  { text: "s <= sword(w)", value: ({ w, s }) => s <= valueAs("sword", w) },
  { text: "word(s) > w", value: ({ s, w }) => valueAs("word", s) > w },
  { text: "w == word(s)", value: ({ s, w }) => w === valueAs("word", s) },
  { text: "sword(t) <= s", value: ({ t, s }) => t <= s },
  { text: "word(b) >= w", value: ({ b, w }) => b >= w },
  { text: "byte(w) == b", value: ({ w, b }) => valueAs("byte", w) === b },
  { text: "sbyte(s) > t", value: ({ s, t }) => valueAs("sbyte", s) > t },
  { text: "byte(s) >= b", value: ({ s, b }) => valueAs("byte", s) >= b },
  { text: "sbyte(w) != t", value: ({ w, t }) => valueAs("sbyte", w) !== t },
]);

// Implicit widening within one signedness: a byte operand next to a word
// zero-extends, an sbyte next to a sword sign-extends, on either side and
// against a literal that takes the wider type. Widening by assignment to a
// wider variable keeps the value as well.
const IMPLICIT: Witness = mixedWitness(
  "implicit widening within one signedness",
  [
    ...OPERATORS.map(([op, holds]) => ({
      text: `b ${op} w`,
      value: ({ b, w }: Mixed) => holds(b, w),
    })),
    { text: "w <= b", value: ({ b, w }) => w <= b },
    ...OPERATORS.map(([op, holds]) => ({
      text: `t ${op} s`,
      value: ({ t, s }: Mixed) => holds(t, s),
    })),
    { text: "s >= t", value: ({ t, s }) => s >= t },
    { text: "b < 300", value: ({ b }) => b < 300 },
    { text: "t > -129", value: ({ t }) => t > -129 },
    { text: "wide < w", value: ({ b, w }) => b < w },
    { text: "signed >= s", value: ({ t, s }) => t >= s },
  ],
  ["    let wide: word = b;", "    let signed: sword = t;"],
);

// `sword(b)` against constants, against a function's result and against an
// array element, and a function result or array element as the converted
// byte. The function and the array read the same tables the loop reads.
const OPERAND_KINDS_COMPARISONS: readonly {
  readonly text: string;
  readonly value: (pair: { b: number; s: number }) => boolean;
}[] = [
  { text: "sword(b) < -1", value: ({ b }) => b < -1 },
  { text: "sword(b) >= 128", value: ({ b }) => b >= 128 },
  { text: "sword(b) == 255", value: ({ b }) => b === 255 },
  { text: "sword(b) > -32768", value: ({ b }) => b > -32768 },
  { text: "sword(b) <= 127", value: ({ b }) => b <= 127 },
  { text: "sword(b) != 256", value: ({ b }) => b !== 256 },
  { text: "sword(b) > LIMIT", value: ({ b }) => b > -129 },
  { text: "sword(b) < 32767", value: ({ b }) => b < 32767 },
  { text: "-128 < sword(b)", value: ({ b }) => -128 < b },
  { text: "0 == sword(b)", value: ({ b }) => b === 0 },
  { text: "sword(b) < limitAt(p)", value: ({ b, s }) => b < s },
  { text: "limitAt(p) <= sword(b)", value: ({ b, s }) => s <= b },
  { text: "sword(byteAt(p)) > s", value: ({ b, s }) => b > s },
  { text: "sword(byteAt(p)) == limitAt(p)", value: ({ b, s }) => b === s },
  { text: "sword(b) >= limits[p]", value: ({ b, s }) => b >= s },
  { text: "limits[p] != sword(b)", value: ({ b, s }) => s !== b },
  { text: "sword(values[p]) < s", value: ({ b, s }) => b < s },
  { text: "sword(values[p]) <= limits[p]", value: ({ b, s }) => b <= s },
];

const OPERAND_KINDS: Witness = {
  name: "sword(byte) against constants, a function result and an array element",
  source: program(
    66,
    OPERAND_KINDS_COMPARISONS.length,
    ["values", "limits"],
    [
      READ_BYTE,
      READ_SWORD,
      ...OPERAND_KINDS_COMPARISONS.map(({ text }, index) => ifPoke(text, index)),
    ],
    `const LIMIT: sword = -129;

function byteAt(p: byte): byte {
  return peek(&values[0] + p);
}

function limitAt(p: byte): sword {
  return sword(peekw(&limits[0] + word(p) * 2));
}
`,
  ),
  inputs: LEFT.inputs,
  cases: PAIRS.flatMap((pair) =>
    OPERAND_KINDS_COMPARISONS.map(({ text, value }) => ({
      label: `${describePair(pair)}: ${text}`,
      expected: truth(value(pair)),
    })),
  ),
};

// `sword(b)` in loop conditions and stored as booleans. The first loop
// counts up from `s` while `sword(b) > k`, at most three times; the second
// while `m <= sword(b)`; the third counts `j` from 0 while `sword(j) < s`.
// Then each comparison is stored in a boolean and written out later.
const CONTEXTS: Witness = {
  name: "sword(byte) in loop conditions and stored as booleans",
  source: program(
    66,
    9,
    ["values", "limits"],
    [
      READ_BYTE,
      READ_SWORD,
      "    let k: sword = s;",
      "    let n: byte = 0;",
      "    while (sword(b) > k && n < 3) {",
      "      k = k + 1;",
      "      n += 1;",
      "    }",
      "    poke(out, n);",
      "    let m: sword = s;",
      "    let c: byte = 0;",
      "    while (m <= sword(b) && c < 3) {",
      "      m = m + 1;",
      "      c += 1;",
      "    }",
      "    poke(out + 1, c);",
      "    let q: byte = 0;",
      "    for (let j: byte = 0; sword(j) < s && j < 3; j += 1) {",
      "      q += 1;",
      "    }",
      "    poke(out + 2, q);",
      ...OPERATORS.map(([op], index) => `    let r${index}: boolean = sword(b) ${op} s;`),
      ...OPERATORS.map((_, index) => ifPoke(`r${index}`, index + 3)),
    ],
  ),
  inputs: LEFT.inputs,
  cases: PAIRS.flatMap((pair) => {
    const { b, s } = pair;
    return [
      {
        label: `${describePair(pair)}: loop while sword(b) > k`,
        expected: b > s ? Math.min(3, b - s) : 0,
      },
      {
        label: `${describePair(pair)}: loop while m <= sword(b)`,
        expected: s <= b ? Math.min(3, b - s + 1) : 0,
      },
      {
        label: `${describePair(pair)}: loop while sword(j) < s`,
        expected: Math.min(3, Math.max(0, s)),
      },
      ...OPERATORS.map(([op, holds]) => ({
        label: `${describePair(pair)}: stored sword(b) ${op} s`,
        expected: truth(holds(b, s)),
      })),
    ];
  }),
};

// The control case: the converted value is first stored in a sword variable
// and then compared, so the comparison has two plain sword operands.
const STORED_FIRST: Witness = {
  name: "sword(byte) stored in a variable first",
  source: program(
    66,
    6,
    ["values", "limits"],
    [
      READ_BYTE,
      READ_SWORD,
      "    let wide: sword = sword(b);",
      ...OPERATORS.map(([op], index) => ifPoke(`wide ${op} s`, index)),
    ],
  ),
  inputs: LEFT.inputs,
  cases: PAIRS.flatMap((pair) =>
    OPERATORS.map(([op, holds]) => ({
      label: `${describePair(pair)}: wide ${op} s`,
      expected: truth(holds(pair.b, pair.s)),
    })),
  ),
};

const WITNESSES = [LEFT, RIGHT, BOTH, EXPLICIT, IMPLICIT, OPERAND_KINDS, CONTEXTS, STORED_FIRST];

// ---------------------------------------------------------------------------
// Running a program in the emulator

/** The entry address of `main`, from the debug record. */
function mainEntry(artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>): number {
  const locations = profileRecords(artifacts.debug.locations);
  for (const symbol of profileRecords(artifacts.debug.symbols)) {
    if (symbol.kind !== "function" || symbol.qualifiedName !== "src/game.blend::Game.main")
      continue;
    if (!Array.isArray(symbol.locationIndexes) || symbol.locationIndexes.length !== 1) break;
    const location = required(locations[symbol.locationIndexes[0] as number], "main's location");
    const availability = profileRecord(location.availability);
    const bytes = availability.bytesHex;
    if (
      availability.kind !== "constant" ||
      typeof bytes !== "string" ||
      !/^[0-9a-f]{4}$/u.test(bytes)
    )
      break;
    return Number.parseInt(bytes.slice(0, 2), 16) | (Number.parseInt(bytes.slice(2), 16) << 8);
  }
  throw new TypeError("main has no constant entry address");
}

/**
 * Resume and wait for the next stop, which must bring the expected
 * checkpoint hits; return every hit taken.
 */
async function resumeToHit(
  monitor: ViceMonitor,
  expected: (hits: readonly number[]) => boolean,
): Promise<readonly number[]> {
  const stopped = monitor.waitForStop(60_000);
  await monitor.resume();
  const stop = await stopped;
  const hits = monitor.takeCheckpointHits();
  if (!expected(hits))
    throw new Error(
      `Stopped at ${hex(stop, 4)} without the expected checkpoint: ${hits.join(", ")}`,
    );
  return hits;
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    await resumeToHit(monitor, (hits) => hits.includes(checkpoint));
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

interface Observation {
  readonly results: readonly number[];
  /** Start of each guarded range that received a store, in order. */
  readonly guardStores: readonly number[];
}

/**
 * Run a program from `main` until it returns to BASIC. When `main` starts,
 * the inputs are written and every result byte is set to `$FF`, a value no
 * result can have. Stores to the 16 bytes before and after the results and
 * to the input tables are counted until the return to BASIC.
 */
async function observe(monitor: ViceMonitor, main: number, witness: Witness): Promise<Observation> {
  const count = witness.cases.length;
  await stopAt(monitor, PROGRAM_ENTRY);
  await stopAt(monitor, main);
  await monitor.writeMemory(
    RESULTS,
    Uint8Array.from({ length: count }, () => 0xff),
  );
  for (const [address, bytes] of witness.inputs)
    await monitor.writeMemory(address, Uint8Array.from(bytes));
  const guarded: Range[] = [
    [RESULTS - 16, RESULTS - 1],
    [RESULTS + count, RESULTS + count + 15],
    ...witness.inputs.map(([address, bytes]): Range => [address, address + bytes.length - 1]),
  ];
  const guards = new Map<number, number>();
  for (const [start, end] of guarded)
    guards.set(await monitor.setAccessTracepointRange(start, end, "store"), start);
  const basicReturn = await monitor.setExecuteCheckpoint(BASIC_SYS_RETURN);
  monitor.takeCheckpointHits();
  const hits = await resumeToHit(monitor, (taken) => taken.includes(basicReturn));
  const guardStores = hits.flatMap((hit) => {
    const start = guards.get(hit);
    return start === undefined ? [] : [start];
  });
  const results = [...(await monitor.readMemory(RESULTS, RESULTS + count - 1))];
  return { results, guardStores };
}

/** Build one witness in one mode, run it once in the emulator and keep what it showed. */
async function launch(witness: Witness, mode: Mode): Promise<Observation> {
  return withProfileProject(witness.source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const main = mainEntry(await readProfileArtifacts(built));
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    try {
      return await observe(runtime.monitor, main, witness);
    } finally {
      await stopVice(runtime);
    }
  });
}

describe("widened comparisons: the expected values", () => {
  it("should convert by the language's rules", () => {
    expect([
      valueAs("sword", 200),
      valueAs("word", -1),
      valueAs("sword", 40000),
      valueAs("sbyte", 200),
    ]).toEqual([200, 65535, -25536, -56]);
    expect([
      valueAs("byte", 256 + 7),
      valueAs("sbyte", -32768),
      valueAs("byte", -129),
      valueAs("word", -32768),
    ]).toEqual([7, 0, 127, 32768]);
  });

  it("should use every input pair and leave no result unexpected", () => {
    expect(PAIRS).toHaveLength(66);
    expect(BYTE_PAIRS).toHaveLength(36);
    const seen = (pick: (input: Mixed) => string) => new Set(MIXED.map(pick)).size;
    expect(seen(({ w, s }) => `${w} ${s}`)).toBe(110);
    expect(seen(({ t, w }) => `${t} ${w}`)).toBe(50);
    expect(seen(({ b, s }) => `${b} ${s}`)).toBe(66);
    expect(seen(({ b, w }) => `${b} ${w}`)).toBe(60);
    for (const witness of WITNESSES) {
      expect(witness.cases.length, witness.name).toBeLessThanOrEqual(FIRST_BYTES - RESULTS - 16);
      expect(witness.cases.every(({ expected }) => expected !== 0xff)).toBe(true);
    }
  });

  // Everything the test writes or watches must be storage the program
  // itself reserves: each input table and the guard-and-result area is a
  // placed array without an initial value, of exactly the size used.
  it("should let every program reserve exactly the memory the test writes and watches", () => {
    const SIZES = new Map([
      ["byte", 1],
      ["word", 2],
      ["sword", 2],
    ]);
    for (const witness of WITNESSES) {
      const placed = [
        ...witness.source.matchAll(
          /place\(at: \$([0-9A-F]{4})\) let (\w+): (byte|word|sword)\[(\d+)\];/gu,
        ),
      ].map(([, at, name, type, count]) => ({
        name,
        start: Number.parseInt(required(at, "address"), 16),
        bytes: required(SIZES.get(required(type, "type")), "element size") * Number(count),
      }));
      const area = placed.find(({ name }) => name === "area");
      expect(area, witness.name).toEqual({
        name: "area",
        start: RESULTS - 16,
        bytes: witness.cases.length + 32,
      });
      for (const [address, bytes] of witness.inputs)
        expect(
          placed.some(({ start, bytes: size }) => start === address && size === bytes.length),
          `${witness.name}: input at ${hex(address, 4)}`,
        ).toBe(true);
      const ranges = placed
        .map(({ start, bytes }) => [start, start + bytes] as const)
        .sort(([left], [right]) => left - right);
      ranges
        .slice(1)
        .forEach(([start], index) =>
          expect(start, witness.name).toBeGreaterThanOrEqual(required(ranges[index], "range")[1]),
        );
    }
  });
});

describe.sequential("widened comparisons in VICE", () => {
  for (const witness of WITNESSES)
    describe.each(MODES)(`${witness.name} in %s`, (mode) => {
      let run: Observation | undefined;
      beforeAll(async () => {
        run = await launch(witness, mode);
      }, 240_000);

      it("should give every comparison the value the type rules define", () => {
        const { results } = required(run, "the run");
        const wrong = witness.cases.flatMap(({ label, expected }, index) => {
          const actual = results[index];
          return actual === expected ? [] : [`${label}: expected ${expected}, got ${actual}`];
        });
        expect(wrong, `${witness.name} in ${mode}: ${wrong.length} wrong`).toEqual([]);
      });

      it("should store nothing outside the results", () => {
        const { guardStores } = required(run, "the run");
        expect(guardStores.map((address) => hex(address, 4))).toEqual([]);
      });
    });
});

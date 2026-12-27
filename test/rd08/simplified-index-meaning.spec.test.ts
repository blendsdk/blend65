import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { MODES, type Program, mainEntry, read, store, trace } from "./walking-loop-support.js";

/**
 * The meaning of programs whose index arithmetic and repeated expressions
 * optimized builds simplify. Each program runs from `main` on a plain 6502
 * model in every mode; its volatile reads and stores must match values worked
 * out from the language rules, in order, and `main` must never return. An
 * index expression is evaluated in 16 bits, so `i + 10` with `i = 255` is
 * ordinal 265, while `byte(i + 10)` is 9. A failed bounds check ends in the
 * safety stop, `SEI` then a `JMP` to itself, which only the checked build may
 * hold. Whether ordinary stores may be reordered is undecided; the order here
 * is not a rule.
 */

const PROFILES = ["c64-pal-prg-kernal-6581", "c64-ntsc-prg-kernal-6581"] as const;
const TIMEOUT = 120_000;
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

const builds = new Map<string, Promise<Artifacts>>();

/** Build once per source, machine, mode and bounds-check setting, for the requested machine. */
function build(source: string, profile: string, mode: Mode, boundsCheck: boolean) {
  const key = [source, profile, mode, boundsCheck].join("\n");
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(source, profile, async (project) => {
      const built = await buildProject({ project, optimization: mode, boundsCheck });
      if (built.kind !== "success")
        throw new Error(`${profile} ${mode}: ${JSON.stringify(built.diagnostics)}`);
      const artifacts = await readProfileArtifacts(built);
      expect(artifacts.memory.profileId).toBe(profile);
      return artifacts;
    });
    builds.set(key, pending);
  }
  return pending;
}

/** Run every case of a program, require its trace and that `main` never returned; return the latest clock of a last store. */
async function expectRuns(program: Case, profile: string, mode: Mode) {
  const artifacts = await build(program.source, profile, mode, program.boundsCheck ?? false);
  const entry = mainEntry(artifacts);
  let clocks = 0;
  for (const run of program.runs) {
    const traced = trace(artifacts.prg, entry, program.watched ?? WATCHED, run);
    const label = `${program.name}, ${profile}, ${mode}, ${run.label}`;
    expect(traced.events, label).toEqual(run.trace);
    expect(traced.returned, `${label}: returned`).toBe(false);
    clocks = Math.max(clocks, traced.lastStore);
  }
  return { artifacts, clocks };
}

/** Lengths of the documented 6502 instructions, by opcode. */
const LENGTHS = new Map<number, number>();
for (const [length, opcodes] of [
  [1, "00 08 0a 18 28 2a 38 40 48 4a 58 60 68 6a 78 88 8a 98 9a a8 aa b8 ba c8 ca d8 e8 ea f8"],
  [
    2,
    "01 05 06 09 10 11 15 16 21 24 25 26 29 30 31 35 36 41 45 46 49 50 51 55 56 61 65 66 69 " +
      "70 71 75 76 81 84 85 86 90 91 94 95 96 a0 a1 a2 a4 a5 a6 a9 b0 b1 b4 b5 b6 c0 c1 c4 " +
      "c5 c6 c9 d0 d1 d5 d6 e0 e1 e4 e5 e6 e9 f0 f1 f5 f6",
  ],
  [
    3,
    "0d 0e 19 1d 1e 20 2c 2d 2e 39 3d 3e 4c 4d 4e 59 5d 5e 6c 6d 6e 79 7d 7e 8c 8d 8e 99 9d " +
      "ac ad ae b9 bc bd be cc cd ce d9 dd de ec ed ee f9 fd fe",
  ],
] as const)
  for (const opcode of opcodes.split(" ")) LENGTHS.set(Number.parseInt(opcode, 16), length);

/** The published memory map and the PRG it describes. */
interface Image {
  readonly memory: Record<string, unknown>;
  readonly prg: Uint8Array;
}

/** The BASIC line that starts the program: listed as code, but it is data. */
function isBasicStub(block: Record<string, unknown>): boolean {
  const owner = profileRecord(block.owner);
  return block.addressSpaceId === "cpu16" && owner.kind === "compiler" && owner.id === "basic.stub";
}

/**
 * Every instruction of the code blocks in the published memory map, decoded
 * from the PRG, as address and bytes. Only the BASIC stub is left out, and it
 * must be listed exactly once, at $0801. Each instruction must lie wholly
 * inside its code area and the PRG.
 */
function instructions({ memory, prg }: Image) {
  const blocks = profileRecords(memory.intervals);
  const stubs = blocks.filter(isBasicStub);
  if (stubs.length !== 1 || Number(stubs[0]!.start) !== 0x0801)
    throw new Error("Expected exactly one BASIC stub, at $0801");
  const load = prg[0]! | (prg[1]! << 8);
  const found: { readonly at: number; readonly bytes: readonly number[] }[] = [];
  for (const block of blocks) {
    const code = ["code", "helper"].includes(String(block.kind));
    if (block.addressSpaceId !== "cpu16" || !code || isBasicStub(block)) continue;
    const end = Number(block.start) + Number(block.size);
    for (let at = Number(block.start); at < end; ) {
      const offset = at - load + 2;
      const where = `$${at.toString(16)}`;
      const length = offset < 2 ? undefined : LENGTHS.get(prg[offset] ?? -1);
      if (length === undefined) throw new Error(`No documented instruction at ${where}`);
      if (at + length > end) throw new Error(`The instruction at ${where} runs past its code area`);
      if (offset + length > prg.length)
        throw new Error(`The instruction at ${where} runs past the PRG`);
      found.push({ at, bytes: [...prg.subarray(offset, offset + length)] });
      at += length;
    }
  }
  return found;
}

/** Whether the code holds the safety stop: `SEI` directly followed by a `JMP` to that `JMP`. */
function hasSafetyStop(image: Image): boolean {
  const code = instructions(image);
  return code.some(({ at, bytes }, index) => {
    const next = code[index + 1];
    const [opcode, low = 0, high = 0] = next?.bytes ?? [];
    return (
      bytes[0] === 0x78 && next?.at === at + 1 && opcode === 0x4c && (low | (high << 8)) === next.at
    );
  });
}

/** A program with the declarations, `out` at $C100, and `main` ending in an endless loop. */
function program(declarations: string, body: string): string {
  const main = `function main(): void {\n${body}\n  while (true) {}\n}`;
  return `module Game;\n${declarations}\nplace(at: $C100) let out: byte[16];\n${main}`;
}

/** `"r c010, c219=1"`: a read of $C010, then a store of 1 to $C219 (addresses hex, values decimal). */
function events(text: string): string[] {
  return text.split(/,\s*/u).map((event) => {
    const [address, value] = event.replace(/^r /u, "").split("=");
    const at = Number.parseInt(address!, 16);
    return value === undefined ? read(at) : store(at, Number(value));
  });
}

type Inputs = Record<number, number[]>;
type Memory = readonly (readonly [number, readonly number[]])[];
const run = (label: string, inputs: Inputs, text: string, memory: Memory = []) => ({
  label,
  inputs,
  memory,
  trace: events(text),
});
const WATCHED = [[0xc100, 0xc30f]] as const;

/** A program, the ranges whose stores are traced besides I/O, and its runs. */
interface Case extends Omit<Program, "watched"> {
  readonly watched?: Program["watched"];
  readonly boundsCheck?: boolean;
}

/** Volatile reads, repeated hardware writes, and ordinals 1 and 6 of a four-byte array. */
const DEVICES = program(
  "place(at: $C300) let small: byte[4];",
  `  out[0] = peek($D012) & 7;
  out[1] = peek($D012) & 7;
  let c: byte = peek($C010);
  poke($D020, c * 2 + 1);
  poke($D020, c * 2 + 1);
  let k: byte = peek($C011);
  small[k + 1] = 1;
  small[k + 6] = 7;`,
);
const DEVICE_INPUTS = { 0xd012: [0x0f, 0x23], 0xc010: [3], 0xc011: [0] };
const DEVICE_TRACE = "r d012, c100=7, r d012, c101=3, r c010, d020=7, d020=7, r c011, c301=1";

const MEANINGS: readonly Case[] = [
  {
    // 40 * 8 + 1 wraps to 65; ordinal 265 is $C309; byte(265) is 9; 3 + 65535
    // wraps to 2, and 0 + 65535 reaches $C1FF. Division truncates toward zero, so -7 / 2 - 6 is -9 ($F7), and
    // the negative ordinal -4 reaches below the array, to $C1FC.
    name: "wrapping and signed values",
    source: program(
      "place(at: $C200) let data: byte[16];",
      `  out[0] = peek($C010) * 8 + 1;
  let i: byte = peek($C011);
  data[i + 10] = 1;
  data[byte(i + 10)] = 2;
  let w: word = word(peek($C012));
  data[w + 65535] = 3;
  let s: sbyte = sbyte(peek($C013));
  out[1] = byte(s / 2 - 6);
  data[s + 3] = 9;
  if (s < -6) { out[2] = 1; } else { out[2] = 2; }`,
    ),
    runs: [
      run(
        "s -7",
        { 0xc010: [40], 0xc011: [255], 0xc012: [3], 0xc013: [0xf9] },
        "r c010, c100=65, r c011, c309=1, c209=2, r c012, c202=3, r c013, c101=247, c1fc=9, c102=1",
      ),
      run(
        "s -2",
        { 0xc010: [1], 0xc011: [0], 0xc012: [0], 0xc013: [0xfe] },
        "r c010, c100=9, r c011, c20a=1, c20a=2, r c012, c1ff=3, r c013, c101=249, c201=9, c102=2",
      ),
    ],
  },
  {
    name: "operands changed by an assignment, a call and a write through the address",
    source: program(
      "place(at: $C0F0) let g: byte;\nfunction bump(): void { g = g + 3; }",
      `  g = peek($C010);
  let a: byte = peek($C011);
  let b: byte = peek($C012);
  out[0] = a + b;
  b = 1;
  out[1] = a + b;
  out[2] = g + a;
  bump();
  out[3] = g + a;
  out[4] = g * 2;
  poke($C0F0, 9);
  out[5] = g * 2;`,
    ),
    runs: [
      run(
        "changes",
        { 0xc010: [10], 0xc011: [20], 0xc012: [30] },
        "r c010, r c011, r c012, c100=50, c101=21, c102=30, c103=33, c104=26, c105=18",
      ),
    ],
  },
  {
    name: "an operand an interrupt handler can change",
    source: program(
      `import { setIRQ } from c64.system;
place(at: $C0F0) let g: byte = 0;
interrupt function tick(): void { g = g + 1; }`,
      `  setIRQ(&tick);
  poke($D020, g + 1);
  poke($D021, g + 1);`,
    ),
    // Each read of g answers what the handler left there: 5, then 9.
    runs: [run("handler ran", { 0xc0f0: [5, 9] }, "r c0f0, d020=6, r c0f0, d021=10")],
  },
  {
    name: "a loop that changes the index and an array parameter",
    source: program(
      `place(at: $C200) let pixels: byte[64];
place(at: $C280) let other: byte[64];
function mark(t: byte[64], k: byte): void {
  t[k * 8 + 1] = 1;
  t[k * 8 + 3] = 3;
  t[k * 8 + 4] = 4;
}`,
      `  for (let i: byte = 0; i < 3; i += 1) {
    pixels[i * 8 + 1] = i;
    pixels[i * 8 + 4] = i + 5;
  }
  mark(other, peek($C010) & 7);
  mark(pixels, 7);`,
    ),
    runs: [
      run(
        "k 2",
        { 0xc010: [0x0a] },
        "c201=0, c204=5, c209=1, c20c=6, c211=2, c214=7, r c010, " +
          "c291=1, c293=3, c294=4, c239=1, c23b=3, c23c=4",
      ),
    ],
  },
  {
    // Unchecked, ordinal 6 of a four-byte array is the address 6 bytes past its start.
    name: "volatile reads, hardware writes and an index past the end",
    source: DEVICES,
    runs: [run("unchecked", DEVICE_INPUTS, `${DEVICE_TRACE}, c306=7`)],
  },
  {
    // The checked access never happens: the safety stop disables interrupts and loops.
    name: "the same access stopped with bounds checks",
    source: DEVICES,
    boundsCheck: true,
    runs: [run("checked", DEVICE_INPUTS, DEVICE_TRACE)],
  },
];

describe.each(PROFILES)("simplified index meaning on %s", (profile) => {
  describe.each(MEANINGS)("$name", (meaning) => {
    it.each(MODES)(
      "keeps the meaning in %s",
      async (mode) => {
        await expectRuns(meaning, profile, mode);
      },
      TIMEOUT,
    );
  });

  it.each(MODES)(
    "holds the safety stop only when bounds checks are on in %s",
    async (mode) => {
      const [checked, unchecked] = await Promise.all([
        build(DEVICES, profile, mode, true),
        build(DEVICES, profile, mode, false),
      ]);
      expect(hasSafetyStop(checked), "SEI, then JMP to itself, with checks").toBe(true);
      expect(hasSafetyStop(unchecked), "the same pair without checks").toBe(false);
    },
    TIMEOUT,
  );
});

it("finds the safety stop and refuses broken code the way the instruction table says", () => {
  const area = (start: number, size: number, kind = "program", id = "main") => ({
    addressSpaceId: "cpu16",
    kind: "code",
    start,
    size,
    owner: { kind, id },
  });
  const stub = area(0x0801, 12, "compiler", "basic.stub");
  const image = (size: number, ...bytes: number[]) => ({
    memory: { intervals: [stub, area(0xc000, size)] },
    prg: Uint8Array.of(0x00, 0xc0, ...bytes),
  });
  // At $C000: SEI / JMP $C001, then the same pair split by a NOP, and a JMP elsewhere.
  expect(hasSafetyStop(image(4, 0x78, 0x4c, 0x01, 0xc0))).toBe(true);
  expect(hasSafetyStop(image(5, 0x78, 0xea, 0x4c, 0x02, 0xc0))).toBe(false);
  expect(hasSafetyStop(image(4, 0x78, 0x4c, 0x00, 0xc0))).toBe(false);
  // JMP needs three bytes: the area ends after two, then the PRG does.
  expect(() => hasSafetyStop(image(2, 0x78, 0x4c, 0x01, 0xc0))).toThrow(/past its code area/u);
  expect(() => hasSafetyStop(image(4, 0x78, 0x4c, 0x01))).toThrow(/past the PRG/u);
  expect(() => hasSafetyStop(image(1, 0x02))).toThrow(/No documented/u);
});

import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { cost, readMnemonics } from "./emitted-routine-support.js";
import type { Artifacts, Instruction } from "./emitted-routine-support.js";
import { namedRoutine } from "./word-update-support.js";

/**
 * Arguments built from side-effect-free operands should be formed straight
 * from where those operands live and stored straight into the callee's
 * parameter storage, the way an expert writes a call. Volatile reads keep
 * their count and order: each `peek` and `peekw` is one access that happens
 * exactly once, in source order relative to every other volatile access, so
 * the two byte reads of one `peekw` are never interleaved with another
 * access.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];
const COSTED = ["size", "speed"] as const;

/** Each call in `main` publishes its arguments through a callee that logs them. */
const DELIVERY = `module Game;
place(at: $C120) let log: word[10];
place(at: $C140) let count: byte = 0;
let left: word = peekw($C000);
let right: word = peekw($C002);
let small: byte = peek($C004);
function sink(value: word): void { log[count] = value; count += 1; }
function pair(first: word, second: word): void {
  log[count] = first;
  log[count + 1] = second;
  count += 2;
}
function bump(): word { left += 1; return left + 5; }
function main(): void {
  sink(left + right);
  sink(left + 1000);
  sink(left + small);
  pair(left + right, right + 7);
  sink(peekw($C006) + peekw($C008));
  sink(word(peek($D012)) + left);
  pair(left + right, bump());
}`;

/** A shift whose count is a volatile read, between two other volatile copies. */
const SHIFT = `module Game;
let value: byte = peek($C000);
function main(): void {
  poke($C100, peek($C102));
  poke($C10A, value << peek($C101));
  poke($C103, peek($C104));
}`;

const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const [name, source] of [
    ["delivery", DELIVERY],
    ["shift", SHIFT],
  ] as const) {
    for (const mode of MODES) {
      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${name}/${mode}`, await readProfileArtifacts(built));
      });
    }
  }
}, 600_000);

/** A finished build of one program in one mode. */
function build(name: "delivery" | "shift", mode: Mode): Artifacts {
  const artifacts = builds.get(`${name}/${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  return artifacts;
}

/** Instructions that read a fixed memory byte. */
function readsMemory(instruction: Instruction): boolean {
  return (
    readMnemonics.has(instruction.mnemonic) &&
    (instruction.mode === "absolute" || instruction.mode === "zeroPage")
  );
}

/** Instructions that write a fixed memory byte. */
function writesMemory(instruction: Instruction): boolean {
  return (
    ["sta", "stx", "sty"].includes(instruction.mnemonic) &&
    (instruction.mode === "absolute" || instruction.mode === "zeroPage")
  );
}

/** Whether an instruction reads or writes memory through an index or a pointer. */
function indexedOrIndirect(instruction: Instruction): boolean {
  return (
    instruction.mode === "absoluteIndexed" ||
    instruction.mode === "zeroPageIndexed" ||
    (instruction.mode === "other" && instruction.mnemonic !== "jmp")
  );
}

/**
 * Split `main` into the instructions that prepare and make each of its first
 * six calls. Each piece runs from just after the previous call, or from the
 * start of `main`, through the instruction that enters the callee, which may
 * be a `JSR` or a `JMP`.
 */
function callSequences(artifacts: Artifacts): Instruction[][] {
  const main = namedRoutine(artifacts, "main");
  const entries = new Map(
    (["sink", "pair"] as const).map((name) => [linkedRoutine(artifacts, name).entry, name]),
  );
  const pieces: Instruction[][] = [];
  const targets: string[] = [];
  let current: Instruction[] = [];
  for (const { instruction } of main.decoded) {
    current.push(instruction);
    const callee =
      ["jsr", "jmp"].includes(instruction.mnemonic) && instruction.address !== undefined
        ? entries.get(instruction.address)
        : undefined;
    if (callee === undefined) continue;
    pieces.push(current);
    targets.push(callee);
    current = [];
  }
  expect(targets.slice(0, 6), `calls made by main:\n${main.lines.join("\n")}`).toEqual([
    "sink",
    "sink",
    "sink",
    "pair",
    "sink",
    "sink",
  ]);
  return pieces.slice(0, 6);
}

/** Show a call sequence in a failure message. */
function shown(sequence: readonly Instruction[]): string {
  return sequence.map((instruction) => instruction.text).join("\n");
}

/**
 * Addresses a call sequence stores and then reads back before the call,
 * which is what a temporary looks like.
 */
function readBack(sequence: readonly Instruction[]): number[] {
  const written = new Set<number>();
  const found: number[] = [];
  for (const instruction of sequence) {
    if (readsMemory(instruction) && written.has(instruction.address!))
      found.push(instruction.address!);
    if (writesMemory(instruction)) written.add(instruction.address!);
  }
  return found;
}

/**
 * The expert call sequences, with every operand and parameter byte in
 * absolute memory; a zero-page home only makes them shorter. MOS sizes:
 * `LDA`/`ADC`/`STA` absolute 3 bytes, immediate 2, `CLC` 1, `JSR` 3.
 *
 * - `sink(left + right)`: LDA left; CLC; ADC right; STA p; LDA left+1;
 *   ADC right+1; STA p+1; JSR sink. 8 instructions, 3+1+3+3+3+3+3+3 = 22 bytes.
 * - `sink(left + 1000)`: LDA left; CLC; ADC #$E8; STA p; LDA left+1;
 *   ADC #$03; STA p+1; JSR sink. 8 instructions, 3+1+2+3+3+2+3+3 = 20 bytes.
 * - `sink(left + small)`: LDA left; CLC; ADC small; STA p; LDA left+1;
 *   ADC #0; STA p+1; JSR sink. 8 instructions, 3+1+3+3+3+2+3+3 = 21 bytes.
 * - `pair(left + right, right + 7)`: the first argument as above without the
 *   call (7 instructions, 19 bytes), then LDA right; CLC; ADC #7; STA q;
 *   LDA right+1; ADC #0; STA q+1 (7 instructions, 3+1+2+3+3+2+3 = 17 bytes),
 *   then JSR pair. 15 instructions, 19+17+3 = 39 bytes.
 *
 * The carry from the first argument's high byte cannot be assumed clear, so
 * the second argument keeps its own `CLC`.
 */
const DIRECT_CASES = [
  { name: "two word variables", index: 0, instructions: 8, bytes: 22, reads: ["left", "right"] },
  { name: "a word variable and a constant", index: 1, instructions: 8, bytes: 20, reads: ["left"] },
  {
    name: "a byte widened to a word",
    index: 2,
    instructions: 8,
    bytes: 21,
    reads: ["left", "small"],
  },
  {
    name: "two arguments",
    index: 3,
    instructions: 15,
    bytes: 39,
    reads: ["left", "right", "right"],
  },
] as const;

/** Declarations of the operand variables, as written in the program. */
const DECLARATIONS = {
  left: { text: "let left: word = peekw($C000);", size: 2 },
  right: { text: "let right: word = peekw($C002);", size: 2 },
  small: { text: "let small: byte = peek($C004);", size: 1 },
} as const;

/** Every byte the case's operands occupy, one entry per expected read. */
function operandBytes(
  artifacts: Artifacts,
  names: readonly (keyof typeof DECLARATIONS)[],
): number[] {
  return names
    .flatMap((name) => {
      const { text, size } = DECLARATIONS[name];
      const home = libraryGlobalAddress(artifacts, DELIVERY, text, size, "src/game.blend");
      return size === 1 ? [home] : [home, home + 1];
    })
    .sort((a, b) => a - b);
}

describe("direct operand delivery", () => {
  for (const { name, index, instructions, bytes, reads } of DIRECT_CASES) {
    describe(name, () => {
      // Every check reports on its own, so one failure does not hide the rest.
      it.each(COSTED)("should form the argument straight from its operands in %s", (mode) => {
        const artifacts = build("delivery", mode);
        const sequence = callSequences(artifacts)[index]!;
        expect.soft(readBack(sequence), `temporaries in:\n${shown(sequence)}`).toEqual([]);
        expect
          .soft(
            sequence
              .filter(readsMemory)
              .map((instruction) => instruction.address!)
              .sort((a, b) => a - b),
            `each operand byte read once, straight from its home:\n${shown(sequence)}`,
          )
          .toEqual(operandBytes(artifacts, reads));
        expect
          .soft(sequence.length, `instructions in:\n${shown(sequence)}`)
          .toBeLessThanOrEqual(instructions);
        expect
          .soft(
            sequence.reduce((total, instruction) => total + cost(instruction).bytes, 0),
            `bytes in:\n${shown(sequence)}`,
          )
          .toBeLessThanOrEqual(bytes);
      });
    });
  }
});

describe("volatile operands", () => {
  it.each(MODES)(
    "should read both bytes of the first peekw before either byte of the second in %s",
    (mode) => {
      const sequence = callSequences(build("delivery", mode))[4]!;
      const volatile = sequence.filter(
        (instruction) =>
          readsMemory(instruction) &&
          instruction.address! >= 0xc006 &&
          instruction.address! <= 0xc009,
      );
      expect(
        volatile.map((instruction) => instruction.address!).sort((a, b) => a - b),
        `each volatile byte read exactly once:\n${shown(sequence)}`,
      ).toEqual([0xc006, 0xc007, 0xc008, 0xc009]);
      const lastFirst = Math.max(
        ...[0xc006, 0xc007].map((address) =>
          volatile.findIndex((instruction) => instruction.address === address),
        ),
      );
      const firstSecond = Math.min(
        ...[0xc008, 0xc009].map((address) =>
          volatile.findIndex((instruction) => instruction.address === address),
        ),
      );
      expect(lastFirst, `the first peekw completes first:\n${shown(sequence)}`).toBeLessThan(
        firstSecond,
      );
      expect(sequence.filter(indexedOrIndirect).map((instruction) => instruction.text)).toEqual([]);
    },
  );

  it.each(MODES)("should read a hardware register operand exactly once in %s", (mode) => {
    const artifacts = build("delivery", mode);
    const main = namedRoutine(artifacts, "main");
    expect(
      main.decoded
        .map(({ instruction }) => instruction)
        .filter((instruction) => instruction.address === 0xd012)
        .map((instruction) => instruction.text),
      `one access to $D012 in all of main:\n${main.lines.join("\n")}`,
    ).toHaveLength(1);
    const sequence = callSequences(artifacts)[5]!;
    expect(
      sequence
        .filter((instruction) => readsMemory(instruction) && instruction.address === 0xd012)
        .map((instruction) => instruction.text),
      `the read belongs to its call:\n${shown(sequence)}`,
    ).toHaveLength(1);
    expect(sequence.filter(indexedOrIndirect).map((instruction) => instruction.text)).toEqual([]);
  });
});

describe("volatile shift count", () => {
  /** Volatile accesses in the order the source performs them. */
  const ORDER = [
    "read $c102",
    "write $c100",
    "read $c101",
    "write $c10a",
    "read $c104",
    "write $c103",
  ];

  /** The program's volatile accesses in emitted order, reads and writes alike. */
  function volatileOrder(artifacts: Artifacts): string[] {
    return namedRoutine(artifacts, "main").decoded.flatMap(({ instruction }) => {
      const address = instruction.address;
      if (address === undefined || address < 0xc100 || address > 0xc10a) return [];
      if (indexedOrIndirect(instruction)) return [`indexed ${instruction.text}`];
      if (readsMemory(instruction)) return [`read $${address.toString(16)}`];
      if (writesMemory(instruction)) return [`write $${address.toString(16)}`];
      return [`other ${instruction.text}`];
    });
  }

  it("should keep every volatile access once and in source order in none", () => {
    expect(volatileOrder(build("shift", "none"))).toEqual(ORDER);
  });

  it.each(COSTED)("should load the shift count with one direct LDX in %s", (mode) => {
    const artifacts = build("shift", mode);
    const main = namedRoutine(artifacts, "main");
    expect(volatileOrder(artifacts), main.lines.join("\n")).toEqual(ORDER);
    const countReads = main.decoded
      .map(({ instruction }) => instruction)
      .filter((instruction) => instruction.address === 0xc101);
    expect(
      countReads.map((instruction) => ({
        mnemonic: instruction.mnemonic,
        mode: instruction.mode,
        ...cost(instruction),
      })),
      main.lines.join("\n"),
    ).toEqual([{ mnemonic: "ldx", mode: "absolute", bytes: 3, cycles: 4 }]);
  });
});

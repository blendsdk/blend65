import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { exits, linkedRoutine } from "./call-linkage-support.js";
import { cost, readMnemonics } from "./emitted-routine-support.js";
import type { Artifacts, Instruction } from "./emitted-routine-support.js";

/**
 * Arguments built from a function's own locals and parameters should be
 * formed straight from where those values live and stored straight into the
 * callee's parameter storage, exactly as for module variables. A call to an
 * unrelated function between two arguments does not change that: it cannot
 * reach the caller's locals, so the first argument may go to its parameter
 * before that call or be formed after it.
 *
 * Each case first reads its locals and then calls `touch()`. A callee need
 * not preserve any register, so values that must survive that call really
 * live in the caller's frame, and the call sequence measured is everything
 * after it. `outer` measures its whole body, because its operands are its
 * own parameters.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const COSTED = ["size", "speed"] as const;
type Mode = (typeof COSTED)[number];

const SOURCE = `module Game;
place(at: $C120) let log: word[16];
place(at: $C140) let count: byte = 0;
let counter: word = 0;
function sink(value: word): void { log[count] = value; count += 1; }
function pair(first: word, second: word): void {
  log[count] = first;
  log[count + 1] = second;
  count += 2;
}
function touch(): void { poke($C1F0, peek($C1F0) + 1); }
function bump(): word { counter += 3; return counter; }
function locals(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  touch();
  sink(a + b);
}
function outer(x: word, y: word): void { sink(x + y); }
function constant(): void {
  let a: word = peekw($C000);
  touch();
  sink(a + 1000);
}
function widened(): void {
  let a: word = peekw($C000);
  let s: byte = peek($C004);
  touch();
  sink(a + s);
}
function shared(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  touch();
  pair(a + b, a + 1);
}
function unrelated(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  touch();
  pair(a + b, bump());
}
function main(): void {
  locals();
  outer(peekw($C000), peekw($C002));
  constant();
  widened();
  shared();
  unrelated();
}`;

/** Address `touch()` changes, used to find it even if its body is placed inline. */
const TOUCHED = 0xc1f0;

const builds = new Map<Mode, Artifacts>();

beforeAll(async () => {
  for (const mode of COSTED) {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      builds.set(mode, await readProfileArtifacts(built));
    });
  }
}, 300_000);

/** A finished build in one mode. */
function build(mode: Mode): Artifacts {
  const artifacts = builds.get(mode);
  if (artifacts === undefined) throw new Error(`Missing ${mode} build`);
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

/**
 * The instructions that form a case's arguments and enter its callee.
 *
 * The sequence starts after the last call to `touch()`, or after the last
 * access to the address it changes, and runs through the instruction that
 * enters the callee. When the callee is placed right after the caller and
 * control simply falls into it, the sequence runs to the caller's end.
 */
function callSequence(artifacts: Artifacts, caller: string, callee: string): Instruction[] {
  const routine = linkedRoutine(artifacts, caller);
  const shown = routine.lines.join("\n");
  const target = linkedRoutine(artifacts, callee).entry;
  const touch = linkedRoutine(artifacts, "touch").entry;
  const code = routine.decoded.map(({ instruction }) => instruction);
  const boundary = code.findLastIndex(
    (instruction) =>
      instruction.address === TOUCHED ||
      (["jsr", "jmp"].includes(instruction.mnemonic) && instruction.address === touch),
  );
  const entering = code.findIndex(
    (instruction, position) =>
      position > boundary &&
      ["jsr", "jmp"].includes(instruction.mnemonic) &&
      instruction.address === target,
  );
  if (entering >= 0) return code.slice(boundary + 1, entering + 1);
  const fallsIn = exits(routine).some(
    (exit) => exit.kind === "fallthrough" && exit.address === target,
  );
  expect(fallsIn, `${caller} enters ${callee}:\n${shown}`).toBe(true);
  return code.slice(boundary + 1);
}

/** Show a call sequence in a failure message. */
function shown(sequence: readonly Instruction[]): string {
  return sequence.map((instruction) => instruction.text).join("\n");
}

/** Addresses a call sequence stores and then reads back, which is what a temporary looks like. */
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
 * Expert call sequences with every local, parameter and callee parameter in
 * absolute memory. Zero-page homes, registers or a local that disappears only
 * make them cheaper, and anything cheaper is accepted. MOS sizes:
 * `LDA`/`ADC`/`STA`/`STX` absolute 3 bytes, immediate 2, `CLC` 1, `JSR` and
 * `JMP` 3. The callee may be entered with `JSR`, or with `JMP` in tail
 * position; both are 3 bytes.
 *
 * - `sink(a + b)` and `sink(x + y)`: LDA a; CLC; ADC b; STA p; LDA a+1;
 *   ADC b+1; STA p+1; enter sink. 8 instructions, 3+1+3+3+3+3+3+3 = 22 bytes.
 * - `sink(a + 1000)`: ADC #$E8 and ADC #$03 instead. 8 instructions,
 *   3+1+2+3+3+2+3+3 = 20 bytes.
 * - `sink(a + s)` with a byte local `s`: ADC s and ADC #0. 8 instructions,
 *   3+1+3+3+3+2+3+3 = 21 bytes.
 * - `pair(a + b, a + 1)`: the first argument (7 instructions, 19 bytes),
 *   then LDA a; CLC; ADC #1; STA q; LDA a+1; ADC #0; STA q+1 (7, 17 bytes),
 *   then enter pair. 15 instructions, 39 bytes. The first argument's carry
 *   out cannot be assumed clear, so the second keeps its own `CLC`.
 * - `pair(a + b, bump())`: the first argument (7 instructions, 19 bytes),
 *   JSR bump, STA q; STX q+1 for the word it returns in A and X, then enter
 *   pair. 11 instructions, 19+3+3+3+3 = 31 bytes. Forming `a + b` after the
 *   call instead costs the same.
 */
const CASES = [
  { name: "two locals", caller: "locals", callee: "sink", instructions: 8, bytes: 22 },
  {
    name: "the caller's own parameters",
    caller: "outer",
    callee: "sink",
    instructions: 8,
    bytes: 22,
  },
  {
    name: "a local and a constant",
    caller: "constant",
    callee: "sink",
    instructions: 8,
    bytes: 20,
  },
  { name: "a widened local byte", caller: "widened", callee: "sink", instructions: 8, bytes: 21 },
  {
    name: "two arguments sharing a local",
    caller: "shared",
    callee: "pair",
    instructions: 15,
    bytes: 39,
  },
  {
    name: "an unrelated call as the second argument",
    caller: "unrelated",
    callee: "pair",
    instructions: 11,
    bytes: 31,
  },
] as const;

describe("frame operand delivery", () => {
  for (const { name, caller, callee, instructions, bytes } of CASES) {
    describe(name, () => {
      // Every check reports on its own, so one failure does not hide the rest.
      it.each(COSTED)("should form the arguments straight from the frame in %s", (mode) => {
        const sequence = callSequence(build(mode), caller, callee);
        expect.soft(readBack(sequence), `temporaries in:\n${shown(sequence)}`).toEqual([]);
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

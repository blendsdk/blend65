/**
 * A counted `word` loop that stores into an array parameter, where every
 * caller lends the same fixed, placed object, adds the known base straight onto
 * the index. Copying the index into temporaries or rebuilding the base address
 * on every trip costs more than the hand-counted expert body allows.
 *
 * The expert body forms the element address from a word counter in memory and
 * a zero-page pointer, then stores the requested value:
 *
 *   LDA counter      absolute    3 bytes  4 cycles
 *   CLC                          1        2
 *   ADC #<base                   2        2
 *   STA pointer      zero page   2        3
 *   LDA counter+1    absolute    3        4
 *   ADC #>base                   2        2
 *   STA pointer+1    zero page   2        3
 *   LDY #0                       2        2
 *   LDA value        absolute    3        4
 *   STA (pointer),Y              2        6
 *                                22 bytes 32 cycles
 *
 * Counter and value are charged as absolute operands, the more expensive
 * choice, so the ceiling does not depend on where the compiler keeps them.
 * Faster forms, such as an advancing pointer or a fill a page at a time, pass
 * because the ceiling is charged per stored byte.
 */
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import {
  profileRecord,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { cost, innermostLoop, readMnemonics } from "./emitted-routine-support.js";
import type { Instruction } from "./emitted-routine-support.js";
import { isIndirectYStore, namedRoutine } from "./word-update-support.js";
import type { RoutineView } from "./word-update-support.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "balanced", "speed", "size"] as const;
/** First and last byte of the placed 513-byte board. */
const BOARD_START = 0xc140;
const BOARD_END = 0xc340;
/** Hand-counted expert body above, per stored byte. */
const BODY_BYTES = 22;
const BODY_CYCLES = 32;

type ProgramName = "fixed board" | "fill with a count" | "two boards";
type Mode = (typeof MODES)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/**
 * The three witness programs. Inputs come from memory the program never
 * writes, so neither the requested value nor the caller's held byte folds.
 * `fill with a count` adds a second observable effect to every trip, so a
 * result cannot depend on recognising a plain fill. `two boards` lends two
 * different arrays, so the base is not fixed and only behaviour is checked.
 */
function source(name: ProgramName): string {
  const counted = name === "fill with a count";
  const two = name === "two boards";
  return `module Game;
place(at: $C140) let board: byte[513];
${two ? "place(at: $C500) let other: byte[513];\n" : ""}place(at: $C380) let kept: byte[2];
${counted ? "place(at: $C384) let tally: word;\n" : ""}function fill(target: byte[513], value: byte): void {
  for (let i: word = 0; i < 513; i += 1) {
    target[i] = value;${counted ? "\n    tally += 1;" : ""}
  }
}
function main(): void {
  let held: byte = peek($C100);
  let requested: byte = peek($C101);
${counted ? "  tally = 0;\n" : ""}  fill(board, requested);
${two ? "  fill(other, peek($C102));\n" : ""}  kept[0] = held;
  kept[1] = requested;
}
`;
}

const NAMES: readonly ProgramName[] = ["fixed board", "fill with a count", "two boards"];
const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const name of NAMES)
    for (const optimization of MODES)
      await withProfileProject(source(name), PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${name}:${optimization}`, await readProfileArtifacts(built));
      });
}, 300_000);

/** Refuse to use a missing build. */
function build(name: ProgramName, mode: Mode): Artifacts {
  const artifacts = builds.get(`${name}:${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  return artifacts;
}

/** The emitted routine holding the loop: the helper, or the caller it was folded into. */
function loopRoutine(artifacts: Artifacts): RoutineView {
  const helper = artifacts.assembly.includes('; routine "Game.fill"');
  return namedRoutine(artifacts, helper ? "fill" : "main");
}

/**
 * Whether an instruction can store into the board: through a zero-page
 * pointer, or directly or register-indexed from a base that can reach it.
 */
function storesToBoard(instruction: Instruction): boolean {
  if (!["sta", "stx", "sty"].includes(instruction.mnemonic)) return false;
  if (isIndirectYStore(instruction)) return true;
  const base = instruction.address;
  if (base === undefined) return false;
  if (instruction.mode === "absolute") return base >= BOARD_START && base <= BOARD_END;
  return instruction.mode === "absoluteIndexed" && base > BOARD_START - 0x100 && base <= BOARD_END;
}

/** Instructions after which a straight-line run of the loop body cannot continue. */
function endsRun(instruction: Instruction): boolean {
  return (
    instruction.mode === "relative" || ["jmp", "jsr", "rts", "rti"].includes(instruction.mnemonic)
  );
}

/**
 * Bytes and documented cycles of one instruction, charging the worse case.
 *
 * Zero-page indirect forms, whose operand itself starts with a parenthesis,
 * are two bytes and at most six cycles; a parenthesised label inside an
 * immediate such as `#<(label)` is still a two-byte, two-cycle immediate. An indexed
 * absolute read takes one more cycle whenever it crosses a page, which a
 * 513-byte walk does, so that cycle is always charged.
 */
function charged(instruction: Instruction): { bytes: number; cycles: number } {
  if (instruction.mnemonic !== "jmp" && /^\S+\s+\(/u.test(instruction.text))
    return { bytes: 2, cycles: 6 };
  const own = cost(instruction);
  const crossing =
    instruction.mode === "absoluteIndexed" && readMnemonics.has(instruction.mnemonic) ? 1 : 0;
  return { bytes: own.bytes, cycles: own.cycles + crossing };
}

/**
 * Cost of the address-forming body ending at each board store of the loop.
 *
 * The body is the straight-line run that ends in the store: it starts after
 * the loop's own test or any other transfer, and never before the loop's head,
 * so neither the counter test nor the update after the store is charged.
 */
function bodyWindows(view: RoutineView) {
  const loop = innermostLoop([...view.lines], [...view.decoded]);
  const positions: number[] = [];
  for (let position = loop.start; position <= loop.end; position += 1)
    if (storesToBoard(view.decoded[position]!.instruction)) positions.push(position);
  expect(
    positions.length,
    `a board store inside the loop:\n${view.lines.join("\n")}`,
  ).toBeGreaterThan(0);
  return positions.map((store) => {
    let start = store;
    while (start > loop.start && !endsRun(view.decoded[start - 1]!.instruction)) start -= 1;
    const window = view.decoded.slice(start, store + 1).map(({ instruction }) => instruction);
    const stores = window.filter(storesToBoard).length;
    const total = window.reduce(
      (sum, instruction) => {
        const own = charged(instruction);
        return { bytes: sum.bytes + own.bytes, cycles: sum.cycles + own.cycles };
      },
      { bytes: 0, cycles: 0 },
    );
    return { text: window.map(({ text }) => text).join("; "), stores, ...total };
  });
}

describe.each(NAMES)("%s", (name) => {
  it.each(MODES)("should build with unchecked indexing in %s", (mode) => {
    const artifacts = build(name, mode);
    expect(artifacts.costs.mode).toBe(mode);
    // No runtime check is involved: unchecked indexing is the default.
    expect(profileRecord(profileRecord(artifacts.build.semanticInputs).options).boundsCheck).toBe(
      false,
    );
  });
});

// The fixed board's size case lives in its own file until the size build
// offers the constant-base form.
describe.each([
  ["fixed board", ["speed"]],
  ["fill with a count", ["speed", "size"]],
] as const)("%s", (name, modes) => {
  it.each(modes)("should form each element address within the expert body cost in %s", (mode) => {
    for (const window of bodyWindows(loopRoutine(build(name, mode)))) {
      const shown = `${name}/${mode}: ${window.text}`;
      expect(window.bytes / window.stores, `${shown}: bytes per stored byte`).toBeLessThanOrEqual(
        BODY_BYTES,
      );
      expect(window.cycles / window.stores, `${shown}: cycles per stored byte`).toBeLessThanOrEqual(
        BODY_CYCLES,
      );
    }
  });
});

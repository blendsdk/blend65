/**
 * Serial runtime companion for the fixed-borrow word-index fill: every mode
 * fills exactly the lent board, leaves the bytes either side untouched, keeps
 * the caller's held values, performs every trip's second effect and returns
 * with the stack it was entered with.
 */
import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "balanced", "speed", "size"] as const;
/** Memory the programs read as their inputs but never write. */
const INPUT = 0xc100;
/** Held byte, requested value, and the second board's value. */
const INPUTS = Uint8Array.of(0xa7, 0x3c, 0xc5);
/** Written over every observed byte before the run; differs from every input. */
const SENTINEL = 0x5a;
/** Each board with one guard byte either side. */
const BOARD = { start: 0xc13f, end: 0xc341 };
const OTHER = { start: 0xc4ff, end: 0xc701 };
/** The caller's two kept bytes and the counted program's word tally. */
const KEPT = 0xc380;
const TALLY = 0xc384;

type ProgramName = "fixed board" | "fill with a count" | "two boards";
type Mode = (typeof MODES)[number];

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

/** Everything read back after one run. */
interface Observation {
  readonly entryStack: number;
  readonly returnedStack: number;
  readonly board: Uint8Array;
  readonly other: Uint8Array;
  readonly kept: Uint8Array;
  readonly tally: Uint8Array;
}
const observations = new Map<string, Observation>();

/** A guarded board as the source leaves it: guards untouched, every element the value. */
function filled(value: number): Uint8Array {
  const bytes = new Uint8Array(BOARD.end - BOARD.start + 1).fill(value);
  bytes[0] = SENTINEL;
  bytes[bytes.length - 1] = SENTINEL;
  return bytes;
}

// All emulator launches are serial; each assertion reuses a complete observation.
beforeAll(async () => {
  for (const name of NAMES)
    for (const mode of MODES)
      await withProfileProject(source(name), PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          const entry = await monitor.readCpuRegisters();
          const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
          const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
          const low = await monitor.readMemory(lowAddress, lowAddress);
          const high = await monitor.readMemory(highAddress, highAddress);
          const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
          for (const region of [BOARD, OTHER])
            await monitor.writeMemory(
              region.start,
              new Uint8Array(region.end - region.start + 1).fill(SENTINEL),
            );
          await monitor.writeMemory(KEPT, Uint8Array.of(SENTINEL, SENTINEL));
          await monitor.writeMemory(TALLY, Uint8Array.of(SENTINEL, SENTINEL));
          await monitor.writeMemory(INPUT, INPUTS);
          await stopAt(returnedTo);
          observations.set(`${name}:${mode}`, {
            entryStack: entry.sp,
            returnedStack: (await monitor.readCpuRegisters()).sp,
            board: await monitor.readMemory(BOARD.start, BOARD.end),
            other: await monitor.readMemory(OTHER.start, OTHER.end),
            kept: await monitor.readMemory(KEPT, KEPT + 1),
            tally: await monitor.readMemory(TALLY, TALLY + 1),
          });
        });
      });
}, 600_000);

/** Refuse to use a missing observation. */
function observation(name: ProgramName, mode: Mode): Observation {
  const result = observations.get(`${name}:${mode}`);
  if (result === undefined) throw new Error(`Missing ${name}/${mode} observation`);
  return result;
}

const CASES = NAMES.flatMap((name) => MODES.map((mode) => [name, mode] as const));

it.each(CASES)("should fill exactly the lent board and keep its guards in %s/%s", (name, mode) => {
  const result = observation(name, mode);
  expect(result.board, `${name}/${mode}: $C13F..$C341`).toEqual(filled(INPUTS[1]!));
  const other =
    name === "two boards"
      ? filled(INPUTS[2]!)
      : new Uint8Array(OTHER.end - OTHER.start + 1).fill(SENTINEL);
  expect(result.other, `${name}/${mode}: $C4FF..$C701`).toEqual(other);
});

it.each(CASES)("should keep the caller's held values in %s/%s", (name, mode) => {
  const result = observation(name, mode);
  expect(result.kept, `${name}/${mode}: held byte, then the requested value`).toEqual(
    Uint8Array.of(INPUTS[0]!, INPUTS[1]!),
  );
  // One tally step per trip: 513 trips leave $0201, stored low byte first.
  const tally = name === "fill with a count" ? [0x01, 0x02] : [SENTINEL, SENTINEL];
  expect(result.tally, `${name}/${mode}: tally`).toEqual(Uint8Array.from(tally));
});

it.each(CASES)("should return with the entry stack in %s/%s", (name, mode) => {
  const result = observation(name, mode);
  expect(result.returnedStack).toBe((result.entryStack + 2) & 0xff);
});

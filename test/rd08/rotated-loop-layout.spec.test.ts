import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";
import type { Artifacts, Instruction } from "./emitted-routine-support.js";
import { evaluate, namedRoutine } from "./word-update-support.js";
import type { RoutineView } from "./word-update-support.js";

/**
 * Loops laid out the way an expert writes them: the body runs on the
 * fall-through path and the loop's test sits at the bottom, so a trip costs
 * one closing branch rather than a test at the top plus a jump back. A loop
 * whose condition is false at the start never runs its body, and no
 * conditional branch hops over a `JMP` whose target an inverted branch could
 * reach directly.
 *
 * Every bound is read at run time, so no loop can be folded or unrolled
 * away, and every program is checked for the values it stores by stepping
 * its emitted instructions.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];
const COSTED = ["size", "speed"] as const;

/** One loop program, how its emitted loops may spend control per trip, and its runs. */
interface LoopCase {
  readonly name: string;
  readonly source: string;
  /** Elements in the program's `out` array. */
  readonly outLength: number;
  /** Loops the source writes, outermost first. */
  readonly loops: number;
  /**
   * Control instructions, conditional branches and jumps alike, each loop may
   * execute per trip, outermost first, counting only those outside any inner
   * loop; undefined leaves the count open.
   */
  readonly controlPerTrip: readonly (number | undefined)[];
  /** Inputs written before `main` runs and the `out` bytes the source stores. */
  readonly runs: readonly {
    readonly label: string;
    readonly inputs: readonly (readonly [number, readonly number[]])[];
    readonly out: ReadonlyMap<number, number>;
  }[];
}

/** Expected `out` contents from a list of index/value pairs. */
function stored(pairs: readonly (readonly [number, number])[]): Map<number, number> {
  return new Map(pairs);
}

/** `out[i] = i + 3` for every index below `trips`. */
function plusThree(trips: number): Map<number, number> {
  return stored(Array.from({ length: trips }, (_, i) => [i, (i + 3) & 0xff] as const));
}

/** `out[k] = r + c` across `rows` by `cols`, with `k` counting every inner trip. */
function grid(rows: number, cols: number): Map<number, number> {
  const pairs: [number, number][] = [];
  for (let r = 0; r < rows; r += 1)
    for (let c = 0; c < cols; c += 1) pairs.push([pairs.length, r + c]);
  return stored(pairs);
}

const CASES: readonly LoopCase[] = [
  {
    name: "counted byte loop",
    outLength: 256,
    source: `module Game;
let out: byte[256];
function main(): void {
  let n: byte = peek($C000);
  for (let i: byte = 0; i < n; i += 1) { out[i] = i + 3; }
}`,
    loops: 1,
    controlPerTrip: [1],
    runs: [
      { label: "five trips", inputs: [[0xc000, [5]]], out: plusThree(5) },
      { label: "zero trips", inputs: [[0xc000, [0]]], out: plusThree(0) },
    ],
  },
  {
    name: "counted word loop",
    outLength: 300,
    source: `module Game;
let out: byte[300];
function main(): void {
  let n: word = peekw($C000);
  for (let i: word = 0; i < n; i += 1) { out[i] = byte(i) + 3; }
}`,
    loops: 1,
    // A word bound needs more than one compare per trip in general; the
    // expert count depends on the counter form chosen, so it is left open.
    // The loop must still close with a bottom branch and never jump back.
    controlPerTrip: [undefined],
    runs: [
      { label: "260 trips", inputs: [[0xc000, [4, 1]]], out: plusThree(260) },
      { label: "zero trips", inputs: [[0xc000, [0, 0]]], out: plusThree(0) },
    ],
  },
  {
    name: "while loop with a run-time condition",
    outLength: 64,
    source: `module Game;
let out: byte[64];
function main(): void {
  let p: byte = 0;
  while (peek($C010 + p) != 0) { out[p] = p + 1; p += 1; }
}`,
    loops: 1,
    controlPerTrip: [1],
    runs: [
      {
        label: "four trips",
        inputs: [[0xc010, [5, 9, 2, 7, 0]]],
        out: stored([
          [0, 1],
          [1, 2],
          [2, 3],
          [3, 4],
        ]),
      },
      { label: "zero trips", inputs: [[0xc010, [0]]], out: stored([]) },
    ],
  },
  {
    name: "nested pair",
    outLength: 64,
    source: `module Game;
let out: byte[64];
function main(): void {
  let rows: byte = peek($C000);
  let cols: byte = peek($C001);
  let k: byte = 0;
  for (let r: byte = 0; r < rows; r += 1) {
    for (let c: byte = 0; c < cols; c += 1) { out[k] = r + c; k += 1; }
  }
}`,
    loops: 2,
    // The outer trip closes with one branch and may spend one more control
    // instruction entering the inner loop: a test of whether it runs at all,
    // or a jump to its bottom test. Hoisting that invariant test out of the
    // outer loop is better still, so two is the generous figure.
    controlPerTrip: [2, 1],
    runs: [
      { label: "three by four", inputs: [[0xc000, [3, 4]]], out: grid(3, 4) },
      { label: "zero rows", inputs: [[0xc000, [0, 4]]], out: grid(0, 4) },
      { label: "zero columns", inputs: [[0xc000, [3, 0]]], out: grid(3, 0) },
    ],
  },
  {
    name: "break and continue",
    outLength: 64,
    source: `module Game;
let out: byte[64];
function main(): void {
  let n: byte = peek($C000);
  for (let i: byte = 0; i < n; i += 1) {
    let v: byte = peek($C010 + i);
    if (v == 0) { break; }
    if (v == 1) { continue; }
    out[i] = v;
  }
}`,
    loops: 1,
    // One branch for each condition the source evaluates per trip: the loop
    // test, the break test and the continue test. None needs a jump.
    controlPerTrip: [3],
    runs: [
      {
        label: "break after a continue",
        inputs: [
          [0xc000, [6]],
          [0xc010, [4, 1, 7, 1, 0, 9]],
        ],
        out: stored([
          [0, 4],
          [2, 7],
        ]),
      },
      { label: "zero trips", inputs: [[0xc000, [0]]], out: stored([]) },
    ],
  },
];

const builds = new Map<string, Artifacts>();

beforeAll(async () => {
  for (const loopCase of CASES) {
    for (const mode of MODES) {
      await withProfileProject(loopCase.source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        builds.set(`${loopCase.name}/${mode}`, await readProfileArtifacts(built));
      });
    }
  }
}, 600_000);

/** A finished build of one program in one mode. */
function build(name: string, mode: Mode): Artifacts {
  const artifacts = builds.get(`${name}/${mode}`);
  if (artifacts === undefined) throw new Error(`Missing ${name}/${mode} build`);
  return artifacts;
}

/** Whether an instruction transfers control. */
function isControl(instruction: Instruction): boolean {
  return instruction.mode === "relative" || instruction.mnemonic === "jmp";
}

/** Emitted line that defines a branch target, or -1 when the routine does not define it. */
function definition(view: RoutineView, target: string, fromLine: number): number {
  if (/^-+$/u.test(target)) {
    let remaining = target.length;
    for (let line = fromLine - 1; line >= 0; line -= 1) {
      if (view.lines[line]!.replace(/;.*$/u, "").trim() === "-" && --remaining === 0) return line;
    }
    return -1;
  }
  if (/^\++$/u.test(target)) {
    let remaining = target.length;
    for (let line = fromLine + 1; line < view.lines.length; line += 1) {
      if (view.lines[line]!.replace(/;.*$/u, "").trim() === "+" && --remaining === 0) return line;
    }
    return -1;
  }
  return view.lines.findIndex((line) => {
    const text = line.replace(/;.*$/u, "").trim();
    return text === target || text.startsWith(`${target}:`);
  });
}

/** One emitted loop: the instructions from its backward target through its closing transfer. */
interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * Every emitted loop in the routine. Backward transfers to the same place
 * belong to one loop, which repeats everything from that place through its
 * last backward transfer.
 */
function loopSpans(view: RoutineView): Span[] {
  const ends = new Map<number, number>();
  view.decoded.forEach(({ instruction, lineIndex }, position) => {
    if (!isControl(instruction) || instruction.target === undefined) return;
    const line = definition(view, instruction.target, lineIndex);
    if (line < 0 || line > lineIndex) return;
    const start = view.decoded.findIndex((entry) => entry.lineIndex >= line);
    ends.set(start, Math.max(ends.get(start) ?? position, position));
  });
  return [...ends]
    .map(([start, end]) => ({ start, end }))
    .sort((left, right) => left.start - right.start || right.end - left.end);
}

/** Whether the instruction at `position` is a `JMP` back to an earlier place. */
function backwardJump(view: RoutineView, position: number): boolean {
  const { instruction, lineIndex } = view.decoded[position]!;
  if (instruction.mnemonic !== "jmp" || instruction.target === undefined) return false;
  const line = definition(view, instruction.target, lineIndex);
  return line >= 0 && line <= lineIndex;
}

/** Positions inside `span` that are not inside any loop nested in it. */
function ownPositions(span: Span, spans: readonly Span[]): number[] {
  const inner = spans.filter(
    (other) => other !== span && other.start >= span.start && other.end <= span.end,
  );
  const positions: number[] = [];
  for (let position = span.start; position <= span.end; position += 1)
    if (!inner.some((other) => position >= other.start && position <= other.end))
      positions.push(position);
  return positions;
}

/**
 * Conditional branches that hop over a `JMP` whose destination an inverted
 * branch at the same place could reach: a branch reaches -128 to +127 bytes
 * from the instruction after it.
 */
function branchesOverReachableJumps(view: RoutineView): string[] {
  const found: string[] = [];
  view.decoded.forEach(({ instruction, lineIndex }, position) => {
    const next = view.decoded[position + 1];
    if (instruction.mode !== "relative" || next?.instruction.mnemonic !== "jmp") return;
    if (instruction.target === undefined) return;
    const line = definition(view, instruction.target, lineIndex);
    const after = view.decoded[position + 2]?.lineIndex ?? view.lines.length;
    if (line <= next.lineIndex || line > after) return;
    const landing = view.labels.get(instruction.target);
    const destination = next.instruction.address;
    if (landing === undefined || destination === undefined) {
      found.push(`unresolved ${instruction.text} over ${next.instruction.text}`);
      return;
    }
    const offset = destination - (landing - 3);
    if (offset >= -128 && offset <= 127)
      found.push(`${instruction.text} over ${next.instruction.text} (${offset} bytes)`);
  });
  return found;
}

/** Memory the evaluator starts from: the loaded program image plus the run's inputs. */
function initialMemory(
  artifacts: Artifacts,
  inputs: readonly (readonly [number, readonly number[]])[],
): Map<number, number> {
  const memory = new Map<number, number>();
  const load = artifacts.prg.readUInt16LE(0);
  for (let offset = 2; offset < artifacts.prg.length; offset += 1)
    memory.set(load + offset - 2, artifacts.prg[offset]!);
  for (const [address, bytes] of inputs)
    bytes.forEach((value, index) => memory.set(address + index, value));
  return memory;
}

for (const loopCase of CASES) {
  describe(loopCase.name, () => {
    // Control is counted from the instructions inside each loop, outside any
    // loop nested in it. With straight-line bodies every one of them runs on
    // every trip, so the count is the most a trip can execute.
    it.each(COSTED)("should close each loop with one bottom branch in %s", (mode) => {
      const main = namedRoutine(build(loopCase.name, mode), "main");
      const shown = main.lines.join("\n");
      const spans = loopSpans(main);
      expect(spans, `one emitted loop per source loop:\n${shown}`).toHaveLength(loopCase.loops);
      spans.forEach((span, index) => {
        const own = ownPositions(span, spans);
        const closing = main.decoded[span.end]!.instruction;
        expect
          .soft(closing.mode, `loop ${index} closes with a conditional branch:\n${shown}`)
          .toBe("relative");
        expect
          .soft(
            own
              .filter((position) => backwardJump(main, position))
              .map((position) => main.decoded[position]!.instruction.text),
            `no jump back on any trip of loop ${index}:\n${shown}`,
          )
          .toEqual([]);
        const limit = loopCase.controlPerTrip[index];
        if (limit !== undefined)
          expect
            .soft(
              own.filter((position) => isControl(main.decoded[position]!.instruction)).length,
              `control instructions per trip of loop ${index}:\n${shown}`,
            )
            .toBeLessThanOrEqual(limit);
      });
    });

    it.each(COSTED)(
      "should not branch over a jump an inverted branch could replace in %s",
      (mode) => {
        const main = namedRoutine(build(loopCase.name, mode), "main");
        expect(branchesOverReachableJumps(main), main.lines.join("\n")).toEqual([]);
      },
    );

    for (const { label, inputs, out } of loopCase.runs) {
      describe(label, () => {
        it.each(MODES)("should store exactly the source's values in %s", (mode) => {
          const artifacts = build(loopCase.name, mode);
          const main = namedRoutine(artifacts, "main");
          const home = libraryGlobalAddress(
            artifacts,
            loopCase.source,
            `let out: byte[${loopCase.outLength}];`,
            loopCase.outLength,
            "src/game.blend",
          );
          const { memory } = evaluate(main, initialMemory(artifacts, inputs));
          const actual = new Map<number, number>();
          for (let index = 0; index < loopCase.outLength; index += 1) {
            const value = memory.get(home + index);
            if (value !== undefined) actual.set(index, value);
          }
          expect(actual).toEqual(out);
        });
      });
    }
  });
}

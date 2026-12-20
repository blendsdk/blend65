import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "balanced", "speed", "size"] as const;
/** The two input bytes every witness reads but never writes. */
const INPUT = 0xc100;
/** The placed outcome byte and one unused byte either side as guards. */
const OUTCOME = 0x4300;
/** Pre-run filler; it differs from both markers. */
const SENTINEL = 0x77;
const ZERO_ARM = 0x11;
const NONZERO_ARM = 0x22;

/**
 * The caller branches on a returned byte and records which arm ran. The
 * branch must follow the returned value in every mode, whatever computation
 * produced it last: a variable shift, a runtime multiply, divide or
 * remainder, or another call whose result is returned unchanged.
 */
const CALLER = (call: string) => `function main(): void {
  asm_sei();
  if (${call} == 0) {
    outcome = $11;
  } else {
    outcome = $22;
  }
}
`;
const HEAD = "module Game;\nplace(at: $4300) let outcome: byte;\n";
/** A helper `f` of two input bytes, called directly by the branching caller. */
const direct = (body: string) =>
  `${HEAD}function f(a: byte, b: byte): byte {\n  return ${body};\n}\n${CALLER("f(peek($C100), peek($C101))")}`;
/** `h` returns early for large inputs, otherwise returns the result of `g` unchanged. */
const tail = (body: string) =>
  `${HEAD}function g(x: byte): byte {\n  return ${body};\n}\nfunction h(x: byte): byte {\n  if (x > 9) {\n    return 1;\n  }\n  return g(x);\n}\n${CALLER("h(peek($C100))")}`;

/**
 * Witness programs. Every operand comes from a volatile read, so nothing can
 * be folded at compile time.
 * Keep these sources identical to the host witness.
 */
const SOURCES = {
  shift: direct("a << b"),
  multiply: direct("a * b"),
  divide: direct("a / b"),
  remainder: direct("a % b"),
  "tail multiply": tail("x * peek($C101)"),
  "tail shift": tail("x << peek($C101)"),
  "forwarded shift": `${HEAD}function f(a: byte, b: byte): byte {\n  return a << b;\n}\nfunction k(a: byte, b: byte): byte {\n  return f(a, b);\n}\n${CALLER("k(peek($C100), peek($C101))")}`,
} as const;
type ProgramName = keyof typeof SOURCES;

/** Byte left shift: a count of eight or more yields zero; otherwise the low byte. */
const shiftLeft = (value: number, count: number) => (count >= 8 ? 0 : (value << count) & 0xff);
/** `h`'s semantics: large inputs return one, otherwise the helper's result. */
const viaTail = (helper: (x: number, y: number) => number) => (x: number, y: number) =>
  x > 9 ? 1 : helper(x, y);

/**
 * The returned value each witness computes from its two input bytes, and the
 * input pairs that discriminate. Each list mixes zero and nonzero results and
 * includes inputs where an intermediate differs from the result:
 * - shift (1, 3) gives 8 although a three-step countdown ends at zero, and
 *   (3, 0) gives 3 with a zero count; (128, 1) and (2, 7) give 0 from a
 *   nonzero operand; (1, 8) and (255, 200) saturate to 0.
 * - multiply (16, 16) and (2, 128) wrap to 0 from nonzero operands; (255, 255)
 *   wraps to 1.
 * - divide (7, 8) and (200, 201) give 0 from a nonzero dividend; divisors are
 *   never zero, whose result is unspecified.
 * - remainder (16, 4) gives 0 and (254, 255) gives 254.
 * - the tail and forwarded shapes repeat the shift cases through another call,
 *   and an input above nine takes the early return of one.
 */
const PROGRAMS: Record<
  ProgramName,
  {
    readonly value: (x: number, y: number) => number;
    readonly inputs: readonly (readonly [number, number])[];
  }
> = {
  shift: {
    value: shiftLeft,
    inputs: [
      [1, 3],
      [3, 0],
      [0x80, 1],
      [2, 7],
      [0, 0],
      [3, 7],
      [1, 8],
      [0xff, 200],
    ],
  },
  multiply: {
    value: (a, b) => (a * b) & 0xff,
    inputs: [
      [16, 16],
      [3, 5],
      [0, 7],
      [255, 255],
      [2, 128],
      [1, 1],
    ],
  },
  divide: {
    value: (a, b) => Math.trunc(a / b),
    inputs: [
      [7, 8],
      [8, 8],
      [255, 1],
      [0, 5],
      [200, 201],
      [200, 100],
    ],
  },
  remainder: {
    value: (a, b) => a % b,
    inputs: [
      [16, 4],
      [17, 4],
      [0, 3],
      [255, 255],
      [254, 255],
    ],
  },
  "tail multiply": {
    value: viaTail((x, y) => (x * y) & 0xff),
    inputs: [
      [10, 0],
      [3, 0],
      [4, 64],
      [3, 5],
      [9, 1],
      [0, 7],
    ],
  },
  "tail shift": {
    value: viaTail(shiftLeft),
    inputs: [
      [1, 3],
      [3, 0],
      [8, 5],
      [0, 2],
      [2, 7],
      [1, 8],
      [10, 3],
    ],
  },
  "forwarded shift": {
    value: shiftLeft,
    inputs: [
      [1, 3],
      [1, 0],
      [0x80, 1],
      [0, 0],
      [2, 7],
    ],
  },
};
type Mode = (typeof MODES)[number];
const NAMES = Object.keys(SOURCES) as ProgramName[];

/** One serial run of one built witness on one input pair. */
interface Observation {
  /** The outcome byte with its two guards. */
  readonly outcome: Uint8Array;
  readonly entryStack: number;
  readonly returnedStack: number;
}
const observations = new Map<string, Observation>();

/** Stable key of one witness, mode and input pair. */
function key(name: ProgramName, mode: Mode, inputs: readonly number[]): string {
  return `${name}:${mode}:${inputs.join(",")}`;
}

// Each witness is built once per mode and that one PRG is launched once per
// input pair. All launches are serial and later assertions reuse their results.
beforeAll(async () => {
  for (const name of NAMES) {
    for (const mode of MODES) {
      await withProfileProject(SOURCES[name], PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: mode });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        for (const inputs of PROGRAMS[name].inputs) {
          // The journey stops at the startup entry before this callback runs.
          await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
            const entry = await monitor.readCpuRegisters();
            const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
            const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
            const low = await monitor.readMemory(lowAddress, lowAddress);
            const high = await monitor.readMemory(highAddress, highAddress);
            const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
            await monitor.writeMemory(OUTCOME - 1, Uint8Array.of(SENTINEL, SENTINEL, SENTINEL));
            await monitor.writeMemory(INPUT, Uint8Array.from(inputs));
            await stopAt(returnedTo);
            observations.set(key(name, mode, inputs), {
              outcome: await monitor.readMemory(OUTCOME - 1, OUTCOME + 1),
              entryStack: entry.sp,
              returnedStack: (await monitor.readCpuRegisters()).sp,
            });
          });
        }
      });
    }
  }
}, 1_800_000);

const RUN_CASES = NAMES.flatMap((name) =>
  MODES.flatMap((mode) => PROGRAMS[name].inputs.map((inputs) => [name, mode, inputs] as const)),
);

it.each(RUN_CASES)("should branch on the %s result in %s for inputs %j", (name, mode, inputs) => {
  const result = observations.get(key(name, mode, inputs));
  if (result === undefined) throw new Error(`Missing ${key(name, mode, inputs)} observation`);
  const value = PROGRAMS[name].value(inputs[0], inputs[1]);
  const marker = value === 0 ? ZERO_ARM : NONZERO_ARM;
  expect(result.outcome, `${name}/${mode} returned ${value}`).toEqual(
    Uint8Array.of(SENTINEL, marker, SENTINEL),
  );
  expect(result.returnedStack, "return stack").toBe((result.entryStack + 2) & 0xff);
});

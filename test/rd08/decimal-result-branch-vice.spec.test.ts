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
 * The caller branches on a packed-decimal result and records which arm ran.
 * The branch must follow the returned value in every mode. On this processor
 * decimal-mode addition sets the zero flag from the binary sum, not the
 * decimal one, so the processor flags after the arithmetic are not the result.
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
/** `f` returns one packed-decimal operation of its two arguments. */
const helper = (operation: string) =>
  `function f(a: byte, b: byte): byte {\n  return ${operation}(a, b);\n}\n`;
/** `h` returns `f`'s result unchanged. */
const FORWARD = "function h(a: byte, b: byte): byte {\n  return f(a, b);\n}\n";
/** `h` returns early for one input, otherwise returns `f`'s result unchanged. */
const TAIL =
  "function h(x: byte): byte {\n  if (x == $42) {\n    return 1;\n  }\n  return f(x, peek($C101));\n}\n";

/**
 * Witness programs. Every operand comes from a volatile read, so nothing can
 * be folded at compile time.
 * Keep these sources identical to the host witness.
 */
const SOURCES = {
  sum: `${HEAD}${helper("bcd_add")}${CALLER("f(peek($C100), peek($C101))")}`,
  difference: `${HEAD}${helper("bcd_sub")}${CALLER("f(peek($C100), peek($C101))")}`,
  "forwarded sum": `${HEAD}${helper("bcd_add")}${FORWARD}${CALLER("h(peek($C100), peek($C101))")}`,
  "tail sum": `${HEAD}${helper("bcd_add")}${TAIL}${CALLER("h(peek($C100))")}`,
  "forwarded difference": `${HEAD}${helper("bcd_sub")}${FORWARD}${CALLER("h(peek($C100), peek($C101))")}`,
  "inline sum": `${HEAD}${CALLER("bcd_add(peek($C100), peek($C101))")}`,
} as const;
type ProgramName = keyof typeof SOURCES;

/** Value of a valid packed-decimal byte. */
const decimal = (packed: number) => (packed >> 4) * 10 + (packed & 15);
/** Packed-decimal byte of a value from 0 to 99. */
const packed = (value: number) => (Math.floor(value / 10) << 4) | (value % 10);
/** Addition starts with no carry and wraps modulo 100; the final carry is discarded. */
const bcdAdd = (a: number, b: number) => packed((decimal(a) + decimal(b)) % 100);
/** Subtraction starts with no borrow and wraps modulo 100; the final borrow is discarded. */
const bcdSub = (a: number, b: number) => packed((((decimal(a) - decimal(b)) % 100) + 100) % 100);

/**
 * Sums that discriminate: $99 + $01, $01 + $99, $50 + $50 and $45 + $55 are
 * decimal $00 while their binary sums are not zero; $80 + $80 and $99 + $67
 * are decimal $60 and $66 while their binary sums are zero. $00 + $00 and
 * $12 + $34 are plain controls. A valid-digit difference is zero exactly when
 * its operands are equal, so its binary and decimal results are zero together;
 * the differences check borrow wrap ($00 - $01 = $99, $12 - $45 = $67) and
 * plain cases.
 */
const SUMS = [
  [0x99, 0x01],
  [0x01, 0x99],
  [0x50, 0x50],
  [0x45, 0x55],
  [0x80, 0x80],
  [0x99, 0x67],
  [0x00, 0x00],
  [0x12, 0x34],
] as const;
const DIFFERENCES = [
  [0x00, 0x01],
  [0x10, 0x10],
  [0x45, 0x12],
  [0x12, 0x45],
  [0x00, 0x00],
  [0x99, 0x99],
  [0x50, 0x49],
] as const;

/** The returned value each witness computes from its two input bytes, and its input pairs. */
const PROGRAMS: Record<
  ProgramName,
  {
    readonly value: (x: number, y: number) => number;
    readonly inputs: readonly (readonly [number, number])[];
  }
> = {
  sum: { value: bcdAdd, inputs: SUMS },
  difference: { value: bcdSub, inputs: DIFFERENCES },
  "forwarded sum": { value: bcdAdd, inputs: SUMS },
  // Input $42 takes the early return of one.
  "tail sum": { value: (x, y) => (x === 0x42 ? 1 : bcdAdd(x, y)), inputs: [...SUMS, [0x42, 0x58]] },
  "forwarded difference": { value: bcdSub, inputs: DIFFERENCES },
  "inline sum": { value: bcdAdd, inputs: SUMS },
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
  expect(result.outcome, `${name}/${mode} returned $${value.toString(16)}`).toEqual(
    Uint8Array.of(SENTINEL, marker, SENTINEL),
  );
  expect(result.returnedStack, "return stack").toBe((result.entryStack + 2) & 0xff);
});

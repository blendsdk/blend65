import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import { buildProject } from "../services/services.js";

/**
 * A comparison takes its signedness from the operands' common source type.
 * `sword(b)` of a byte is zero-extended, so its bytes look unsigned, yet it
 * compares as a signed word: 0 is not below -128. Each program here runs in a
 * 6502 model, and every result is checked against the language rule alone.
 *
 * Building is the slow part, so the large programs build only in `none` and
 * `size`, the two modes whose code differs most, and in `speed` where its loops
 * differ from `size`. One small program builds in all four modes. The emulator
 * specification test still runs every mode.
 */
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];
const LARGE_MODES: readonly Mode[] = ["none", "size"];
const OPERATORS = ["<", "<=", ">", ">=", "==", "!="] as const;
type Operator = (typeof OPERATORS)[number];

/** The start-up code follows the BASIC `SYS 2061` line of every C64 program. */
const ENTRY = 0x080d;
const BYTES = [0, 1, 127, 128, 200, 255] as const;
const WORDS = [-32768, -129, -128, -1, 0, 127, 128, 255, 256, 32767] as const;

/** One run's inputs: a byte `b`, a second byte `c`, and a signed word `s`. */
interface Input {
  readonly b: number;
  readonly c: number;
  readonly s: number;
}
const INPUTS: readonly Input[] = BYTES.flatMap((b) =>
  WORDS.map((s) => ({ b, c: (b * 7 + 3) & 0xff, s })),
);

/** The language result of one comparison. */
function compare(operator: Operator, left: number, right: number): boolean {
  switch (operator) {
    case "<":
      return left < right;
    case "<=":
      return left <= right;
    case ">":
      return left > right;
    case ">=":
      return left >= right;
    case "==":
      return left === right;
    case "!=":
      return left !== right;
  }
}

/** `word(sbyte(x))`: the byte sign-extends to 16 bits, then reads as unsigned. */
const wordOfSignedByte = (byte: number) => (byte >= 0x80 ? byte | 0xff00 : byte);

/** One program: its body, its modes and the expected byte at each output address $C000 + index. */
interface Program {
  readonly name: string;
  readonly modes: readonly Mode[];
  readonly source: string;
  readonly expected: readonly ((input: Input) => number)[];
  readonly labels: readonly string[];
}

/** Collect `if (condition) poke 1 else poke 0` statements with their expectations. */
class Checks {
  readonly lines: string[] = [];
  readonly expected: ((input: Input) => number)[] = [];
  readonly labels: string[] = [];

  /** Add one branch on `condition`, expected true when `want` holds. */
  branch(condition: string, want: (input: Input) => boolean): void {
    this.custom(
      `if (${condition}) { poke($${(0xc000 + this.lines.length).toString(16).toUpperCase()}, 1); } else { poke($${(0xc000 + this.lines.length).toString(16).toUpperCase()}, 0); }`,
      condition,
      (input) => (want(input) ? 1 : 0),
    );
  }

  /** Add one statement that stores its own result at the next output address. */
  custom(line: string, label: string, expected: (input: Input) => number): void {
    this.lines.push(line);
    this.labels.push(label);
    this.expected.push(expected);
  }

  /** The next output address as a Blend65 literal. */
  get address(): string {
    return `$${(0xc000 + this.lines.length).toString(16).toUpperCase()}`;
  }
}

/** Shared inputs: `b`, `c`, the signed word `s`, and the same bits as a word. */
const INPUT_NAMES = `b: byte, c: byte, raw: word, s: sword, sb: sbyte`;
/** Reads every input into a variable declared before. */
const READS = `  b = peek($C100);
  c = peek($C103);
  raw = word(peek($C101)) | (word(peek($C102)) << 8);
  s = sword(raw);
  sb = sbyte(peek($C101));`;

/** The reported shape: local variables in `main`, compared directly. */
function inASmallProgram(): Program {
  const checks = new Checks();
  for (const operator of OPERATORS) {
    checks.branch(`sword(b) ${operator} s`, ({ b, s }) => compare(operator, b, s));
    checks.branch(`s ${operator} sword(b)`, ({ b, s }) => compare(operator, s, b));
  }
  const locals = INPUT_NAMES.split(", ")
    .map((declaration) => `  let ${declaration};`)
    .join("\n");
  return {
    name: "a variable in a small program",
    modes: MODES,
    source: `module Game;\nfunction main(): void {\n${locals}\n${READS}\n  ${checks.lines.join("\n  ")}\n}\n`,
    expected: checks.expected,
    labels: checks.labels,
  };
}

function againstVariables(): Program {
  const checks = new Checks();
  for (const operator of OPERATORS) {
    checks.branch(`sword(b) ${operator} s`, ({ b, s }) => compare(operator, b, s));
    checks.branch(`s ${operator} sword(b)`, ({ b, s }) => compare(operator, s, b));
    checks.branch(`sword(b) ${operator} sword(c)`, ({ b, c }) => compare(operator, b, c));
    checks.branch(`word(sb) ${operator} raw`, ({ s }) =>
      compare(operator, wordOfSignedByte(s & 0xff), s & 0xffff),
    );
    checks.branch(`raw ${operator} word(sb)`, ({ s }) =>
      compare(operator, s & 0xffff, wordOfSignedByte(s & 0xff)),
    );
  }
  return program("a variable", LARGE_MODES, checks, "");
}

function againstConstants(): Program {
  const checks = new Checks();
  for (const constant of WORDS)
    for (const operator of OPERATORS) {
      checks.branch(`sword(b) ${operator} ${constant}`, ({ b }) => compare(operator, b, constant));
      checks.branch(`${constant} ${operator} sword(b)`, ({ b }) => compare(operator, constant, b));
    }
  return program("a constant", LARGE_MODES, checks, "");
}

function againstCallsAndElements(): Program {
  const checks = new Checks();
  for (const operator of OPERATORS) {
    checks.branch(`sword(b) ${operator} other()`, ({ b, s }) => compare(operator, b, s));
    checks.branch(`other() ${operator} sword(b)`, ({ b, s }) => compare(operator, s, b));
    checks.branch(`sword(b) ${operator} words[i]`, ({ b, s }) => compare(operator, b, s));
    checks.branch(`words[i] ${operator} sword(b)`, ({ b, s }) => compare(operator, s, b));
    checks.branch(`sword(b) ${operator} words[1]`, ({ b, s }) => compare(operator, b, s));
    checks.branch(`sword(values[p]) ${operator} s`, ({ b, s }) => compare(operator, b, s));
    checks.branch(`s ${operator} sword(values[p])`, ({ b, s }) => compare(operator, s, b));
  }
  return program(
    "a call result or an array element",
    LARGE_MODES,
    checks,
    `let words: sword[3];
let i: byte;
let values: byte[3];
let p: byte;
function other(): sword { return sword(word(peek($C101)) | (word(peek($C102)) << 8)); }\n`,
    `  words[1] = s;
  i = peek($C105);
  values[2] = b;
  p = peek($C106);`,
  );
}

/** The value `k` must take so `left OP right` stops holding after one loop pass. */
const STOP: Readonly<Record<Operator, readonly [kLeft: string, kRight: string]>> = {
  "<": ["sword(b)", "sword(b)"],
  "<=": ["sword(b) - 1", "sword(b) + 1"],
  ">": ["sword(b)", "sword(b)"],
  ">=": ["sword(b) + 1", "sword(b) - 1"],
  "==": ["sword(b) + 1", "sword(b) + 1"],
  "!=": ["sword(b)", "sword(b)"],
};

function inOtherContexts(): Program {
  const checks = new Checks();
  for (const operator of OPERATORS) {
    const flag = `f${checks.lines.length}`;
    checks.custom(
      `let ${flag}: boolean = sword(b) ${operator} s; if (${flag}) { poke(${checks.address}, 1); } else { poke(${checks.address}, 0); }`,
      `stored sword(b) ${operator} s`,
      ({ b, s }) => (compare(operator, b, s) ? 1 : 0),
    );
    const [kLeft, kRight] = STOP[operator];
    const n = `n${checks.lines.length}`;
    checks.custom(
      `let ${n}: byte = 0; let k${n}: sword = s; while (sword(b) ${operator} k${n}) { ${n} += 1; k${n} = ${kLeft}; } poke(${checks.address}, ${n});`,
      `while sword(b) ${operator} k`,
      ({ b, s }) => (compare(operator, b, s) ? 1 : 0),
    );
    const m = `n${checks.lines.length}`;
    checks.custom(
      `let ${m}: byte = 0; let k${m}: sword = s; while (k${m} ${operator} sword(b)) { ${m} += 1; k${m} = ${kRight}; } poke(${checks.address}, ${m});`,
      `while k ${operator} sword(b)`,
      ({ b, s }) => (compare(operator, s, b) ? 1 : 0),
    );
  }
  const clamp = (value: number, limit: number) => Math.min(Math.max(value, 0), limit);
  const limit = `n${checks.lines.length}`;
  checks.custom(
    `let ${limit}: byte = 0; for (let i: byte = 0; sword(i) < s && i < 5; i += 1) { ${limit} += 1; } poke(${checks.address}, ${limit});`,
    "for limit sword(i) < s",
    ({ s }) => clamp(s, 5),
  );
  checks.custom(
    `poke(${checks.address}, byte(sword(b) >> 1));`,
    "sword(b) >> 1",
    ({ b }) => (b >> 1) & 0xff,
  );
  checks.custom(
    `poke(${checks.address}, byte(sword(b) / -3));`,
    "sword(b) / -3",
    ({ b }) => -Math.trunc(b / 3) & 0xff,
  );
  checks.custom(
    `poke(${checks.address}, byte(smaller(sword(b), s)));`,
    "smaller(sword(b), s) low",
    ({ b, s }) => Math.min(b, s) & 0xff,
  );
  checks.custom(
    `poke(${checks.address}, byte(smaller(sword(b), s) >> 8));`,
    "smaller(sword(b), s) high",
    ({ b, s }) => (Math.min(b, s) >> 8) & 0xff,
  );
  checks.custom(
    `poke(${checks.address}, byte(larger(s, sword(b)) >> 8));`,
    "larger(s, sword(b)) high",
    ({ b, s }) => (Math.max(b, s) >> 8) & 0xff,
  );
  // Last on purpose: the optimizing modes do not yet build a function with a
  // `sword` loop counter when a call to another function follows it.
  const counter = `n${checks.lines.length}`;
  checks.custom(
    `let ${counter}: byte = 0; for (let j: sword = 0; j < 3; j += 1) { if (j < s) { ${counter} += 1; } } poke(${checks.address}, ${counter});`,
    "sword counter j < s",
    ({ s }) => clamp(s, 3),
  );
  return program(
    "a stored boolean, a loop condition or arithmetic",
    [...LARGE_MODES, "speed"],
    checks,
    `function smaller(x: sword, y: sword): sword { if (x < y) { return x; } return y; }
function larger(x: sword, y: sword): sword { if (x > y) { return x; } return y; }\n`,
  );
}

/**
 * Optimizing builds take far longer for one long function than for several
 * short ones, so a large program spreads its checks over functions of this
 * many statements. Its inputs become module variables that all of them read.
 */
const CHECKS_PER_FUNCTION = 6;

function program(
  name: string,
  modes: readonly Mode[],
  checks: Checks,
  declarations: string,
  setup = "",
): Program {
  const parts: string[][] = [];
  for (let start = 0; start < checks.lines.length; start += CHECKS_PER_FUNCTION)
    parts.push(checks.lines.slice(start, start + CHECKS_PER_FUNCTION));
  const inputs = INPUT_NAMES.split(", ")
    .map((declaration) => `let ${declaration};\n`)
    .join("");
  const functions = parts
    .map((lines, index) => `function part${index}(): void {\n  ${lines.join("\n  ")}\n}\n`)
    .join("");
  const calls = parts.map((_, index) => `  part${index}();`).join("\n");
  return {
    name,
    modes,
    source: `module Game;\n${inputs}${declarations}${functions}function main(): void {\n${READS}\n${setup}\n${calls}\n}\n`,
    expected: checks.expected,
    labels: checks.labels,
  };
}

const PROGRAMS = [
  inASmallProgram(),
  againstVariables(),
  againstConstants(),
  againstCallsAndElements(),
  inOtherContexts(),
];

/** Build one program and return its PRG file, load address included. */
async function build(source: string, optimization: Mode): Promise<Uint8Array> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "widened-compare-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "widened-compare",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
        optimization: "none",
      }),
    );
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const file = await readFile(join(built.generation.directory, built.generation.primaryArtifact));
    return new Uint8Array(file);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const CASES = PROGRAMS.flatMap((entry) =>
  entry.modes.map((mode) => [entry.name, mode, entry] as const),
);

describe("comparisons of a widened byte", () => {
  it.each(CASES)("decide by the source type against %s in %s", async (_name, mode, entry) => {
    const prg = await build(entry.source, mode);
    const wrong: string[] = [];
    for (const input of INPUTS) {
      const run = runPrg(prg, ENTRY, {
        0xc100: input.b,
        0xc101: input.s & 0xff,
        0xc102: (input.s >> 8) & 0xff,
        0xc103: input.c,
        0xc105: 1,
        0xc106: 2,
      });
      entry.expected.forEach((expected, index) => {
        const got = run.memory[0xc000 + index]!;
        const want = expected(input);
        if (got !== want)
          wrong.push(
            `${entry.labels[index]} b=${input.b} c=${input.c} s=${input.s}: ${got} not ${want}`,
          );
      });
    }
    expect(wrong.slice(0, 12), `${wrong.length} wrong results`).toEqual([]);
  });
});

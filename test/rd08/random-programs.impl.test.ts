import type * as Compiler from "@blend65/compiler";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { withProfileProject } from "../rd05/profile-fixture.js";
import * as random from "./random-programs-support.js";
import type { Program } from "./random-programs-support.js";

/**
 * Random small programs must do what their source says, in every build mode.
 *
 * What a program should do is worked out from the language rules without a
 * compiler, so a mistake shared by all modes shows as well. The finished image
 * runs from its real entry point on a 6502 model, with several inputs: other
 * junk in memory and other values at the read ports. Compared are every watched
 * raw access with its value and order, all memory the build does not report as
 * its own, borrowed zero page, and the stack pointer. A valid program that
 * does not build is a failure too.
 *
 * A build takes seconds and a run milliseconds, so one program is made of
 * several independent pieces. When it fails, its halves are tried, and so on
 * down to the piece at fault, which is then shrunk.
 *
 * Without settings a few chosen pieces run, which only shows that this test
 * itself works. `BLEND65_RANDOM_PROGRAMS` makes a real search, for example
 * `seed=1&minutes=10&stop=99&winner=known-values`. All settings:
 *
 * - `seed`: the first piece; every seed always gives the same piece;
 * - `minutes`, `programs`: when to end, whichever comes first;
 * - `pieces`: how many pieces make one program;
 * - `inputs`: with how many inputs every build runs;
 * - `modes`: the build modes to use, for example `size,speed`; normally all;
 * - `stop`: after how many different failures to stop;
 * - `shrink`: seconds to spend on making one failure smaller;
 * - `winner`: count the programs whose chosen build has this in its name, to
 *   see that a new optimization really takes part;
 * - `compiler`: the `packages/compiler` folder of another build to test.
 */

const setting = new URLSearchParams(process.env.BLEND65_RANDOM_PROGRAMS ?? "");
const number = (name: string, normal: number) => Number(setting.get(name) ?? normal);
/**
 * Seeds that together use every ingredient of the generator at least once. One
 * of their functions returns a word masked with a small constant.
 */
const CHOSEN = [2251, 2179, 2459, 2486, 2222, 2201, 2032, 2333];
const PIECES = number("pieces", 4);
const PROGRAMS = number("programs", setting.has("seed") ? 1e6 : CHOSEN.length / PIECES);
const MINUTES = number("minutes", 30);
const INPUTS = number("inputs", 16);
const STOP = number("stop", 2);
const SHRINK_SECONDS = number("shrink", 120);
const WINNER = setting.get("winner") ?? "";

const other = setting.get("compiler");
const { buildProject } = (
  other === null
    ? await import("@blend65/compiler")
    : await import(pathToFileURL(resolve(other, "dist/index.js")).href)
) as typeof Compiler;

const PROFILE = "c64-pal-prg-kernal-6581";
type Mode = "none" | "size" | "balanced" | "speed";
const MODES = (setting.get("modes") ?? "none,size,balanced,speed").split(",") as Mode[];

/**
 * Valid programs known not to build. Only a failure with exactly this message
 * is set aside, and an entry whose own program builds again must be removed.
 */
const KNOWN: readonly { name: string; message: string; mode: Mode; source: string }[] = [];
const NO_BUILD = "does not build: ";

/**
 * Cases that random programs seldom hit, one for each way in which a compiler
 * that reuses values it knows can be too hasty. `play` does by hand what the
 * source says.
 */
const KNOWN_VALUES: readonly {
  name: string;
  source: string;
  play: (bus: random.Bus) => void;
}[] = [
  {
    name: "a table element stored to again at an index from the input",
    source: `module Game;
let table: byte[4] = [1, 2, 3, 4];
function main(): void {
  table[2] = 5;
  table[peek($C100) & 3] = 9;
  poke($D020, table[2]);
}`,
    play: (bus) => bus.write(0xd020, (bus.read(0xc100) & 3) === 2 ? 9 : 5),
  },
  {
    name: "a module variable changed by a call",
    source: `module Game;
let value: byte = 1;
function change(): void {
  value = peek($C100);
  if (value < 5) { value += 1; } else { value = 7; }
}
function main(): void {
  value = 5;
  change();
  poke($D020, value);
  change();
  poke($D021, value);
}`,
    play: (bus) => {
      for (const port of [0xd020, 0xd021]) {
        const input = bus.read(0xc100);
        bus.write(port, input < 5 ? input + 1 : 7);
      }
    },
  },
  {
    name: "a variable with another value on one of two paths",
    source: `module Game;
let value: byte = 0;
function main(): void {
  value = 5;
  if (peek($C100) < 128) {
    value = 7;
    poke($D021, 2);
  }
  poke($D020, value);
}`,
    play: (bus) => {
      const low = bus.read(0xc100) < 128;
      if (low) bus.write(0xd021, 2);
      bus.write(0xd020, low ? 7 : 5);
    },
  },
  {
    // The value is still in a register, but the flags belong to the first comparison.
    name: "a value that is tested after another comparison",
    source: `module Game;
let value: byte = 0;
function main(): void {
  value = peek($C100) & 3;
  if (value >= 2) {
    poke($D020, 8);
  } else {
    if (value != 0) { poke($D020, 4); }
  }
  poke($D021, value);
}`,
    play: (bus) => {
      const value = bus.read(0xc100) & 3;
      if (value > 0) bus.write(0xd020, value >= 2 ? 8 : 4);
      bus.write(0xd021, value);
    },
  },
  {
    // The sum is a temporary of the compiler, which the loop of the shift reads.
    name: "a temporary that only a later block reads",
    source: `module Game;
let start: word = 3;
function main(): void {
  let count: byte = peek($C100) & 7;
  let moved: word = (start + 300) << count;
  poke($D020, lo(moved));
  poke($D021, hi(moved));
}`,
    play: (bus) => {
      const moved = 303 << (bus.read(0xc100) & 7);
      bus.write(0xd020, moved & 0xff);
      bus.write(0xd021, (moved >> 8) & 0xff);
    },
  },
];

/** One range of the build's own memory report. */
interface Interval extends Record<"addressSpaceId" | "mutability" | "kind", string> {
  readonly start: number;
  readonly size: number;
  readonly owner: { readonly kind: string };
}

/** The candidate the last build chose, as its cost report names it. */
let winner = "";

/** Build one source and run it with each input; the answer is what went wrong, if anything did. */
async function failureOf(source: string, mode: Mode, wanted: readonly random.Bus[]) {
  winner = "";
  return withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") {
      const errors = built.diagnostics.filter(({ severity }) => severity === "error");
      return NO_BUILD + errors.map(({ code, message }) => `${code} ${message}`).join("; ");
    }
    const { directory, primaryArtifact } = built.generation;
    const image = await readFile(join(directory, primaryArtifact));
    const report = async (name: string) =>
      JSON.parse(await readFile(join(directory, name), "utf8"));
    const map = (await report(".memory.json")) as { intervals: Interval[] };
    winner = (await report(".costs.json")).decisions[0]?.selectedCandidateId ?? "";
    // Below the caller's stack pointer anything goes, and $02 is free for programs.
    const own = new Uint8Array(0x10000).fill(1, 0x100, 0x1f7).fill(1, 2, 3);
    for (const port of random.PORTS) own[port] = 1;
    const startup = new Uint8Array(0x10000);
    for (const { addressSpaceId, mutability, kind, owner, start, size } of map.intervals) {
      if (addressSpaceId !== "cpu16") continue;
      if (kind === "code" && owner.kind === "platform") startup.fill(1, start, start + size);
      if (mutability === "mutable" && start > 0xff) own.fill(1, start, start + size);
    }
    for (const expected of wanted) {
      const actual = new random.Bus(expected.seed);
      for (const { memory } of [actual, expected])
        memory.set(image.subarray(2), image.readUInt16LE(0));
      let stack: number;
      try {
        stack = random.execute(actual, 0x080d, startup);
      } catch (error) {
        return `stops: ${(error as Error).message}`;
      }
      const at = expected.log.findIndex((access, index) => access !== actual.log[index]);
      if (at >= 0) return `access ${at}: expected ${expected.log[at]}, got ${actual.log[at]}`;
      const extra = actual.log[expected.log.length];
      if (extra !== undefined) return `one access too many: ${extra}`;
      if (stack !== 0) return `the stack pointer is off by ${stack}`;
      const changed = own.findIndex(
        (mine, address) => mine === 0 && actual.memory[address] !== expected.memory[address],
      );
      if (changed >= 0) return `changes $${changed.toString(16)}, which is not its own`;
    }
    return undefined;
  });
}

type Check = (candidate: Program) => Promise<string | undefined>;

/** Run a program tree in one mode against its own expected behaviour. */
async function check(program: Program, mode: Mode, seed: number): Promise<string | undefined> {
  const source = random.render(program);
  const wanted = Array.from({ length: INPUTS }, (_, at) => new random.Bus(seed * 1000 + at));
  for (const bus of wanted) random.evaluate(program, bus);
  return failureOf(source, mode, wanted);
}

/**
 * Make a failing program smaller while it keeps failing in the same way: with
 * the same message when it does not build, otherwise with the same first word.
 */
async function shrink(program: Program, failure: string, fails: Check, seconds = SHRINK_SECONDS) {
  const sort = (text: string) => (text.startsWith(NO_BUILD) ? text : text.split(" ")[0]);
  const end = Date.now() + seconds * 1000;
  let best = { program, failure };
  for (let improved = true; improved; ) {
    improved = false;
    let options = random.smaller(best.program);
    for (let at = 0; at < options.length && Date.now() < end; at += 1) {
      // A candidate that breaks a rule of the language is not a smaller example.
      const now = await fails(options[at]!).catch(() => undefined);
      if (now === undefined || sort(now) !== sort(failure)) continue;
      best = { program: options[at]!, failure: now };
      options = random.smaller(best.program);
      at -= 1;
      improved = true;
    }
  }
  return `${best.failure}\n${random.render(best.program)}`;
}

describe("random programs", () => {
  it(
    "should do what their source says in every build mode",
    async () => {
      const reports: string[] = [];
      const won: Record<Mode, number[]> = { none: [], size: [], balanced: [], speed: [] };
      const known = new Map(KNOWN.map(({ message }) => [NO_BUILD + message, [] as string[]]));
      /** Test pieces as one program, and when it fails find the pieces at fault. */
      const examine = async (seeds: readonly number[], mode: Mode): Promise<boolean> => {
        const program = random.join(seeds.map(random.generate));
        const failure = await check(program, mode, seeds[0]!);
        if (seeds.length === PIECES && winner.includes(WINNER)) won[mode].push(seeds[0]!);
        if (failure === undefined) return false;
        if (seeds.length > 1) {
          const half = seeds.length >> 1;
          const first = await examine(seeds.slice(0, half), mode);
          if ((await examine(seeds.slice(half), mode)) || first) return true;
        }
        const name = `seed ${seeds.join("+")}, ${mode}`;
        if (known.has(failure)) known.get(failure)!.push(name);
        else {
          const small = await shrink(program, failure, (next) => check(next, mode, seeds[0]!));
          reports.push(`${name}: ${failure}\nshrunk: ${small}`);
          console.log(reports.at(-1));
          // One example of a build failure is enough; the next ones are only counted.
          if (failure.startsWith(NO_BUILD)) known.set(failure, []);
        }
        return true;
      };
      const began = Date.now();
      const minutes = () => (Date.now() - began) / 60_000;
      let done = 0;
      for (; done < PROGRAMS && minutes() < MINUTES && reports.length < STOP; done += 1) {
        const seeds = Array.from({ length: PIECES }, (_, piece) => {
          const at = done * PIECES + piece;
          return setting.has("seed") ? number("seed", 1) + at : (CHOSEN[at] ?? at);
        });
        for (const mode of MODES) await examine(seeds, mode);
      }
      for (const [message, names] of known)
        if (names.length > 0) console.log(`${names.length} times ${message}: ${names.join("; ")}`);
      console.log(
        `${done} programs, ${done * PIECES} pieces, ${minutes().toFixed(1)} minutes, ` +
          `${reports.length} new failures`,
      );
      const programs = new Set(Object.values(won).flat()).size;
      const each = MODES.map((mode) => `${mode} ${won[mode].length}`).join(", ");
      if (WINNER !== "") console.log(`${programs} programs chose a "${WINNER}" build: ${each}`);
      expect(reports.length, reports.join("\n")).toBe(0);
    },
    (MINUTES * 60 + 600 + STOP * (SHRINK_SECONDS + 60)) * 1000,
  );

  it.each(KNOWN_VALUES.flatMap((one) => MODES.map((mode) => ({ ...one, mode }))))(
    "should be right about $name, $mode",
    async ({ source, play, mode }) => {
      const wanted = Array.from({ length: 64 }, (_, seed) => new random.Bus(seed));
      for (const bus of wanted) play(bus);
      expect(await failureOf(source, mode, wanted)).toBeUndefined();
    },
    60_000,
  );

  it.each(KNOWN)(
    "should still need the known failure: $name",
    async ({ source, mode, message }) => {
      const failure = await failureOf(source, mode, [new random.Bus(0)]);
      expect(failure, "this program builds now, so remove its entry").toBe(NO_BUILD + message);
    },
    60_000,
  );
});

describe("the reference for random programs", () => {
  it("should follow the written rules for width, wrap, shifts and order", () => {
    const lit = (v: number) => ({ k: "lit", v });
    const bin = (op: string, a: object, b: object) => ({ k: "bin", op, a, b });
    const [a, b] = ["a", "b"].map((name) => ({ k: "var", t: "byte", name })) as [object, object];
    const c = { k: "var", t: "word", name: "c" };
    const cases: [e: object, value: number][] = [
      // 200 + 100 is 44 in bytes, also when a word is added afterwards.
      [bin("+", bin("+", a, b), c), 1044],
      [bin("+", bin("+", a, c), b), 1300],
      // A shift has the width of its left operand; a full-width shift gives zero.
      [bin("<<", a, lit(1)), 144],
      [bin(">>", c, lit(16)), 0],
      // `a` is read before the call on the right adds one to it: 200 + 201 in bytes.
      [bin("+", a, { k: "call", t: "byte", name: "next", args: [] }), 145],
    ];
    const store = ([e]: [object, number], at: number) => [
      { k: "set", op: "", to: c, e: lit(1000) },
      { k: "set", op: "", to: c, e },
      { k: "poke", a: lit(0xc000 + 2 * at), e: { k: "cast", to: "lo", a: c } },
      { k: "poke", a: lit(0xc001 + 2 * at), e: { k: "cast", to: "hi", a: c } },
    ];
    const next = [
      { k: "set", op: "+", to: a, e: lit(1) },
      { k: "return", e: a },
    ];
    const program = {
      globals: Object.entries({ a: 200, b: 100, c: 0 }).map(([name, v]) => ({ name, init: [v] })),
      functions: [
        { name: "next", params: [], body: next },
        { name: "main", params: [], body: cases.flatMap(store) },
      ],
    };
    const bus = new random.Bus(1);
    random.evaluate(program as unknown as Program, bus);
    const results = new Uint16Array(bus.memory.buffer, 0xc000, cases.length);
    expect([...results]).toEqual(cases.map(([, value]) => value));
  });

  it("should use every ingredient of the generator in the chosen programs", () => {
    /** Each kind of statement and expression, with its operator and width. */
    const ingredients = (node: unknown): string[] => {
      if (typeof node !== "object" || node === null) return [];
      const { k, t, op, to } = node as Record<string, unknown>;
      const width = k === "bin" ? random.widthOf(node as random.Expr) : t;
      const own = [k, op, typeof to === "string" ? to : "", width].join(" ");
      return [own, ...Object.values(node).flatMap(ingredients)];
    };
    const used = (seeds: number[]) => new Set(ingredients(seeds.map(random.generate)));
    const all = used(Array.from({ length: 1000 }, (_, seed) => seed));
    const chosen = used(CHOSEN);
    expect([...all].filter((ingredient) => !chosen.has(ingredient))).toEqual([]);
  });

  it("should shrink a program to the part that matters", async () => {
    const border = async (program: Program) =>
      random.render(program).includes("poke(53280,") ? "wrong" : undefined;
    let seed = 1;
    while ((await border(random.generate(seed))) === undefined) seed += 1;
    // Its own time limit, so that a search with `shrink=0` does not fail here.
    const small = await shrink(random.generate(seed), "wrong", border, 60);
    expect(small).toMatch(
      /^wrong\nmodule Game;\nfunction \w+\(.*\{\n {2}poke\(53280, 0\);\n\}\n$/u,
    );
  });
});

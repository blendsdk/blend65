import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as registerValues from "../services/register-values-candidate.js";
import { buildProject } from "../services/services.js";
import { buildName, namedBuildSelection } from "../../test-support/named-build-selection.js";
import * as costs from "./optimization-cost.js";

/** The caller branches on a returned byte and records which arm ran. */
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

/**
 * `h` returns early for large inputs, otherwise returns `g`'s shift unchanged.
 * The shift's counted loop leaves Z describing its counter, not the byte.
 */
const TAIL_SHIFT = `${HEAD}function g(x: byte): byte {\n  return x << peek($C101);\n}\nfunction h(x: byte): byte {\n  if (x > 9) {\n    return 1;\n  }\n  return g(x);\n}\n${CALLER("h(peek($C100))")}`;

/** `k` forwards `f`'s variable shift unchanged. */
const FORWARDED_SHIFT = `${HEAD}function f(a: byte, b: byte): byte {\n  return a << b;\n}\nfunction k(a: byte, b: byte): byte {\n  return f(a, b);\n}\n${CALLER("k(peek($C100), peek($C101))")}`;

/** A helper of two input bytes returning one operator's result, called by the branching caller. */
const direct = (body: string) =>
  `${HEAD}function f(a: byte, b: byte): byte {\n  return ${body};\n}\n${CALLER("f(peek($C100), peek($C101))")}`;

/** A runtime multiply whose exit reloads the low product byte, which settles both flags. */
const MULTIPLY = direct("a * b");

/**
 * Runtime divide and remainder: the body calls its own internal routine, whose
 * bare `rts` returns into the body, then loads the result and returns.
 */
const DIVIDE = direct("a / b");
const REMAINDER = direct("a % b");

/**
 * A decimal add returned for the branch. Its flags describe the binary sum, so
 * `f($99, $01)` returns `$00` with Z clear and the caller must restate them.
 */
const DECIMAL = direct("bcd_add(a, b)");

const MODES = ["none", "balanced", "speed", "size"] as const;
type Mode = (typeof MODES)[number];

/** What a build costs: the bytes it loads, best and worst cycles of each path, and its resources. */
interface Cost {
  readonly programBytes: number;
  readonly pathCycles: readonly {
    readonly pathId: string;
    readonly cycles: { readonly kind: string; readonly [part: string]: unknown };
  }[];
  readonly resources: readonly { readonly id: string; readonly value: number }[];
}

/** One published build: its assembly, its name, its cost, and every build it was chosen from. */
interface Published {
  readonly text: string;
  readonly name: string;
  readonly cost: Cost;
  readonly offered: ReadonlyMap<string, Cost>;
}

/**
 * The optimized build in which the cleanup pass takes part: it settles the flags with one transfer,
 * and leaves that out where the call already left them right.
 */
const CLEANED = "closed:original:full";

/** Build one source and return its emitted assembly text. */
async function assembly(source: string, optimization: Mode): Promise<string> {
  return (await publish(source, optimization)).text;
}

/** Build one source and read what was published, with the record of the choice. */
async function publish(source: string, optimization: Mode): Promise<Published> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "returned-flags-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "returned-flags",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-8580",
        assetPaths: [],
        outDir: "out",
        optimization: "none",
      }),
    );
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const read = (name: string) => readFile(join(built.generation.directory, name), "utf8");
    const { totals, decisions } = JSON.parse(await read(".costs.json"));
    const offered = new Map<string, Cost>();
    for (const { id, feasibility } of decisions[0]?.candidates ?? [])
      if (feasibility.kind === "feasible") offered.set(buildName(id), feasibility.vector);
    const name = buildName(decisions[0]?.selectedCandidateId ?? "::none");
    return { text: await read(".asm"), name, cost: totals, offered };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Conditional branches a caller could take on the returned byte's flags. */
const BRANCHES = new Set(["beq", "bne", "bmi", "bpl"]);

/**
 * Every opcode between `main`'s call to one function and the first conditional
 * branch after it. An empty list means the caller branches on whatever flags the
 * call left. A store alone would mean the same, so the shift cases require a load
 * of A to settle the flags before the branch.
 */
function beforeBranch(text: string, callee: string): readonly string[] {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith(";") && !line.startsWith("*"));
  const main = lines.findIndex((line) => /^b65_Game_main_[0-9a-f]+:$/u.test(line));
  const call = new RegExp(`^jsr(\\+2)? b65_Game_${callee}_[0-9a-f]+$`, "u");
  const at = lines.findIndex((line, index) => index > main && call.test(line));
  if (main < 0 || at < 0) throw new Error(`No call to ${callee} in main`);
  const between: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const [mnemonic, operand] = line.split(/\s+/u);
    const opcode = mnemonic!.replace(/\+\d$/u, "");
    if (BRANCHES.has(opcode)) return between;
    if (line.endsWith(":")) break;
    // Only this mask leaves A as it is, so a test has to see which one it was.
    between.push(opcode === "and" ? `and ${operand}` : opcode);
  }
  throw new Error(`No branch in the block after the call to ${callee}`);
}

/** One instruction that restates N and Z from A without changing it. */
const SETTLES = new Set(["tax", "tay", "ora"]);

/** The mask that keeps every bit: it settles the flags as well, but needs a byte more than a transfer. */
const FULL_MASK = "and #$ff";

/**
 * Whether the flags are restated from A before the branch: either by one
 * settling instruction, or by the plain store and reload an unoptimized build
 * keeps. Where A still holds the stored byte, a mask with all bits set may take
 * the place of the reload.
 */
function restated(between: readonly string[]): boolean {
  return (
    (between.length === 1 && SETTLES.has(between[0]!)) ||
    (between.length === 2 && between[0] === "sta" && ["lda", FULL_MASK].includes(between[1]!))
  );
}

/** Best and worst cycles over the one path of these programs, or nothing when they are unknown. */
function cycles({ pathCycles }: Cost): readonly [number, number] | undefined {
  expect(pathCycles.map(({ pathId }) => pathId)).toEqual(["program.entry-to-return"]);
  const { kind, value, minimum = value, maximum = value } = pathCycles[0]!.cycles;
  return kind === "unknown" ? undefined : [Number(minimum), Number(maximum)];
}

/**
 * Whether one build is better than another as a whole in what its mode promises: `size` needs fewer
 * bytes, `speed` fewer cycles, and `balanced` less of something and more of nothing.
 */
function better(mode: Mode, cost: Cost, other: Cost): boolean {
  if (mode === "size") return cost.programBytes < other.programBytes;
  const [time, limit] = [cycles(cost), cycles(other)];
  if (time === undefined || limit === undefined) return false;
  if (mode === "speed") return time[0] < limit[0] && time[1] < limit[1];
  expect(cost.resources.map(({ id }) => id)).toEqual(other.resources.map(({ id }) => id));
  const all = (of: Cost, [least, most]: readonly [number, number]) => [
    of.programBytes,
    least,
    most,
    ...of.resources.map(({ value }) => value),
  ];
  const [own, theirs] = [all(cost, time), all(other, limit)];
  return (
    own.every((value, at) => value <= theirs[at]!) && own.some((value, at) => value < theirs[at]!)
  );
}

/** Require that a published build is better as a whole than the cleaned one that was on offer. */
function expectBetterThanCleaned(built: Published, mode: Mode): void {
  const cleaned = built.offered.get(CLEANED);
  expect(cleaned, "the cleaned build must be on offer").toBeDefined();
  expect(better(mode, built.cost, cleaned!), `${built.name} against ${CLEANED}`).toBe(true);
}

/**
 * Require that a published build settles the flags from A before the branch. A mask on its own is
 * longer than the transfer that the cleaned build uses, so only a build that is better than that
 * one as a whole may have it.
 */
function expectRestated(built: Published, callee: string, mode: Mode): void {
  const between = beforeBranch(built.text, callee);
  if (between.length !== 1 || between[0] !== FULL_MASK) {
    expect(restated(between), between.join("; ")).toBe(true);
    return;
  }
  expectBetterThanCleaned(built, mode);
}

/** Require that the cleaned build was published; its ends may be shared or its code placed again. */
function cleaned(built: Published): string {
  expect(built.name.replace(/:(?:shared-ends|placed-again)$/u, "")).toBe(CLEANED);
  return built.text;
}

/**
 * The assembly of the cleaned build in `size`, published on purpose: a rebuild of the unoptimized
 * one may need fewer bytes and then wins, and would hide what the cleanup pass does.
 */
async function cleanedForSize(source: string): Promise<string> {
  // Capture the real rule before the spy replaces the export it is read from.
  const select = costs.selectOptimizationCandidate;
  vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(
    namedBuildSelection(select, CLEANED),
  );
  try {
    return cleaned(await publish(source, "size"));
  } finally {
    vi.restoreAllMocks();
  }
}

/** The assembly that `speed` publishes without any help, which has to be the cleaned build. */
const cleanedBySpeed = async (source: string): Promise<string> =>
  cleaned(await publish(source, "speed"));

describe("a caller branching on a returned shift", () => {
  // The shift exits with Z describing its loop counter. Reached through a tail
  // call or a forwarding wrapper, the flags must be restated from A before the branch.
  it.each(MODES)(
    "restates the flags before the branch on a tail-called shift in %s",
    async (mode) => {
      expectRestated(await publish(TAIL_SHIFT, mode), "h", mode);
    },
  );

  it.each(MODES)(
    "restates the flags before the branch on a forwarded shift in %s",
    async (mode) => {
      expectRestated(await publish(FORWARDED_SHIFT, mode), "k", mode);
    },
  );

  // Nothing reads X after the branch in these programs, so the single
  // restatement is a one-byte transfer and the temporary disappears.
  it.each([
    ["tail-called shift in speed", "h", () => cleanedBySpeed(TAIL_SHIFT)],
    ["tail-called shift in size", "h", () => cleanedForSize(TAIL_SHIFT)],
    ["forwarded shift in size", "k", () => cleanedForSize(FORWARDED_SHIFT)],
  ] as const)(
    "restates with one transfer and no temporary in the cleaned build of a %s",
    async (_name, callee, build) => {
      expect(beforeBranch(await build(), callee)).toEqual(["tax"]);
    },
  );

  // The unoptimized build of the forwarded shift is smaller than the optimized
  // one, uses no zero page and is faster, so size publishes it. A still holds the
  // returned byte, so a mask is enough to set the flags, and the temporary that
  // nothing reads is gone. Once the byte may stay in a register, a transfer does the
  // same with a byte less.
  it("restates without a temporary where size publishes the unoptimized build", async () => {
    const later = vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
    const plain = await publish(FORWARDED_SHIFT, "size");
    later.mockRestore();
    expect(plain.name).toMatch(/^none:known-values(?::|$)/u);
    expect(beforeBranch(plain.text, "k")).toEqual([FULL_MASK]);
    expectRestated(plain, "k", "size");
    const built = await publish(FORWARDED_SHIFT, "size");
    expect(built.name).toMatch(/^none:known-values:(?:.*:)?register-values(?::|$)/u);
    expect(beforeBranch(built.text, "k")).toEqual(["tax"]);
    expect(built.cost.programBytes).toBeLessThan(plain.cost.programBytes);
  });

  // Positive control: the multiply's exits load the product byte, so the size
  // build still branches straight on the flags the call left.
  it("still branches directly on a multiply whose exits settle the flags", async () => {
    expect(beforeBranch(await assembly(MULTIPLY, "size"), "f")).toEqual([]);
  });

  it.each(["speed", "size"] as const)(
    "restates the flags of a returned decimal add in %s",
    async (mode) => {
      const between = beforeBranch(await assembly(DECIMAL, mode), "f");
      expect(between).toHaveLength(1);
      expect(SETTLES.has(between[0]!)).toBe(true);
    },
  );

  // The internal routine's own `rts` is not an exit of the body, so the body's
  // real exit — the result load — vouches for the flags and no restore is needed.
  it.each([
    ["divide in speed", () => cleanedBySpeed(DIVIDE)],
    ["divide in size", () => cleanedForSize(DIVIDE)],
    ["remainder in speed", () => cleanedBySpeed(REMAINDER)],
    ["remainder in size", () => cleanedForSize(REMAINDER)],
  ] as const)("branches directly in the cleaned build of a %s", async (_name, build) => {
    expect(beforeBranch(await build(), "f")).toEqual([]);
  });

  // A rebuild of the unoptimized build does not know that the call left the right flags. It may set
  // them once more from A, in whatever way, but only when it is smaller as a whole.
  it.each([
    ["divide", DIVIDE],
    ["remainder", REMAINDER],
  ])("sets the flags again after a %s only in a smaller build", async (_name, source) => {
    const built = await publish(source, "size");
    if (beforeBranch(built.text, "f").length === 0) return;
    expectRestated(built, "f", "size");
    expectBetterThanCleaned(built, "size");
  });
});

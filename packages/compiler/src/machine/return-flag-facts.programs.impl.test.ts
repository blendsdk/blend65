import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { optimizedSelection } from "../services/boing-ball-output-test-support.js";
import { buildProject } from "../services/services.js";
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

/** Build one source and return its emitted assembly text. */
async function assembly(source: string, optimization: Mode): Promise<string> {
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
    return await readFile(join(built.generation.directory, ".asm"), "utf8");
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
    const opcode = line.split(/\s/u)[0]!.replace(/\+\d$/u, "");
    if (BRANCHES.has(opcode)) return between;
    if (line.endsWith(":")) break;
    between.push(opcode);
  }
  throw new Error(`No branch in the block after the call to ${callee}`);
}

/** One instruction that restates N and Z from A without changing it. */
const SETTLES = new Set(["tax", "tay", "ora"]);

/**
 * Whether the flags are restated from A before the branch: either by one
 * settling instruction, or by the plain store and reload an unoptimized build
 * keeps.
 */
function restated(between: readonly string[]): boolean {
  return (
    (between.length === 1 && SETTLES.has(between[0]!)) ||
    JSON.stringify(between) === JSON.stringify(["sta", "lda"])
  );
}

/**
 * The builds whose selected candidate runs the cleanup pass. Each must restate
 * the flags with exactly one instruction and keep no temporary at all.
 */
const OPTIMIZED: readonly (readonly [string, string, Mode])[] = [
  [TAIL_SHIFT, "h", "speed"],
  [TAIL_SHIFT, "h", "size"],
];

describe("a caller branching on a returned shift", () => {
  // The shift exits with Z describing its loop counter. Reached through a tail
  // call or a forwarding wrapper, the flags must be restated from A before the branch.
  it.each(MODES)(
    "restates the flags before the branch on a tail-called shift in %s",
    async (mode) => {
      expect(restated(beforeBranch(await assembly(TAIL_SHIFT, mode), "h"))).toBe(true);
    },
  );

  it.each(MODES)(
    "restates the flags before the branch on a forwarded shift in %s",
    async (mode) => {
      expect(restated(beforeBranch(await assembly(FORWARDED_SHIFT, mode), "k"))).toBe(true);
    },
  );

  // Nothing reads X after the branch in these programs, so the single
  // restatement is a one-byte transfer and the temporary disappears.
  it.each(OPTIMIZED)(
    "restates with one transfer and no temporary (%#)",
    async (source, callee, mode) => {
      expect(beforeBranch(await assembly(source, mode), callee)).toEqual(["tax"]);
    },
  );

  // The unoptimized build of the forwarded shift is smaller (711 bytes against
  // 715), uses no zero page and is faster, so size publishes it with its plain
  // store and reload; the optimized cleanup has nothing to restate there.
  it("keeps the unoptimized restatement where size publishes the unoptimized build", async () => {
    expect(beforeBranch(await assembly(FORWARDED_SHIFT, "size"), "k")).toEqual(["sta", "lda"]);
  });

  // The optimized size construction still runs the cleanup pass, so publish it
  // on purpose and hold it to the same single transfer.
  it("restates with one transfer and no temporary on the optimized size build of a forwarded shift", async () => {
    // Capture the real rule before the spy replaces the export it is read from.
    const select = costs.selectOptimizationCandidate;
    vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(optimizedSelection(select));
    try {
      expect(beforeBranch(await assembly(FORWARDED_SHIFT, "size"), "k")).toEqual(["tax"]);
    } finally {
      vi.restoreAllMocks();
    }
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
    [DIVIDE, "speed"],
    [DIVIDE, "size"],
    [REMAINDER, "speed"],
    [REMAINDER, "size"],
  ] as const)("branches directly on a divide or remainder (%#)", async (source, mode) => {
    expect(beforeBranch(await assembly(source, mode), "f")).toEqual([]);
  });
});

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as registerValues from "./register-values-candidate.js";
import { buildProject } from "./services.js";

// Values in registers are only added to the build that the search has chosen.
beforeEach(() => {
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

/** Narrow generated evidence without treating malformed or missing fields as defaults. */
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Expected an evidence record");
  return value as Record<string, unknown>;
}

/** Build one public request and read the published totals and selected recipe. */
async function build(source: string, optimization: "size" | "balanced" | "speed") {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "kept-order-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "kept-order",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        outDir: "out",
        optimization,
        boundsCheck: false,
        divisionZeroCheck: false,
      }),
    );
    const result = await buildProject({ project });
    expect(result.kind, JSON.stringify(result.diagnostics)).toBe("success");
    if (result.kind !== "success") throw new Error("Expected a published generation");
    const costs = record(
      JSON.parse(await readFile(join(result.generation.directory, ".costs.json"), "utf8")),
    );
    const totals = record(costs.totals);
    const paths = totals.pathCycles;
    const decisions = costs.decisions;
    if (!Array.isArray(paths) || paths.length !== 1) throw new Error("Expected one path");
    if (!Array.isArray(decisions)) throw new Error("Expected size decisions");
    const cycles = record(record(paths[0]).cycles);
    const whole = decisions
      .map(record)
      .find(({ id }) => typeof id === "string" && id.endsWith("whole-program"));
    const selected = whole?.selectedCandidateId;
    return {
      bytes: totals.programBytes,
      cycles: cycles.maximum ?? cycles.value,
      selected: typeof selected === "string" ? selected.replace(/^.*?6581:/u, "") : selected,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const RECORD = "struct T{x:byte;y:byte;}";
const SHOW = "function show(s:T):void{poke($C200,s.x);poke($C201,s.y);}";
const POINTER_READ = "poke($C204,peek(peekw($C110)));";
const program = (body: string, show = SHOW, head = RECORD) =>
  `module Game;\n${head}\n${show}\nfunction main():void{\n${body}\n}`;

/**
 * Programs where a read through a run-time pointer is compared against the
 * order of stores to protected memory. The first six only close against the
 * reference that kept the order; the other three close against the program's
 * reference and must stay as they are.
 */
const CASES = [
  {
    name: "record passed after a pointer read",
    source: program(`let p:T={x:peek($C300),y:peek($C301)};${POINTER_READ}show(p);`),
    bytes: 694,
    cycles: 928,
    kept: true,
  },
  {
    name: "array passed after a pointer read",
    source: program(
      `let a:byte[2]=[peek($C300),peek($C301)];${POINTER_READ}show(a);`,
      "function show(a:byte[2]):void{poke($C200,a[0]);poke($C201,a[1]);}",
    ),
    bytes: 694,
    cycles: 928,
    kept: true,
  },
  {
    name: "module record passed after a pointer read",
    source: program(
      `p={x:peek($C300),y:peek($C301)};${POINTER_READ}show(p);`,
      SHOW,
      `${RECORD}\nlet p:T;`,
    ),
    bytes: 694,
    cycles: 928,
    kept: true,
  },
  // In this case and the next, main ends in its own jump to the start-up
  // restoration rather than in a sole call, so that jump falls through.
  {
    name: "record passed before a pointer read",
    source: program(
      `let p:T={x:peek($C300),y:peek($C301)};show(p);${POINTER_READ}`,
      "function show(s:T):void{poke($C200,s.x+s.y);}",
    ),
    bytes: 702,
    cycles: 946,
    kept: true,
  },
  {
    name: "record passed twice after a pointer read",
    source: program(`let p:T={x:peek($C300),y:peek($C301)};${POINTER_READ}show(p);show(p);`),
    bytes: 701,
    cycles: 968,
    kept: true,
  },
  {
    name: "record with a word read through a pointer in the callee",
    source: program(
      "let first:S={value:peekw($C300),colour:peek($C302)};show(first);",
      `function show(s:S):void{\n${POINTER_READ}pokew($C200,s.value);poke($C202,s.colour);\n}`,
      `struct S{value:word;colour:byte;}\n${RECORD}`,
    ),
    bytes: 724,
    cycles: 968,
    kept: true,
  },
  {
    name: "record with a constant field",
    source: program(`let p:T={x:1,y:peek($C301)};${POINTER_READ}show(p);`),
    bytes: 676,
    cycles: 904,
    kept: false,
    winner: "closed:original:full:known-values",
  },
  {
    name: "record from computed locals",
    source: program(
      `let n:byte=peek($C300);let m:byte=peek($C301);let p:T={x:n+1,y:m+1};${POINTER_READ}show(p);`,
    ),
    bytes: 691,
    cycles: 926,
    kept: false,
    winner: "closed:original:full:known-values",
  },
  {
    name: "record without a pointer read",
    source: program("let p:T={x:peek($C300),y:peek($C301)};show(p);"),
    bytes: 643,
    cycles: 856,
    kept: false,
  },
] as const;

describe("order of protected stores at a read through a run-time pointer", () => {
  describe.each(CASES)("$name", (test) => {
    const { source, bytes, cycles, kept } = test;
    it.each(["size", "balanced", "speed"] as const)(
      "should publish its fixed cost in %s",
      async (mode) => {
        const result = await build(source, mode);
        expect(result).toEqual({
          bytes,
          cycles,
          selected:
            "winner" in test
              ? test.winner
              : kept
                ? "closed:original:full:ordered-reference"
                : "closed:original:full",
        });
      },
    );
  });
});

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildProject } from "./services.js";

/**
 * Calls whose later argument enters the same function, directly, through a
 * middle function, or nested three deep. The emulator values for this program
 * only prove that each outer argument survives the inner call if the build
 * really makes those calls; a build that folded or inlined them would pass
 * the value checks without exercising the parameter homes at all.
 */
const SAME_CALLEE = `module Game;
place(at: $C150) let results: word[3];
let x: word = peekw($C000);
let y: word = peekw($C002);
let a: word = peekw($C004);
let b: word = peekw($C006);
let c: word = peekw($C008);
let d: word = peekw($C00A);
function add(first: word, second: word): word { return first + second; }
function viaAdd(value: word): word { return add(value, 100); }
function main(): void {
  results[0] = add(x + y, add(1, 2));
  results[1] = add(x + y, viaAdd(3));
  results[2] = add(a, add(b, add(c, d)));
}`;

/** Call and tail-jump targets of one routine in the published assembly, in order. */
function transfers(assembly: string, routine: string): string[] {
  const lines = assembly.split("\n");
  const start = lines.findIndex((line) => line.includes(`; routine "Game.${routine}"`));
  if (start < 0) throw new Error(`Missing routine ${routine}`);
  const end = lines.findIndex((line, index) => index > start && line.includes('; routine "'));
  return lines.slice(start, end < 0 ? lines.length : end).flatMap((line) => {
    const transfer = /^\s*(jsr|jmp)\S*\s+b65_Game_([A-Za-z]+)/u.exec(line);
    return transfer === null ? [] : [`${transfer[1]} ${transfer[2]}`];
  });
}

it("should make every same-callee call for real in a size build", async () => {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "same-callee-calls-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), SAME_CALLEE);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "same-callee-calls",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
      }),
    );
    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
    const assembly = await readFile(join(result.generation.directory, ".asm"), "utf8");
    expect(transfers(assembly, "main")).toEqual([
      "jsr add",
      "jsr add",
      "jsr viaAdd",
      "jsr add",
      "jsr add",
      "jsr add",
      "jsr add",
    ]);
    // The middle function still enters `add` itself, as a call or a tail jump.
    expect(transfers(assembly, "viaAdd")).toHaveLength(1);
    expect(transfers(assembly, "viaAdd")[0]).toMatch(/^j(?:sr|mp) add$/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "./services.js";

/**
 * A `main` that returns hands control to the start-up restoration. When layout
 * places the restoration right after `main`, a `jmp` to the next address is
 * three wasted bytes, and the optimized builds fall through instead. `none`
 * keeps its jump, byte for byte. The program needs no variable, so `balanced`
 * has no extra zero page or RAM to weigh against the smaller build and takes it.
 */
const SOURCE = `module Game;
function main(): void {
  poke($D001, 90);
  poke($D003, 90);
}`;

/** Absolute `jmp` instructions whose target is the address right after them. */
function jumpsToNext(prg: Uint8Array): number {
  const load = prg[0]! | (prg[1]! << 8);
  let count = 0;
  for (let at = 2; at + 2 < prg.length; at += 1) {
    const address = load + at - 2;
    if (prg[at] === 0x4c && (prg[at + 1]! | (prg[at + 2]! << 8)) === address + 3) count += 1;
  }
  return count;
}

/** Build the program in one mode and return its loaded file. */
async function build(optimization: "none" | "size" | "speed" | "balanced"): Promise<Uint8Array> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "fall-through-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), SOURCE);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "fall-through",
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
    return await readFile(join(built.generation.directory, built.generation.primaryArtifact));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("a returning main and the start-up restoration", () => {
  it("keeps the jump in none", async () => {
    expect(jumpsToNext(await build("none"))).toBe(1);
  });

  it.each(["size", "speed", "balanced"] as const)(
    "falls through into the restoration in %s",
    async (optimization) => {
      expect(jumpsToNext(await build(optimization))).toBe(0);
    },
  );
});

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "./services.js";

/**
 * A routine called before and inside an endless loop sets bits in a placed
 * buffer. Its read-modify-write reuses the pointer formed for the read, and the
 * optimized constructions forward and remove the index's private reload.
 */
function source(masked: boolean): string {
  const index = "word(peek($C100)) | (word(peek($C101)) << 8)";
  return `module Game;
place(at: $4000) let buffer: byte[4096];
place(at: $3000) let tick: byte;
function plot(mask: byte): void {
  let index: word = ${masked ? `(${index}) & 4095` : index};
  buffer[index] |= mask;
}
function main(): void {
  asm_sei();
  plot(1);
  while (true) {
    plot(2);
    tick = tick + 1;
  }
}
`;
}

interface PathCycles {
  readonly pathId: string;
  readonly cycles: { readonly kind: string };
}

/** Build one real project and return its published path cycles and assembly. */
async function build(masked: boolean, optimization: "speed" | "size") {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "cached-envelope-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "game.blend"), source(masked));
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "cached-envelope",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-8580",
        outDir: "out",
        optimization: "none",
        boundsCheck: false,
      }),
    );
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const costs = JSON.parse(
      await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
    ) as { totals: { pathCycles: PathCycles[] } };
    const assembly = await readFile(join(built.generation.directory, ".asm"), "utf8");
    return { paths: costs.totals.pathCycles, assembly };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

describe("optimized cached-address stores keep their object envelope", () => {
  it.each(["speed", "size"] as const)(
    "should price startup and loop of the masked buffer update in %s",
    async (optimization) => {
      const { paths, assembly } = await build(true, optimization);
      expect(paths.map((path) => path.pathId.split(":")[0]).sort()).toEqual([
        "steady-state.entry",
        "steady-state.iteration",
      ]);
      for (const path of paths) expect(path.cycles.kind, path.pathId).toMatch(/^(exact|range)$/u);
      // The update stays a plain pointer read-modify-write, with no inserted guard.
      expect(assembly).toMatch(/lda \(\$[0-9a-f]{2}\),y\n\s+ora\b/u);
      expect(assembly).toMatch(/sta \(\$[0-9a-f]{2}\),y\n\s+rts/u);
    },
    120_000,
  );

  it("should keep refusing the unmasked update, which may reach any address", async () => {
    const { paths } = await build(false, "speed");
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) expect(path.cycles, path.pathId).toEqual({ kind: "unknown" });
  }, 120_000);
});

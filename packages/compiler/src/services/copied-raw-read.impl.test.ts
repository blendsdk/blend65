import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "./services.js";

/**
 * A raw read copied into a second variable, then both written to hardware.
 * The value of the first write is already in A after the copy, so the
 * optimizer drops that load; the write's remaining members must be numbered
 * again, or the build is refused as incomplete. Every mode must build, and
 * the raster register must be read exactly once.
 */
const SOURCE = `module Game;
function main(): void {
  let first: byte = peek($D012);
  let second: byte = first;
  poke($D020, first);
  poke($D021, second);
}`;

/** Count absolute reads of `$D012` (`lda`, `ldx`, `ldy`) in the loaded bytes. */
function rasterReads(prg: Uint8Array): number {
  let count = 0;
  for (let at = 2; at + 2 < prg.length; at += 1)
    if ([0xad, 0xae, 0xac].includes(prg[at]!) && prg[at + 1] === 0x12 && prg[at + 2] === 0xd0)
      count += 1;
  return count;
}

describe("a raw read copied into a second variable", () => {
  it.each(["none", "size", "speed", "balanced"] as const)(
    "builds in %s and reads the raster register once",
    async (optimization) => {
      const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "copied-read-"));
      try {
        await mkdir(join(root, "src"));
        await writeFile(join(root, "src/game.blend"), SOURCE);
        const project = join(root, "blend65.json");
        await writeFile(
          project,
          JSON.stringify({
            schemaVersion: 1,
            name: "copied-read",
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
        const prg = await readFile(
          join(built.generation.directory, built.generation.primaryArtifact),
        );
        expect(rasterReads(prg)).toBe(1);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});

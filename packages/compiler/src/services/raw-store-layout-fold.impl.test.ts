import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateCostsEvidence } from "../artifacts/evidence.js";
import { buildProject } from "./services.js";

describe("raw-store regions across placement folding", () => {
  it.each([
    ["none", 0],
    ["size", 0],
    ["none", 80],
    ["size", 80],
  ] as const)(
    "should retain an earlier raw range when a later VIC field folds in %s with %i padding bytes",
    async (mode, padding) => {
      const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "raw-layout-fold-"));
      try {
        await mkdir(join(root, "src"));
        await mkdir(join(root, "assets"));
        await writeFile(join(root, "assets/pixels.bin"), Buffer.alloc(8000, 1));
        await writeFile(join(root, "assets/screen.bin"), Buffer.alloc(1000, 2));
        await writeFile(
          join(root, "src/game.blend"),
          `module Game;
place(at: $2000) const picture: byte[] = embed("pixels.bin");
place(at: $0C00) const screen: byte[] = embed("screen.bin");
function paint(): void {
  let i: word = 0;
  while (i < 1000) { poke($D800 + i, 1); ${"asm_nop();".repeat(padding)} i += 1; }
  poke($D018, c64.vic.vicBitmapSelect(&picture) | c64.vic.vicScreenSelect(&screen));
}
function main(): void { paint(); while (true) { poke($D020, 0); } }`,
        );
        const project = join(root, "blend65.json");
        await writeFile(
          project,
          JSON.stringify({
            schemaVersion: 1,
            name: "raw-layout-fold",
            sourceRoot: "src",
            entry: "Game",
            target: "c64-pal-prg-kernal-6581",
            assetPaths: ["assets"],
            outDir: "out",
            optimization: mode,
            boundsCheck: false,
          }),
        );
        const built = await buildProject({ project });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const costs = validateCostsEvidence(
          await readFile(join(built.generation.directory, ".costs.json")),
        );
        if (costs.kind !== "complete") throw new Error(JSON.stringify(costs));
        const iteration = costs.value.totals.pathCycles.find(
          ({ pathId }) =>
            typeof pathId === "string" && pathId.startsWith("steady-state.iteration:"),
        );
        expect(iteration?.cycles).toEqual({ kind: "exact", value: 9 });
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
    120_000,
  );
});

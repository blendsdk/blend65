import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import { buildProject } from "./services.js";

it("should measure a called loop whose body begins with do-while-false", () => {
  const source = `module Game;
function run():void{
  while(true){
    do { poke($C280,peek($C300)); } while(false);
  }
}
function main():void{asm_sei();run();}`;
  const program = effectFixture(source, "none", false).reference.shared.layout.program;
  const anchor = program.cycleRegions?.anchor;
  expect(anchor).toMatch(/:while-body$/u);
  const retained = program.functions.flatMap((fn) => fn.blocks).find((b) => b.label === anchor);
  expect(retained?.instructions).toEqual([]);
  expect(retained?.terminator.kind).toBe("fallthrough");
  const paths = deriveProgramPathCycles(program);
  expect(paths.map((path) => path.pathId).sort()).toEqual(
    [`steady-state.entry:${anchor}`, `steady-state.iteration:${anchor}`].sort(),
  );
  expect(paths.map((path) => path.cycles.kind)).toEqual(["exact", "exact"]);
  // LDA abs + STA abs + LDA immediate + untaken BNE + JMP = 4+4+2+2+3.
  expect(paths.find((path) => path.pathId === `steady-state.iteration:${anchor}`)?.cycles).toEqual({
    kind: "exact",
    value: 15,
  });
});

it.each(["none", "balanced"] as const)(
  "should build raw-vector writes legally and leave an unbounded iteration unknown in %s",
  async (optimization) => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "called-vector-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(
        join(root, "src", "game.blend"),
        `module Game;
function run():void{
  while(true){
    poke($0314,$34);
    poke($0315,$12);
    for(let i:word=0;i<word(peek($C300));i+=1){poke($C280,7);}
  }
}
function main():void{asm_sei();run();}`,
      );
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "called-vector",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          outDir: "out",
          optimization,
          boundsCheck: false,
        }),
      );
      const built = await buildProject({ project });
      expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
      if (built.kind !== "success") throw new Error("Raw vector writes must remain legal");
      const costs = JSON.parse(
        await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
      ) as { totals: { pathCycles: { pathId: string; cycles: { kind: string } }[] } };
      const paths = costs.totals.pathCycles;
      expect(paths).toHaveLength(2);
      const iteration = paths.filter((path) => path.pathId.startsWith("steady-state.iteration:"));
      expect(iteration).toHaveLength(1);
      // The volatile runtime loop bound cannot justify a finite iteration cost.
      expect(iteration[0]?.cycles).toEqual({ kind: "unknown" });
      const assembly = await readFile(join(built.generation.directory, ".asm"), "utf8");
      expect(assembly).toMatch(/sta(?:\+\d+)? \$0314/u);
      expect(assembly).toMatch(/sta(?:\+\d+)? \$0315/u);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
  120_000,
);

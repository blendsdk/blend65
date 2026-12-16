import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { compareOptimizationCosts } from "../machine/optimization-cost.js";
import type { OptimizationCostVector } from "../machine/optimization-cost.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import { buildProject } from "./services.js";

const LOOP = `module Game;
place(at: $C100) let cells: byte[8];
function main(): void {
  asm_sei();
  while (true) {
    for (let i: word = 0; i < 8; i += 1) { cells[i] = 7; }
    poke($C280, peek($C300));
  }
}`;

// Bounds checks off: with them on, every element store can also branch to the
// bounds-stop trap, a second endless loop outside these regions.
const input = effectFixture(LOOP, "none", false);
const program: MachineProgram = input.reference.shared.layout.program;
const cpu = input.checked.profile.cpu;

/** Rewrite the instructions of the one block that stores through a zero-page pointer. */
function mapPointerBlock(
  change: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[],
): MachineProgram {
  let count = 0;
  const functions = program.functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) => {
      if (!block.instructions.some((i) => i.mode === "indirect-indexed-y")) return block;
      count += 1;
      return { ...block, instructions: change(block.instructions) };
    }),
  }));
  expect(count, "exactly one block stores through the element pointer").toBe(1);
  return { ...program, functions };
}

const pathIds = (target: MachineProgram) => deriveProgramPathCycles(target).map((p) => p.pathId);
const kinds = (target: MachineProgram) =>
  Object.fromEntries(deriveProgramPathCycles(target).map((p) => [p.pathId, p.cycles.kind]));

describe("steady-state cycle regions", () => {
  it("should measure startup and one iteration of a program that never returns", () => {
    const anchor = program.cycleRegions?.anchor;
    expect(anchor).toMatch(/:while-body$/);
    expect(pathIds(program).sort()).toEqual(
      [`steady-state.entry:${anchor}`, `steady-state.iteration:${anchor}`].sort(),
    );
    expect(Object.values(kinds(program))).toEqual(["exact", "exact"]);
  });

  it("should not price an iteration that can branch to the bounds-stop trap", () => {
    const checked = effectFixture(LOOP, "none", true).reference.shared.layout.program;
    expect(checked.cycleRegions).toBeDefined();
    expect(kinds(checked)[`steady-state.iteration:${checked.cycleRegions!.anchor}`]).toBe(
      "unknown",
    );
  });

  it("should keep the entry-to-return path for a program that returns", () => {
    const returning = effectFixture(
      "module Game;function main():void{poke($C280,peek($C300));}",
      "none",
    ).reference.shared.layout.program;
    expect(returning.cycleRegions).toBeUndefined();
    expect(pathIds(returning)).toEqual(["program.entry-to-return"]);
  });

  it.each([
    [
      "an interrupt handler's address is published",
      "interrupt function handler():void{}function main():void{pokew($C2F0,word(&handler));while(true){poke($C280,1);}}",
    ],
    [
      "main's own address is published",
      "function main():void{pokew($C2F0,word(&main));while(true){poke($C280,1);}}",
    ],
  ])("should keep the entry-to-return path when %s", (_, body) => {
    const exposed = effectFixture(`module Game;${body}`, "none", false).reference.shared.layout
      .program;
    expect(exposed.cycleRegions).toBeUndefined();
  });

  it("should keep the entry-to-return path when a break can leave the endless loop", () => {
    const leaving = effectFixture(
      "module Game;function main():void{while(true){if(peek($C300)==0){break;}poke($C280,1);}}",
      "none",
    ).reference.shared.layout.program;
    expect(leaving.cycleRegions).toBeUndefined();
  });

  // Each corruption keeps every instruction's size, so later addresses stay put
  // and only the rule under test can refuse the iteration.
  it("should not price an iteration whose element pointer is overwritten before the store", () => {
    const clobbered = mapPointerBlock((instructions) => {
      const store = instructions.findIndex((i) => i.mode === "indirect-indexed-y");
      const zeroPage = Number((instructions[store]!.operand as { value: number }).value);
      const before = instructions[store - 1]!;
      expect(before.opcode === "lda" && before.mode === "immediate").toBe(true);
      // `lda #value` and `sta zp` are both two bytes.
      const overwrite = machineInstruction(cpu, "sta", "zero-page", {
        kind: "absolute",
        value: zeroPage,
      });
      return instructions.map((i, index) => (index === store - 1 ? overwrite : i));
    });
    expect(Object.values(kinds(program))).toEqual(["exact", "exact"]);
    expect(Object.values(kinds(clobbered))).toContain("unknown");
  });

  it("should not price an iteration whose store offset in Y is not a known constant", () => {
    // `ldy #0` and `ldy zp` are both two bytes.
    const unknownY = mapPointerBlock((instructions) =>
      instructions.map((i) =>
        i.opcode === "ldy" && i.mode === "immediate"
          ? machineInstruction(cpu, "ldy", "zero-page", { kind: "absolute", value: 0x10 })
          : i,
      ),
    );
    expect(Object.values(kinds(unknownY))).toContain("unknown");
  });

  it("should not price an iteration whose pointer may run past its object", () => {
    const data = program.data.map((object) =>
      object.bytes.length === 8 ? { ...object, bytes: object.bytes.slice(0, 7) } : object,
    );
    expect(Object.values(kinds({ ...program, data }))).toContain("unknown");
  });

  it("should not price an iteration whose pointer starts before its object", () => {
    // A negative offset keeps every instruction's size but aims the pointer
    // below the object, where the loop counter may live.
    const shifted = mapPointerBlock((instructions) =>
      instructions.map((i) =>
        i.mode === "immediate" && i.operand?.kind === "label"
          ? { ...i, operand: { ...i.operand, offset: -16 } }
          : i,
      ),
    );
    expect(Object.values(kinds(shifted))).toContain("unknown");
  });

  it("should report the owning function's source with the regions", () => {
    const main = input.checked.program.semantic.functions.find(
      (fn) => fn.source.start === program.cycleRegions!.site.start,
    );
    expect(main?.name ?? main?.id).toBeDefined();
    expect(program.cycleRegions!.site.sourceId).toBe("src/game.blend");
  });

  it("should publish main's source with both region costs", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "steady-sites-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src", "game.blend"), LOOP);
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "steady",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          outDir: "out",
          optimization: "none",
          boundsCheck: false,
        }),
      );
      const built = await buildProject({ project });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const costs = JSON.parse(
        await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
      ) as { entries: { kind: string; pathId?: string; sourceSites: unknown[] }[] };
      const site = program.cycleRegions!.site;
      const regions = costs.entries.filter((entry) => entry.kind === "cycles");
      expect(regions.map((entry) => entry.pathId?.split(":")[0]).sort()).toEqual([
        "steady-state.entry",
        "steady-state.iteration",
      ]);
      for (const entry of regions)
        expect(entry.sourceSites).toEqual([
          { path: site.sourceId, startByte: site.start, endByte: site.end },
        ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 60_000);

  it("should measure nothing when the anchor is missing from the build", () => {
    const anchor = program.cycleRegions!.anchor;
    const renamed = {
      ...program,
      cycleRegions: { ...program.cycleRegions!, anchor: `${anchor}.missing` },
    };
    expect(Object.values(kinds(renamed))).toEqual(["unknown", "unknown"]);
  });
});

describe("speed comparison of steady-state regions", () => {
  const vector = (iteration: number, startup: number): OptimizationCostVector => ({
    programBytes: 100,
    pathCycles: [
      { pathId: "steady-state.entry:a", cycles: { kind: "exact", value: startup } },
      { pathId: "steady-state.iteration:a", cycles: { kind: "exact", value: iteration } },
    ],
    resources: [
      { kind: "standard", id: "zeroPage", value: 0 },
      { kind: "standard", id: "residentRam", value: 0 },
      { kind: "standard", id: "hardwareStack", value: 0 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
  });

  it("should rank the regions worst first, without weighting the iteration", () => {
    // Sorted worst first, [900, 500] loses to [600, 400].
    expect(compareOptimizationCosts("speed", vector(500, 900), vector(600, 400))).toEqual({
      kind: "greater",
    });
  });

  it("should not decide on startup while the iteration is unmeasured", () => {
    const unmeasured: OptimizationCostVector = {
      ...vector(0, 100),
      pathCycles: [
        { pathId: "steady-state.entry:a", cycles: { kind: "exact", value: 100 } },
        { pathId: "steady-state.iteration:a", cycles: { kind: "unknown" } },
      ],
    };
    expect(compareOptimizationCosts("speed", unmeasured, vector(600, 400)).kind).toBe(
      "incomparable",
    );
  });
});

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveProgramPathCycles } from "../services/entry-path-cycles.js";
import { buildProject } from "../services/services.js";
import { validateSizeObservers } from "../services/size-observers.js";
import { chooseFillForm, fillExit } from "./lower-constant-fill.js";
import type { FillForm } from "./lower-constant-fill.js";

/** The stores of a run form as (operand offset, count) pairs, in emitted order. */
function runs(form: FillForm) {
  if (form.kind !== "runs") throw new Error(`Expected the run form, got ${form.kind}`);
  return form.runs.map(({ operandOffset, count }) => [operandOffset, count]);
}

describe("choosing a fill form", () => {
  it("should store a partial page first against a lowered operand, then whole pages", () => {
    const form = chooseFillForm(300, 7, true);
    expect(form).toMatchObject({ kind: "runs", firstIndex: 212, bytes: 16 });
    expect(runs(form)).toEqual([
      [-212, 44],
      [44, 256],
    ]);
    expect(fillExit(form, 7)).toMatchObject({ a: 7, y: 0 });
  });

  it("should take the page form for a long fill and keep its pointer bias", () => {
    const form = chooseFillForm(8000, 0, true);
    expect(form).toMatchObject({ kind: "pages", bias: 192, pages: 32, bytes: 24 });
    expect(fillExit(form, 0)).toMatchObject({ a: 0, y: 0 });
  });

  it("should leave out the page form when X must survive the fill", () => {
    expect(chooseFillForm(8000, 0, false).kind).toBe("runs");
  });

  it("should load the value from Y when the first index equals it", () => {
    expect(chooseFillForm(256, 0, true)).toMatchObject({
      firstIndex: 0,
      valueFromIndex: true,
      bytes: 9,
    });
  });

  it("should emit nothing for a loop that runs no trips", () => {
    const form = chooseFillForm(0, 1, true);
    expect(form.kind).toBe("empty");
    expect(fillExit(form, 1)).toMatchObject({ a: undefined, y: undefined });
  });

  it("should order every form's stores upward", () => {
    for (const count of [1, 100, 255, 256, 257, 300, 512, 8000]) {
      const form = chooseFillForm(count, 0, false);
      const offsets = runs(form).map(([offset], index) =>
        index === 0 && form.kind === "runs" ? Number(offset) + form.firstIndex : Number(offset),
      );
      for (let index = 1; index < offsets.length; index += 1)
        expect(offsets[index]).toBeGreaterThan(offsets[index - 1]!);
    }
  });
});

/** Build the candidate of one source with its fills offered and check it completely. */
function checked(source: string, boundsCheck = true) {
  const input = effectFixture(source, "size", boundsCheck, "original", undefined, false, {
    constantFills: true,
  });
  const program = input.candidate.shared.layout.program;
  const main = program.functions.find(({ sourceName }) => sourceName === "Game.main");
  return {
    fills: main?.constantFills ?? [],
    result: validateSizeObservers(input),
    cycles: deriveProgramPathCycles(program).map(({ cycles }) => cycles.kind),
  };
}

describe("fills inside other loops", () => {
  it("should fill inside an endless main loop", () => {
    const { fills, result } = checked(
      "module Game;let data:byte[300];let frame:byte;function main():void{" +
        "while(true){for(let i:word=0;i<300;i+=1){data[i]=0;}frame+=1;}}",
    );
    expect(fills).toHaveLength(1);
    expect(result.kind).toBe("complete");
  });

  it("should fill inside a counted outer loop whose counter lives in memory", () => {
    const { fills, result } = checked(
      "module Game;let data:byte[300];let total:word;function main():void{" +
        "for(let f:word=0;f<1000;f+=1){for(let i:word=0;i<300;i+=1){data[i]=0;}total+=f;}}",
    );
    expect(fills).toHaveLength(1);
    expect(result.kind).toBe("complete");
  });

  it("should refuse a fill at its store when the loop around it needs its blocks", () => {
    const { fills, result } = checked(
      "module Game;let data:byte[300];let total:byte;function main():void{" +
        "for(let f:word=0;f<4;f+=1){for(let i:word=0;i<300;i+=1){data[i]=0;}total+=1;}}",
      false,
    );
    expect(fills).toHaveLength(1);
    expect(result).toMatchObject({
      kind: "rejected",
      source: fills[0]!.store.span,
    });
  });

  it("should price a fill inside a counted outer loop", () => {
    const { fills, result, cycles } = checked(
      "module Game;let data:byte[300];let total:byte;function main():void{" +
        "for(let f:byte=0;f<100;f+=1){for(let i:word=0;i<300;i+=1){data[i]=0;}total+=f;}}",
      false,
    );
    expect(fills).toHaveLength(1);
    expect(result.kind).toBe("complete");
    expect(cycles).not.toContain("unknown");
  });

  it("should price two chained fills inside a counted outer loop", () => {
    const { fills, result, cycles } = checked(
      "module Game;let a:byte[300];let b:byte[300];function main():void{" +
        "for(let f:word=0;f<1000;f+=1){for(let i:word=0;i<300;i+=1){a[i]=1;}" +
        "for(let j:word=0;j<300;j+=1){b[j]=1;}}}",
      false,
    );
    expect(fills).toHaveLength(2);
    expect(result.kind).toBe("complete");
    expect(cycles).not.toContain("unknown");
  });
});

describe("leaving out a refused fill in a public build", () => {
  it("should build the program without the fill the outer loop check refuses", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "refused-fill-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(
        join(root, "src/game.blend"),
        "module Game;let data:byte[300];let total:byte;function main():void{" +
          "for(let f:word=0;f<4;f+=1){for(let i:word=0;i<300;i+=1){data[i]=0;}total+=1;}}",
      );
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "refused-fill",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          outDir: "out",
          optimization: "size",
          boundsCheck: false,
          divisionZeroCheck: false,
        }),
      );
      const result = await buildProject({ project });
      expect(result.kind, JSON.stringify(result.diagnostics)).toBe("success");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

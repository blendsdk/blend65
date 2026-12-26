import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "./services.js";

/** Clears a board at the start and again after every hundred steps. */
const BOARD = `module Game;
place(at: $4000) let board: byte[200];
let ticks: byte = 0;
function clear(): void {
  for (let i: byte = 0; i < 200; i += 1) { board[i] = 0; }
}
function step(): void {
  ticks = ticks + 1;
  poke($D020, ticks);
  if (ticks == 100) { clear(); }
}
function main(): void {
  clear();
  while (true) { step(); step(); }
}`;

/** Fills two tables that are longer than a page and refills them from its endless loop. */
const TABLES = `module Game;
place(at: $4000) let heights: byte[600];
place(at: $4400) let speeds: byte[300];
place(at: $C000) let ticks: byte[4];
function reset(value: byte): void {
  for (let i: word = 0; i < 600; i += 1) { heights[i] = 0; }
  for (let i: word = 0; i < 300; i += 1) { speeds[i] = 7; }
  ticks[1] = value;
}
function step(by: byte): void {
  ticks[0] = ticks[0] + by;
  if (ticks[0] > 200) { reset(by); }
}
function main(): void {
  reset(1);
  while (true) { step(ticks[1]); step(speeds[3]); }
}`;

/** Clears the same board, but returns to BASIC, so what startup saved is still needed. */
const RETURNING = BOARD.replace("while (true) { step(); step(); }", "step(); step();");

/** The selected candidate and the emitted labels of one public build. */
async function build(source: string, optimization: "size" | "speed") {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "restore-free-fill-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    const manifest = {
      schemaVersion: 1,
      name: "restore-free-fill",
      sourceRoot: "src",
      entry: "Game",
      target: "c64-pal-prg-kernal-6581",
      outDir: "out",
      optimization,
      boundsCheck: false,
      divisionZeroCheck: false,
    };
    await writeFile(project, JSON.stringify(manifest));
    const result = await buildProject({ project });
    if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
    const { directory } = result.generation;
    const costs = JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")) as {
      readonly decisions: readonly { readonly selectedCandidateId: string }[];
    };
    const labels = await readFile(join(directory, ".labels"), "utf8");
    return { selected: costs.decisions[0]!.selectedCandidateId.split(":"), labels };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("fast fills in a program that never returns", () => {
  it.each([
    ["a cleared board", BOARD, "size"],
    ["a cleared board", BOARD, "speed"],
    ["two filled tables", TABLES, "size"],
    ["two filled tables", TABLES, "speed"],
  ] as const)("should keep %s fast without a restoration", async (_name, source, mode) => {
    const { selected, labels } = await build(source, mode);
    expect(selected).toEqual(expect.arrayContaining(["dead-restore", "fill"]));
    expect(labels).not.toContain(Buffer.from("startup.restore").toString("hex"));
    expect(labels).toContain(Buffer.from("startup.entry").toString("hex"));
  });

  it.each(["size", "speed"] as const)(
    "should keep the restoration of a program that returns in %s",
    async (mode) => {
      expect(RETURNING).not.toContain("while (true)");
      const { selected, labels } = await build(RETURNING, mode);
      expect(selected).toContain("fill");
      expect(selected).not.toContain("dead-restore");
      expect(labels).toContain(Buffer.from("startup.restore").toString("hex"));
    },
  );
});

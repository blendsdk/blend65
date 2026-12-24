import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const INPUT_STORE = `module Game;
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
place(at: $4100) let witness: byte;
function main(): void {
  asm_sei();
  grid.before = $A5;
  grid.after = $5A;
  grid.cells[40] = 5;
  let row: word = peekw($C100);
  let column: byte = peek($C102);
  let index: word = row * 40 + word(column);
  grid.cells[index] = 9;
  witness = grid.cells[40];
}
`;

/** Build the real selected artifact, retaining its independently published byte and cost evidence. */
async function build(source: string, optimization: "none" | "speed") {
  return withProfileProject(source, PROFILE, async (project) => {
    const result = await buildProject({ project, optimization });
    if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
    return readProfileArtifacts(result);
  });
}

/** The one exact entry-to-return cycle count of a build's totals. */
function exactCycles(totals: unknown): number {
  const [path] = profileRecords(profileRecord(totals).pathCycles);
  const cycles = profileRecord(path!.cycles);
  expect(cycles.kind).toBe("exact");
  if (typeof cycles.value !== "number") throw new TypeError("Missing exact cycle count");
  return cycles.value;
}

it("should price the published none build in speed's frontier and publish nothing slower", async () => {
  const none = await build(INPUT_STORE, "none");
  const speed = await build(INPUT_STORE, "speed");
  expect(profileRecord(none.costs.totals).pathCycles).toEqual([
    { pathId: "program.entry-to-return", cycles: { kind: "exact", value: 1117 } },
  ]);
  const decision = profileRecords(speed.costs.decisions).find(
    (row) => row.id === "speed.whole-program",
  )!;
  // The none build stays a priced contender with exactly its published costs.
  const fallback = profileRecords(decision.candidates).find((row) =>
    String(row.id).endsWith(":none"),
  )!;
  expect(fallback.feasibility).toEqual({ kind: "feasible", vector: none.costs.totals });
  // Speed publishes the none build or a build that is no slower and no larger.
  const selected = profileRecords(decision.candidates).find(
    (row) => row.id === decision.selectedCandidateId,
  )!;
  expect(selected.feasibility).toEqual({ kind: "feasible", vector: speed.costs.totals });
  expect(exactCycles(speed.costs.totals)).toBeLessThanOrEqual(1117);
  expect(speed.prg.length).toBeLessThanOrEqual(none.prg.length);
}, 120_000);

it("should disclose distinct raw sites on every known path and group a word store's bytes", async () => {
  const source = `module Game;
function run(): void { while (true) { asm_nop(); } }
function main(): void {
  asm_sei();
  poke(peekw($C110), 9);
  pokew(peekw($C112), 258);
  run();
}`;
  const artifacts = await build(source, "none");
  const entries = profileRecords(artifacts.costs.entries);
  const assumptions = entries.filter((entry) => entry.kind === "assumption");
  expect(assumptions).toHaveLength(2);
  expect(new Set(assumptions.map((entry) => entry.id)).size).toBe(2);
  for (const [index, statement] of [
    "poke(peekw($C110), 9);",
    "pokew(peekw($C112), 258);",
  ].entries()) {
    const at = source.indexOf(statement);
    // Raw writes are intrinsic call expressions; their span excludes the statement terminator.
    const end = at + statement.length - 1;
    const matching = assumptions.filter((entry) =>
      profileRecords(entry.sourceSites).some(
        (site) => site.path === "src/game.blend" && site.startByte === at && site.endByte === end,
      ),
    );
    expect(matching, String(index)).toHaveLength(1);
    expect(matching[0]!.owner).toEqual({ kind: "function", id: "src/game.blend::Game.main" });
  }
  const cycles = entries.filter((entry) => entry.kind === "cycles");
  expect(cycles).toHaveLength(2);
  for (const entry of cycles) {
    expect(profileRecord(entry.cycles).kind).toMatch(/^(exact|range)$/u);
    expect(entry.dependencyIds).toEqual(assumptions.map((entry) => entry.id).sort());
  }
}, 120_000);

import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const PATH = "program.entry-to-return";
const MODES = ["none", "size", "balanced", "speed"] as const;

/**
 * Both callers lend their original array to the same word-counter fill.
 * The enclosing structs put real guard bytes immediately beside each array.
 * In the control, unchecked writes through a one-byte borrow reach its sibling
 * tail, not the counter; the parameter's own extent alone cannot prove that.
 * Keep this source identical to the serial runtime witness.
 */
function source(control: boolean): string {
  return `module Game;
struct Guarded { before: byte; cells: byte[2000]; after: byte; }
place(at: $4000) let placed: Guarded;
${
  control
    ? `struct Small { before: byte; cells: byte[1]; tail: byte[1999]; after: byte; }
place(at: $6000) let unrelated: Small;`
    : ""
}
function fill(cells: byte[2000], value: byte${control ? ", other: byte[1]" : ""}): void {
  for (let i: word = 0; i < 2000; i += 1) {
    cells[i] = value;
    ${control ? "other[i] = 11;" : ""}
  }
}
function main(): void {
  asm_sei();
  let local: Guarded;
  placed.before = $A5;
  placed.after = $5A;
  local.before = $A5;
  local.after = $5A;
  ${control ? "unrelated.before = $A5; unrelated.after = $5A;" : ""}
  fill(placed.cells, 7${control ? ", unrelated.cells" : ""});
  fill(local.cells, 9${control ? ", unrelated.cells" : ""});
}
`;
}

/** Reconcile the final semantic path with the selected program's cost vector. */
async function entryCycles(control: boolean, optimization: (typeof MODES)[number]) {
  return withProfileProject(source(control), PROFILE, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    expect(profileRecord(artifacts.costs.totals).programBytes).toBe(artifacts.prg.length - 2);
    const entries = profileRecords(artifacts.costs.entries).filter(
      (entry) => entry.kind === "cycles" && entry.pathId === PATH,
    );
    expect(entries).toHaveLength(1);
    const cycles = profileRecord(entries[0]!.cycles);
    expect(profileRecord(artifacts.costs.totals).pathCycles).toEqual([{ pathId: PATH, cycles }]);
    return cycles;
  });
}

/** Known endpoints must be positive integral processor-clock counts. */
function clocks(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    throw new TypeError("Expected a positive integral clock count");
  return value;
}

it.each(MODES)(
  "should publish known cycles for placed and local borrowed fills in %s",
  async (mode) => {
    const cycles = await entryCycles(false, mode);
    expect(cycles.kind, `${mode}: both 2000-trip borrowed fills have a known bound`).toMatch(
      /^(exact|range)$/u,
    );
    const minimum = clocks(cycles.kind === "exact" ? cycles.value : cycles.minimum);
    const maximum = clocks(cycles.kind === "exact" ? cycles.value : cycles.maximum);
    expect(maximum).toBeGreaterThanOrEqual(minimum);
  },
  60_000,
);

it.each(MODES)(
  "should publish an honest bound for the small unrelated borrowed-store control in %s",
  async (mode) => {
    const cycles = await entryCycles(true, mode);
    // Unknown is permitted, not required. Any published bound must also contain
    // actual execution; the serial runtime witness checks that obligation.
    if (cycles.kind === "unknown") return;
    expect(cycles.kind).toMatch(/^(exact|range)$/u);
    const minimum = clocks(cycles.kind === "exact" ? cycles.value : cycles.minimum);
    const maximum = clocks(cycles.kind === "exact" ? cycles.value : cycles.maximum);
    expect(maximum).toBeGreaterThanOrEqual(minimum);
  },
  60_000,
);

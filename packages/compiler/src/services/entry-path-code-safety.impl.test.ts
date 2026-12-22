import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { validateCostsEvidence } from "../artifacts/evidence.js";
import { isEvidenceRecord } from "../artifacts/evidence-validation.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { EntryPathAnalysis } from "./entry-path-analysis.js";
import {
  deriveCycleRegionBounds,
  deriveProgramPathCycles,
  deriveRoutePathDifferences,
} from "./entry-path-cycles.js";
import { proveRouteAdmission } from "./route-admission.js";
import { buildProject } from "./services.js";

/** An unchecked read-back index has no private-state exclusion or object envelope. */
function storedIndex(masked: boolean, work = false): MachineProgram {
  return effectFixture(
    `module Game;
place(at: $4000) let grid: byte[256];
place(at: $3000) let slot: word;
place(at: $3002) let tick: byte;
function main(): void {
  asm_sei();
  slot = peekw($C100) * 3;
  grid[slot${masked ? " & 255" : ""}] |= 1;
  while (true) { ${work ? "tick = tick + 1;" : ""} }
}`,
    "none",
    false,
  ).reference.shared.layout.program;
}

/** Select named paths without relying on their worst-first publication order. */
function paths(program: MachineProgram) {
  return new Map(
    deriveProgramPathCycles(program).map(({ pathId, cycles }) => [pathId.split(":")[0], cycles]),
  );
}

/** A placed loop in ordinary RAM or a ROM window, with no writer or counted loop. */
function fetchFixture(origin: number): MachineProgram {
  const catalogue = storedIndex(true).cycleRegions!;
  const jump = (target: string) =>
    ({
      kind: "jump",
      opcode: "jmp",
      target,
      cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
    }) as const;
  return {
    startup: {
      id: "startup",
      blocks: [
        { label: "startup-entry", origin: 0x1000, instructions: [], terminator: jump("spin") },
      ],
    },
    functions: [
      {
        id: "spin",
        blocks: [
          {
            label: "spin-entry",
            origin,
            instructions: [],
            terminator: { kind: "fallthrough", target: "anchor" },
          },
          { label: "anchor", origin, instructions: [], terminator: jump("anchor") },
        ],
      },
    ],
    data: [],
    requiredStorage: [],
    cycleRegions: {
      ...catalogue,
      anchor: "anchor",
      startupPathId: "steady-state.entry:anchor",
      iterationPathId: "steady-state.iteration:anchor",
      loops: [],
    },
  };
}

describe("cycle paths require unchanged CPU-visible code", () => {
  it.each([false, true])(
    "should refuse both regions after an unproved typed write (work=%s)",
    (work) => {
      const program = storedIndex(false, work);
      expect(program.cycleLoops).toHaveLength(0);
      expect(closedExecutionContext(program)?.codeStable).toBe(false);
      expect(cycleWriteAssumptions(program)).toEqual([]);
      expect([...paths(program).values()]).toEqual([{ kind: "unknown" }, { kind: "unknown" }]);
    },
  );

  it("should preserve the exact three-clock disjoint loop and its known startup", () => {
    const program = storedIndex(true);
    expect(closedExecutionContext(program)?.codeStable).toBe(true);
    expect(paths(program).get("steady-state.iteration")).toEqual({ kind: "exact", value: 3 });
    expect(paths(program).get("steady-state.entry")?.kind).not.toBe("unknown");
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should retain the final input check for a program with no counted loops", () => {
    const payload = { value: 7 };
    const placed = effectFixture(
      `module Game;
struct Pair { left: byte; right: byte; }
function pair(): Pair { return { left: 7, right: 9 }; }
function main(): void {
  asm_sei();
  let item: Pair = pair();
  poke($C102, item.left);
  while (true) {}
}`,
      "none",
      false,
    ).reference.shared.layout.program;
    expect(placed.cycleStorage?.resultBackings).toBeDefined();
    expect(placed.cycleLoops).toHaveLength(0);
    const program = Object.assign({ ...placed }, { payload });
    const zero = { maximum: 0, leaves: [] };
    const analysis = new EntryPathAnalysis(program, [], {
      instructions: () => {
        payload.value = 8;
        return zero;
      },
      edge: () => zero,
      control: () => zero,
      returned: () => zero,
    });
    expect(analysis.measureSteady(program.cycleRegions!.anchor)).toEqual([
      { kind: "unknown" },
      { kind: "unknown" },
    ]);
    expect(payload.value).toBe(8);
    expect(analysis.controls()).toBeUndefined();
    expect(analysis.routeRecord()).toBeUndefined();
  });

  it("should refuse a called loop overwritten at a known address, without inventing an assumption", () => {
    const program = effectFixture(
      `module Game;
place(at: $2000) function spin(): void { while (true) {} }
function main(): void { asm_sei(); poke($2000, $60); spin(); }`,
      "none",
      false,
    ).reference.shared.layout.program;
    expect(closedExecutionContext(program)?.codeStable).toBe(false);
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect([...paths(program).values()]).toEqual([{ kind: "unknown" }, { kind: "unknown" }]);
  });

  it("should require CPU fetch visibility even without any calls, returns or stores", () => {
    const visible = fetchFixture(0x2000);
    const hidden = fetchFixture(0xe000);
    expect(closedExecutionContext(hidden)?.codeStable).toBe(true);
    expect(paths(visible).get("steady-state.iteration")).toEqual({ kind: "exact", value: 3 });
    expect([...paths(hidden).values()]).toEqual([{ kind: "unknown" }, { kind: "unknown" }]);
  });

  it("should not let independent region or route pricing bypass the same code proof", () => {
    const unsafe = storedIndex(false);
    const safe = storedIndex(true);
    for (const program of [safe, unsafe]) {
      const start = program.startup.blocks[0]!.label;
      const join = program.cycleRegions!.anchor;
      const bound = deriveCycleRegionBounds(program, start, join);
      if (program === safe) expect(bound).toBeDefined();
      else expect(bound).toBeUndefined();
    }
    expect(proveRouteAdmission(unsafe, unsafe)).toBeUndefined();
    const zero = { maximum: 0, leaves: [] };
    expect(
      deriveRoutePathDifferences(unsafe, {
        instructions: () => zero,
        edge: () => zero,
        control: () => zero,
        returned: () => zero,
      }),
    ).toBeUndefined();
  });

  it("should retain the existing straight-line refusal for a known code write", () => {
    const program = effectFixture(
      `module Game;
place(at: $2000) function target(): void { poke($C100, 1); }
function main(): void { asm_sei(); poke($2000, $60); target(); }`,
      "none",
      false,
    ).reference.shared.layout.program;
    expect(new EntryPathAnalysis(program).measure()).toEqual({ kind: "unknown" });
  });
});

describe("steady path assumption dependencies", () => {
  it.each([
    ["raw", "poke(peekw($C100), 42);"],
    ["typed", "grid[peekw($C100)] = 42;"],
  ])(
    "should attach an earlier %s write's assumption to startup and iteration",
    async (_kind, store) => {
      const root = await mkdtemp(
        join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "steady-assumptions-"),
      );
      try {
        await mkdir(join(root, "src"));
        await writeFile(
          join(root, "src/game.blend"),
          `module Game;
place(at: $4000) let grid: byte[256];
function main(): void { asm_sei(); ${store} while (true) {} }`,
        );
        const project = join(root, "blend65.json");
        await writeFile(
          project,
          JSON.stringify({
            schemaVersion: 1,
            name: "steady-assumptions",
            sourceRoot: "src",
            entry: "Game",
            target: "c64-pal-prg-kernal-8580",
            outDir: "out",
            optimization: "none",
            boundsCheck: false,
          }),
        );
        const built = await buildProject({ project });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const evidence = validateCostsEvidence(
          await readFile(join(built.generation.directory, ".costs.json")),
        );
        if (evidence.kind !== "complete") throw new Error(JSON.stringify(evidence));
        const entries = evidence.value.entries;
        const assumptions = entries.filter((entry) => entry.kind === "assumption");
        expect(assumptions).toHaveLength(1);
        const cycles = entries.filter((entry) => entry.kind === "cycles");
        expect(cycles).toHaveLength(2);
        for (const path of cycles) {
          if (!isEvidenceRecord(path.cycles)) throw new TypeError("Expected cycle measurement");
          expect(path.cycles.kind).not.toBe("unknown");
          expect(path.dependencyIds).toContain(assumptions[0]!.id);
        }
        expect(
          cycles.find(
            (entry) =>
              typeof entry.pathId === "string" &&
              entry.pathId.startsWith("steady-state.iteration:"),
          )?.cycles,
        ).toEqual({ kind: "exact", value: 3 });
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );
});

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import {
  cooperativeCycleFixture,
  measureCooperativeCycles,
} from "../../test-support/cooperative-cycle-fixture.js";
import { validateCostsEvidence } from "../artifacts/evidence.js";
import { isEvidenceRecord } from "../artifacts/evidence-validation.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { C64_BASIC_FIRMWARE_ENTRY, C64_FIRMWARE_EFFECTS } from "../target/c64-firmware-effects.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { cycleWriteAddress } from "./entry-write-address.js";
import { firmwareRoutingIntact } from "./entry-firmware-routing.js";
import { deriveEntryPathCycles, deriveProgramPathCycles } from "./entry-path-cycles.js";
import { storedWriterFootprints, storedWriters } from "./entry-stored-writers.js";
import { buildProject } from "./services.js";

/** Lower real cooperative source without adding address facts to its stores. */
function placed(body: string): MachineProgram {
  return effectFixture(
    `module Game; function main(): void { ${body} while (true) {} }`,
    "none",
    false,
  ).reference.shared.layout.program;
}

/** Isolate routing from the independent banking and stack gates. */
function routing(program: MachineProgram, timing?: boolean): boolean {
  const effect = C64_FIRMWARE_EFFECTS.find(
    (effect) => effect.address === C64_BASIC_FIRMWARE_ENTRY.nmi.serviceAddress,
  )!;
  const writers = storedWriters(program, () => true)!;
  const footprints = storedWriterFootprints(program, writers, new Map(), () => true)!;
  return firmwareRoutingIntact(
    program,
    effect,
    writers,
    footprints,
    () => true,
    () => false,
    true,
    timing,
  );
}

describe("timing-only firmware routing assumptions", () => {
  it("should keep bare clocks separate from a proved cooperative setup", () => {
    const stream: MachineProgram = {
      startup: {
        id: "fixture.return",
        blocks: [
          {
            label: "fixture.return.entry",
            origin: 0x1000,
            instructions: [],
            terminator: { kind: "return", opcode: "rts" },
          },
        ],
      },
      functions: [],
      data: [],
      requiredStorage: [],
    };
    expect(deriveEntryPathCycles(stream)).toEqual({ kind: "exact", value: 6 });
    expect(deriveEntryPathCycles(cooperativeCycleFixture(stream))).toEqual({
      kind: "exact",
      value: 20,
    });
    expect(measureCooperativeCycles(stream)).toEqual({ kind: "exact", value: 6 });
    const complete = cooperativeCycleFixture(stream);
    const { storageProfileId: _profile, ...missing } = complete;
    expect(deriveEntryPathCycles(missing)).toEqual({ kind: "unknown" });
  });

  it("should admit an authenticated unbounded write only for timing", () => {
    const program = placed("poke(peekw($C110),42);");
    const writers = storedWriters(program, () => true)!;
    expect(
      writers.some(
        ({ instruction }) => cycleWriteAddress(program, instruction).kind === "unbounded",
      ),
    ).toBe(true);
    expect(routing(program, true)).toBe(true);
    expect(routing(program)).toBe(false);
    expect(deriveProgramPathCycles(program).every(({ cycles }) => cycles.kind !== "unknown")).toBe(
      true,
    );
  });

  it.each(["poke($8004,0);", "poke($8004 + word(peek($C100) & 1),0);"])(
    "should retain known and bounded routing obligations for %s",
    (body) => {
      const program = placed(body);
      expect(
        storedWriters(program, () => true)!.some(({ instruction }) => {
          const address = cycleWriteAddress(program, instruction);
          return (
            (instruction.operand?.kind === "absolute" &&
              instruction.mode === "absolute" &&
              instruction.operand.value === 0x8004) ||
            (address.kind === "bounded" &&
              address.ranges.some(({ start, end }) => start <= 0x8004 && end >= 0x8004))
          );
        }),
      ).toBe(true);
      expect(routing(program, true)).toBe(false);
      expect(
        deriveProgramPathCycles(program).every(({ cycles }) => cycles.kind === "unknown"),
      ).toBe(true);
    },
  );

  it("should never turn an unknown address into a routing assumption", () => {
    const original = placed("");
    const unknown = machineInstruction(NMOS_6510, "sta", "indirect-indexed-y", {
      kind: "absolute",
      value: 0x90,
    });
    const program = {
      ...original,
      functions: [
        ...original.functions,
        {
          id: "fixture.unknown-writer",
          blocks: [
            {
              label: "fixture.unknown-writer.entry",
              origin: 0xc800,
              instructions: [unknown],
              terminator: { kind: "return" as const },
            },
          ],
        },
      ],
    };
    expect(cycleWriteAddress(program, unknown).kind).toBe("unknown");
    expect(routing(program, true)).toBe(false);
    expect(deriveProgramPathCycles(program).every(({ cycles }) => cycles.kind === "unknown")).toBe(
      true,
    );
  });

  it.each([
    ["raw", "poke(peekw($C110),42);"],
    ["typed", "grid[peekw($C110)]=42;"],
  ])("should publish the %s routing assumption on every known path", async (_kind, store) => {
    const scratch = process.env.CODEOPS_TMPDIR;
    if (!scratch) throw new Error("This public-build fixture requires owned runtime scratch");
    const root = await mkdtemp(join(scratch, "routing-assumptions-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(
        join(root, "src/game.blend"),
        `module Game; place(at:$4000) let grid:byte[256];
        function main():void { ${store} while(true){} }`,
      );
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "routing-assumptions",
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
      const costs = validateCostsEvidence(
        await readFile(join(built.generation.directory, ".costs.json")),
      );
      if (costs.kind !== "complete") throw new Error(JSON.stringify(costs));
      const assumptions = costs.value.entries.filter(({ kind }) => kind === "assumption");
      expect(assumptions).toHaveLength(1);
      expect(assumptions[0]!.id).toMatch(/^assumption:unbounded-write:/u);
      const paths = costs.value.entries.filter(({ kind }) => kind === "cycles");
      expect(paths).toHaveLength(2);
      for (const path of paths) {
        if (!isEvidenceRecord(path.cycles)) throw new Error("Missing path measurement");
        expect(path.cycles.kind).not.toBe("unknown");
        expect(path.dependencyIds).toContain(assumptions[0]!.id);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

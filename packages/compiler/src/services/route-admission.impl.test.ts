import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { layoutC64Program } from "../layout/c64-layout.js";
import { selectTargetProfile } from "../target/profile.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { proveRouteAdmission } from "./route-admission.js";

/** Real independently closed lowering; no fabricated storage or source authority. */
function placed(body: string, declarations = ""): MachineProgram {
  return effectFixture(
    `module Game;
${declarations}
function main(): void { asm_sei(); ${body} }`,
    "none",
    false,
    "original",
  ).candidate.shared.layout.program;
}

/** Re-run real placement after changing bytes or an object's physical address. */
function replaceLayout(program: MachineProgram): MachineProgram {
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing test target");
  const layout = layoutC64Program({
    program,
    certificate: program.cycleStorage!,
    profile: selected.profile,
  });
  if (layout.kind !== "complete") throw new Error("Expected final fixture layout");
  return layout.program;
}

describe("final-layout route correspondence", () => {
  it("should match direct lowering's ordinary domain to an annotated optimized body", () => {
    const source = `module Game;
let count: byte = 0;
let answer: byte = 0;
function main(): void { answer = count; }`;
    const direct = effectFixture(source, "none", false).candidate.shared.layout.program;
    const closed = effectFixture(source, "size", false, "original").candidate.shared.layout.program;
    expect(direct.functions[0]!.executionContext).toBeUndefined();
    expect(closed.functions[0]!.executionContext).toMatchObject({ domain: "main", irq: 0, nmi: 0 });
    expect(proveRouteAdmission(direct, closed)?.paths[0]?.maxDelta).toBeLessThanOrEqual(0);
  });

  it("should prove zero differences for an unchanged real construction", () => {
    const program = placed("poke($C200, peek($C100));");
    const proof = proveRouteAdmission(program, program);
    expect(proof?.paths).toHaveLength(1);
    expect(proof?.paths[0]).toMatchObject({
      pathId: "program.entry-to-return",
      maxDelta: 0,
    });
    expect(proof?.paths[0]?.leaves.length).toBeGreaterThan(0);
  });

  it("should price a deleted exact instruction without changing source boundaries", () => {
    const program = placed("asm_nop(); poke($C200, 7);");
    let removed = 0;
    const changed: MachineProgram = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.filter((instruction) => {
            if (instruction.opcode !== "nop") return true;
            removed++;
            return false;
          }),
        })),
      })),
    };
    expect(removed).toBe(1);
    expect(proveRouteAdmission(program, replaceLayout(changed))?.paths[0]?.maxDelta).toBe(-2);
  });

  it("should refuse missing correspondence even when observer associations remain", () => {
    const program = placed("poke($C200, peek($C100));");
    expect(
      program.functions.some(
        (fn) => (fn.cycleBlocks?.length ?? 0) > 0 && (fn.observerBlocks?.length ?? 0) > 0,
      ),
    ).toBe(true);
    const changed: MachineProgram = {
      ...program,
      functions: program.functions.map((fn) => {
        const { cycleBlocks: _costing, ...body } = fn;
        return body;
      }),
    };
    expect(proveRouteAdmission(program, changed)).toBeUndefined();
  });

  it("should refuse a moved indexed table whose data-dependent penalty can increase", () => {
    const lowered = placed(
      "result = table[peek($C100) & 7];",
      `
let table: byte[8] = [1, 2, 3, 4, 5, 6, 7, 8];
place(at: $4000) let result: byte;`,
    );
    const table = lowered.data.find((data) => data.sourceName === "Game.table");
    const result = lowered.data.find((data) => data.sourceName === "Game.result");
    expect(table).toBeDefined();
    expect(result).toBeDefined();
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing fixture CPU");
    const cpu = selected.profile.cpu;
    expect(lowered.functions).toHaveLength(1);
    expect(lowered.functions[0]!.blocks).toHaveLength(1);
    // Install a real official indexed-load construction. Ordinary direct
    // lowering currently chooses a pointer with Y=0, whose table relocation
    // would not discriminate this page-penalty guard.
    const indexed = {
      ...lowered,
      functions: lowered.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: [
            machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 1 }),
            machineInstruction(cpu, "and", "immediate", { kind: "immediate", value: 7 }),
            machineInstruction(cpu, "tax", "implied", null),
            machineInstruction(cpu, "lda", "absolute-x", { kind: "label", label: table!.id }),
            machineInstruction(cpu, "sta", "absolute", { kind: "label", label: result!.id }),
          ],
        })),
      })),
    };
    const relocate = (address: number): MachineProgram =>
      replaceLayout({
        ...indexed,
        data: indexed.data.map((data) =>
          data.id !== table!.id
            ? data
            : {
                ...data,
                placement: { at: address, align: 1, noCross: null, region: null },
              },
        ),
      });
    const baseline = relocate(0x30fc);
    expect(baseline.cycleData?.find(([id]) => id === table!.id)?.[1]).toBe(0x30fc);
    const moved = relocate(0x30ff);
    expect(moved.cycleData?.find(([id]) => id === table!.id)?.[1]).toBe(0x30ff);
    // X=1 takes four clocks at $30FC and five at $30FF. Both nominal
    // instruction intervals remain [4,5], so interval equality is not a tie.
    expect((0x30fc + 1) >> 8 === 0x30fc >> 8).toBe(true);
    expect((0x30ff + 1) >> 8 === 0x30ff >> 8).toBe(false);
    expect(proveRouteAdmission(baseline, relocate(0x30fc))?.paths[0]?.maxDelta).toBe(0);
    expect(proveRouteAdmission(baseline, moved)).toBeUndefined();
    const changedIndex = replaceLayout({
      ...baseline,
      functions: baseline.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((instruction, index) =>
            index === 0
              ? machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 7 })
              : instruction,
          ),
        })),
      })),
    });
    expect(proveRouteAdmission(baseline, changedIndex)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { interruptPublicationWrites } from "../machine/interrupt-publication-proofs.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";

/** A valid raw installer whose handler consumes CIA1 through its typed ownership operation. */
const RAW_IRQ_SOURCE = `module Game;
import { setRawIRQ } from c64.system;
import { readAndClearPendingSources } from c64.cia1;
interrupt function handler(): void { poke($C201, readAndClearPendingSources()); poke($D019, 1); }
function main(): void { setRawIRQ(&handler); while (true) {} }`;

/** Lower the real takeover constructor and its own raw default handlers. */
function placed(body = ""): MachineProgram {
  return effectFixture(
    `module Game; function main(): void { ${body} while (true) {} }`,
    "none",
    false,
    undefined,
    "c64-pal-prg-takeover-6581",
  ).reference.shared.layout.program;
}

/** Change final instructions without acquiring fresh producer authority. */
function changeStartup(
  program: MachineProgram,
  change: (step: MachineInstruction) => MachineInstruction,
): MachineProgram {
  return {
    ...program,
    startup: {
      ...program.startup,
      blocks: program.startup.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map(change),
      })),
    },
  };
}

/** Inject a final physical writer without weakening the takeover frontend's source guard. */
function physicalWrite(address: number, value: string): MachineProgram {
  const original = placed(`poke($C200, ${value});`);
  return {
    ...original,
    functions: original.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((step) =>
          step.opcode === "sta" &&
          step.operand?.kind === "absolute" &&
          step.operand.value === 0xc200
            ? { ...step, operand: { kind: "absolute" as const, value: address } }
            : step,
        ),
      })),
    })),
  };
}

describe("takeover vector and mapping premises for timing", () => {
  it.each([
    [3, ""],
    [9, "poke($D020, 0);"],
  ] as const)("should retain the original exact 107/%i bounds for %s", (iteration, body) => {
    const source = `module Game; function main(): void { while (true) { ${body} } }`;
    const program = effectFixture(source, "none", false, undefined, "c64-pal-prg-takeover-6581")
      .reference.shared.layout.program;
    expect(deriveProgramPathCycles(program).map(({ cycles }) => cycles)).toEqual([
      { kind: "exact", value: 107 },
      { kind: "exact", value: iteration },
    ]);
  });

  it.each([0xfffa, 0xfffb, 0xfffc, 0xfffd, 0xfffe, 0xffff])(
    "should refuse any other hardware-vector writer at %i",
    (address) => {
      const program = physicalWrite(address, "0");
      expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
      expect(
        deriveProgramPathCycles(program).every(({ cycles }) => cycles.kind === "unknown"),
      ).toBe(true);
    },
  );

  it.each([
    [1, "$37"],
    [1, "peek($C201)"],
    [0, "0"],
  ] as const)("should refuse unavailable RAM-vector pins at %i with %s", (address, value) => {
    const program = physicalWrite(address, value);
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
    expect(deriveProgramPathCycles(program).every(({ cycles }) => cycles.kind === "unknown")).toBe(
      true,
    );
  });

  it.each([
    "changed destination",
    "changed target",
    "changed target offset",
    "copied recipe",
  ] as const)("should refuse a startup publication with a %s", (fault) => {
    const original = placed();
    const publications = interruptPublicationWrites(original, () => true);
    expect(publications.instructions.size).toBeGreaterThanOrEqual(8);
    const copied = new Map<readonly MachineInstruction[], readonly MachineInstruction[]>();
    const program = changeStartup(original, (step) => {
      if (!step.interruptPublication) return step;
      if (fault === "copied recipe") {
        let recipe = copied.get(step.interruptPublication);
        if (!recipe) {
          recipe = [...step.interruptPublication];
          copied.set(step.interruptPublication, recipe);
        }
        return { ...step, interruptPublication: recipe };
      }
      if (
        fault === "changed destination" &&
        step.opcode === "sta" &&
        step.operand?.kind === "absolute" &&
        step.operand.value === 0xfffb
      )
        return { ...step, operand: { kind: "absolute", value: 0xfffa } };
      if (
        fault === "changed target" &&
        step.operand?.kind === "label" &&
        step.operand.addressByte === "high"
      )
        return { ...step, operand: { ...step.operand, label: "missing-entry" } };
      if (
        fault === "changed target offset" &&
        step.operand?.kind === "label" &&
        step.operand.addressByte === "low"
      )
        return { ...step, operand: { ...step.operand, offset: 1 } };
      return step;
    });
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
  });

  it("should require the startup vector's target function in the final program", () => {
    const original = placed();
    const program = {
      ...original,
      functions: original.functions.filter((fn) => fn.id !== "startup.rawNmiDefault.fn"),
    };
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
  });

  it("should refuse a vector pair moved after RAM-vector activation", () => {
    const original = placed();
    const first = original.startup.blocks[0]!;
    const at = first.instructions.findIndex((step) => step.interruptPublication !== undefined);
    expect(at).toBeGreaterThanOrEqual(0);
    const steps = [...first.instructions];
    const pair = steps.splice(at, 4);
    steps.push(...pair);
    const program = {
      ...original,
      startup: {
        ...original.startup,
        blocks: [{ ...first, instructions: steps }, ...original.startup.blocks.slice(1)],
      },
    };
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
  });

  it("should not let one startup writer identity authorize another physical occurrence", () => {
    const original = placed();
    const writer = original.startup.blocks[0]!.instructions.find(
      (step) => step.interruptPublication !== undefined && step.opcode === "sta",
    )!;
    const program = {
      ...original,
      functions: original.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block, index) => ({
          ...block,
          instructions: index === 0 ? [writer, ...block.instructions] : block.instructions,
        })),
      })),
    };
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
  });

  it("should preserve a raw IRQ transaction authenticated by the existing typed recipe", () => {
    const program = effectFixture(
      RAW_IRQ_SOURCE,
      "none",
      false,
      undefined,
      "c64-pal-prg-takeover-6581",
    ).reference.shared.layout.program;
    const publications = interruptPublicationWrites(program, () => true);
    expect([...publications.instructions].some((step) => step.source !== null)).toBe(true);
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(true);
    // This checks the existing publication recipe, not a separate whole-program
    // path-shape or interrupt-cost proof for the installer and handler.
  });

  it("should not leak typed publications without their links when the allowance runs out", () => {
    const program = effectFixture(
      RAW_IRQ_SOURCE,
      "none",
      false,
      undefined,
      "c64-pal-prg-takeover-6581",
    ).reference.shared.layout.program;
    let work = 0;
    interruptPublicationWrites(program, (amount) => {
      work += amount;
      return true;
    });
    for (let limit = 0; limit < work; limit++) {
      let spent = 0;
      const partial = interruptPublicationWrites(program, (amount) => {
        spent += amount;
        return spent <= limit;
      });
      expect([...partial.instructions].some((step) => step.source !== null)).toBe(false);
    }
  });
});

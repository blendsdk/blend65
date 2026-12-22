import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { interruptPublicationWrites } from "../machine/interrupt-publication-proofs.js";

const NMI = `module Game;
import { setNMI, restoreNMI } from c64.system;
interrupt function handler(): void { poke($C200, 1); }
function main(): void { setNMI(&handler); asm_nop(); restoreNMI(); }`;

/** Lower the real source through storage binding and final placement. */
function placed(body: string, declarations = "") {
  return effectFixture(
    `module Game;
${declarations}
function main(): void { ${body} while (true) {} }`,
    "none",
    false,
  ).reference.shared.layout.program;
}

describe("interrupt routes preserve priced code", () => {
  it("should withdraw jump-only timing after an unproved NMI vector replacement", () => {
    const program = placed("asm_sei(); pokew($0318, $C200);");
    expect(closedExecutionContext(program)?.interruptsClosed).toBe(false);
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect(deriveProgramPathCycles(program).map(({ cycles }) => cycles)).toEqual([
      { kind: "unknown" },
      { kind: "unknown" },
    ]);
  });

  it("should retain the default firmware route without assuming SEI blocks NMI", () => {
    const program = placed("asm_cli();");
    expect(
      deriveProgramPathCycles(program).find(({ pathId }) =>
        pathId.startsWith("steady-state.iteration:"),
      )?.cycles,
    ).toEqual({ kind: "exact", value: 3 });
  });

  it("should retain a proper generated NMI route and its balanced restoration", () => {
    const program = effectFixture(NMI, "none", false).reference.shared.layout.program;
    expect(program.cycleSource?.interruptRoutes).toHaveLength(1);
    // This older flag protects arbitrary carried data, not only encoded code.
    expect(closedExecutionContext(program)?.interruptsClosed).toBe(false);
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(true);
    const cycles = deriveProgramPathCycles(program);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]!.pathId).toBe("program.entry-to-return");
    expect(cycles[0]!.cycles.kind).not.toBe("unknown");
  });

  it("should retain a generated raster IRQ route rather than rejecting all interrupt roots", () => {
    const program = effectFixture(
      NMI.replaceAll("setNMI", "setIRQ")
        .replaceAll("restoreNMI", "restoreIRQ")
        .replace("poke($C200, 1);", "poke($D019, 1);"),
      "none",
      false,
    ).reference.shared.layout.program;
    expect(program.cycleSource?.interruptRoutes).toHaveLength(1);
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(true);
    expect(deriveProgramPathCycles(program)[0]!.cycles.kind).not.toBe("unknown");
  });

  it.each(["changed destination", "copied recipe"] as const)(
    "should reject a generated vector transaction with a %s",
    (change) => {
      const original = effectFixture(NMI, "none", false).reference.shared.layout.program;
      const program: MachineProgram = {
        ...original,
        functions: original.functions.map((fn) => ({
          ...fn,
          blocks: fn.blocks.map((block) => ({
            ...block,
            instructions: block.instructions.map((step) =>
              !step.interruptPublication
                ? step
                : change === "copied recipe"
                  ? { ...step, interruptPublication: [...step.interruptPublication] }
                  : step.opcode === "sta" &&
                      step.operand?.kind === "absolute" &&
                      step.operand.value === 0x0319
                    ? { ...step, operand: { kind: "absolute" as const, value: 0x0318 } }
                    : step,
            ),
          })),
        })),
      };
      expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
      expect(deriveProgramPathCycles(program)[0]!.cycles).toEqual({ kind: "unknown" });
    },
  );

  it("should protect the generated route's saved predecessor link against other writes", () => {
    const original = effectFixture(NMI, "none", false).reference.shared.layout.program;
    const link = interruptPublicationWrites(original, () => true).links[0];
    expect(link).toBeDefined();
    if (!link) throw new Error("Expected actual predecessor home");
    const program = effectFixture(
      NMI.replace("asm_nop();", `poke($${link.start.toString(16)}, 0);`),
      "none",
      false,
    ).reference.shared.layout.program;
    // Code-size changes can move RAM homes. Keep the actual known write on the
    // same physical link when checking the final placed representation.
    const currentLink = interruptPublicationWrites(program, () => true).links[0]!;
    const changed: MachineProgram = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((step) =>
            step.opcode === "sta" &&
            !step.interruptPublication &&
            step.operand?.kind === "absolute" &&
            step.operand.value === link.start
              ? { ...step, operand: { kind: "absolute" as const, value: currentLink.start } }
              : step,
          ),
        })),
      })),
    };
    expect(closedExecutionContext(changed)?.interruptCodeStable).toBe(false);
    expect(deriveProgramPathCycles(changed)[0]!.cycles).toEqual({ kind: "unknown" });
  });
});

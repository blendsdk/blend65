import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { machineInstruction } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { loopMemoryMapping } from "./entry-loop-environment.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";

/** Lower a real takeover entry whose application never reaches return restoration. */
function placed(body = ""): MachineProgram {
  return effectFixture(
    `module Game; function main(): void { ${body} while (true) {} }`,
    "none",
    false,
    undefined,
    "c64-pal-prg-takeover-6581",
  ).reference.shared.layout.program;
}

/** Add actual initialized bytes at the RAM locations the stock NMI route compares. */
function withData(program: MachineProgram, bytes: readonly number[]): MachineProgram {
  const image = {
    ...program.data[0]!,
    id: "fixture.window-data",
    kind: "immutable" as const,
    bytes,
  };
  return {
    ...program,
    data: [...program.data, image],
    cycleData: [...program.cycleData!, [image.id, 0x8004]],
  };
}

/** Place unreachable but loaded instructions over all five marker positions. */
function withCode(program: MachineProgram, signature: boolean): MachineProgram {
  const instructions = signature
    ? [
        machineInstruction(NMOS_6510, "lda", "absolute", { kind: "absolute", value: 0xc2c3 }),
        machineInstruction(NMOS_6510, "cmp", "absolute", { kind: "absolute", value: 0x3038 }),
      ]
    : Array.from({ length: 6 }, () => machineInstruction(NMOS_6510, "nop", "implied", null));
  return {
    ...program,
    functions: [
      ...program.functions,
      {
        id: "fixture.window-code",
        blocks: [
          {
            label: "fixture.window-code.entry",
            origin: 0x8003,
            instructions,
            terminator: {
              kind: "return",
              opcode: "rts",
              cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
            },
          },
        ],
      },
    ],
  };
}

describe("stock firmware before takeover RAM-vector activation", () => {
  it.each(["data", "code"] as const)("should refuse the loaded signature in %s", (kind) => {
    const original = placed();
    const program =
      kind === "data"
        ? withData(original, [0xc3, 0xc2, 0xcd, 0x38, 0x30])
        : withCode(original, true);
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
    expect(deriveProgramPathCycles(program).map(({ cycles }) => cycles)).toEqual([
      { kind: "unknown" },
      { kind: "unknown" },
    ]);
  });

  it.each(["data", "code"] as const)("should retain exact 107/3 for ordinary loaded %s", (kind) => {
    const original = placed();
    const program =
      kind === "data" ? withData(original, [0xc3, 0xc2, 0, 0x38, 0x30]) : withCode(original, false);
    expect(deriveProgramPathCycles(program).map(({ cycles }) => cycles)).toEqual([
      { kind: "exact", value: 107 },
      { kind: "exact", value: 3 },
    ]);
  });

  it("should leave an application signature writer unrestricted after takeover", () => {
    const program = placed(
      "poke($8004, $C3); poke($8005, $C2); poke($8006, $CD); poke($8007, $38); poke($8008, $30);",
    );
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(true);
    expect(deriveProgramPathCycles(program).every(({ cycles }) => cycles.kind !== "unknown")).toBe(
      true,
    );
  });

  it("should reject a startup signature writer before the activating port instruction", () => {
    const original = placed();
    const first = original.startup.blocks[0]!;
    const writer = first.instructions.find(
      (step) => step.opcode === "stx" && step.mode !== "implied",
    )!;
    const program = {
      ...original,
      startup: {
        ...original.startup,
        blocks: [
          {
            ...first,
            instructions: first.instructions.map((step) =>
              step !== writer
                ? step
                : {
                    ...step,
                    mode: "absolute" as const,
                    operand: { kind: "absolute" as const, value: 0x8004 },
                  },
            ),
          },
          ...original.startup.blocks.slice(1),
        ],
      },
    };
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
  });

  it("should identify the exact instruction after which HIRAM is proved driven low", () => {
    const program = placed();
    let activation: MachineInstruction | undefined;
    let index: number | undefined;
    expect(
      loopMemoryMapping(
        program,
        new Set(),
        () => true,
        undefined,
        undefined,
        2,
        (instruction, at) => {
          activation = instruction;
          index = at;
        },
      ),
    ).toBe(0);
    expect(activation).toMatchObject({
      opcode: "sta",
      operand: { kind: "absolute", value: 0 },
    });
    expect(program.startup.blocks[0]!.instructions[index!]).toBe(activation);
  });
});

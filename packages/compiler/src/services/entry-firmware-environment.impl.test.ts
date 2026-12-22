import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { machineInstruction } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { loopMemoryMapping } from "./entry-loop-environment.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";

/** Lower real cooperative source, retaining the final storage and code placement. */
function placed(body = ""): MachineProgram {
  return effectFixture(
    `module Game; function main(): void { ${body} while (true) {} }`,
    "none",
    false,
  ).reference.shared.layout.program;
}

/** Add bytes to the loaded image, without inventing a source writer. */
function loadedData(program: MachineProgram, bytes: readonly number[]): MachineProgram {
  const image = {
    ...program.data[0]!,
    id: "fixture.signature-data",
    kind: "immutable" as const,
    bytes,
  };
  return {
    ...program,
    data: [...program.data, image],
    cycleData: [...program.cycleData!, [image.id, 0x8004]],
  };
}

/** Place actual legal instructions across the signature, including the terminal opcode. */
function loadedCode(program: MachineProgram, signature: boolean): MachineProgram {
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
        id: "fixture.loaded-code",
        blocks: [
          {
            label: "fixture.loaded-code.entry",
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

/** Both interrupt closure paths must refuse; the general closure cannot bypass the code gate. */
function expectUnknown(program: MachineProgram): void {
  const context = closedExecutionContext(program);
  expect(context?.interruptsClosed).toBe(false);
  expect(context?.interruptCodeStable).toBe(false);
  expect(deriveProgramPathCycles(program).map(({ cycles }) => cycles)).toEqual([
    { kind: "unknown" },
    { kind: "unknown" },
  ]);
}

describe("cooperative firmware premises for timing", () => {
  it("should preserve the default firmware route", () => {
    expect(deriveProgramPathCycles(placed())[1]!.cycles).toEqual({ kind: "exact", value: 3 });
  });

  it("should prove HIRAM alone across changes to the other banking pins", () => {
    const program = placed("poke($01, $37); poke($01, $36); poke($01, $37);");
    expect(loopMemoryMapping(program, new Set(), () => true)).toBeUndefined();
    expect(loopMemoryMapping(program, new Set(), () => true, undefined, undefined, 2)).toBe(2);
    expect(deriveProgramPathCycles(program)[1]!.cycles).toEqual({ kind: "exact", value: 3 });
  });

  it.each([0, 8, 2.5])("should refuse the invalid pin mask %s", (mask) => {
    expect(
      loopMemoryMapping(placed(), new Set(), () => true, undefined, undefined, mask),
    ).toBeUndefined();
  });

  it.each(["asm_sei(); poke($01, $35);", "poke($01, peek($C200));", "poke($00, 0);"])(
    "should withdraw both closures for unavailable KERNAL pins: %s",
    (body) => expectUnknown(placed(body)),
  );

  it("should withdraw both closures for a runtime-created signature", () => {
    expectUnknown(
      placed(`asm_sei();
      poke($8004, $C3); poke($8005, $C2); poke($8006, $CD);
      poke($8007, $38); poke($8008, $30);`),
    );
  });

  it.each([0x8004, 0x8008])(
    "should refuse even one runtime signature-byte writer at %i",
    (address) => {
      expectUnknown(placed(`asm_sei(); poke($${address.toString(16)}, 0);`));
    },
  );

  it("should refuse the exact signature in loaded data", () => {
    expectUnknown(loadedData(placed("asm_sei();"), [0xc3, 0xc2, 0xcd, 0x38, 0x30]));
  });

  it("should retain data crossing the signature when an actual byte disproves it", () => {
    const program = loadedData(placed("asm_sei();"), [0xc3, 0xc2, 0x00, 0x38, 0x30]);
    expect(deriveProgramPathCycles(program)[1]!.cycles).toEqual({ kind: "exact", value: 3 });
  });

  it("should retain code crossing the signature when an opcode disproves it", () => {
    expect(deriveProgramPathCycles(loadedCode(placed("asm_sei();"), false))[1]!.cycles).toEqual({
      kind: "exact",
      value: 3,
    });
  });

  it("should refuse loaded code whose opcodes cannot exclude the complete signature", () => {
    expectUnknown(loadedCode(placed("asm_sei();"), true));
  });

  it("should refuse missing stock-arrival facts instead of assuming no firmware can arrive", () => {
    const program = placed();
    const { stockFirmware: _arrivals, ...proof } = program.cycleSource!.interruptContextAnalysis!;
    expectUnknown({
      ...program,
      cycleSource: { ...program.cycleSource!, interruptContextAnalysis: proof },
    });
  });

  it("should apply KERNAL visibility to a generated NMI route as well", () => {
    const program = effectFixture(
      `module Game;
      import { setNMI } from c64.system;
      interrupt function handler(): void { poke($C200, 1); }
      function main(): void { setNMI(&handler); poke($01, $35); while (true) {} }`,
      "none",
      false,
    ).reference.shared.layout.program;
    expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
    expect(deriveProgramPathCycles(program).every(({ cycles }) => cycles.kind === "unknown")).toBe(
      true,
    );
  });
});

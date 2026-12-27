import { describe, expect, it } from "vitest";
import { machineInstruction } from "./lower-control.js";
import { instructionAccessEnvelope } from "./nmos6510-access.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import type { MachineOperand } from "./machine-types.js";

const alu =
  "immediate zero-page zero-page-x absolute absolute-x absolute-y indexed-indirect-x indirect-indexed-y";
const indexX = "immediate zero-page zero-page-y absolute absolute-y";
const indexY = "immediate zero-page zero-page-x absolute absolute-x";
const shifts = "accumulator zero-page zero-page-x absolute absolute-x";
const updates = "zero-page zero-page-x absolute absolute-x";
const stores =
  "zero-page zero-page-x absolute absolute-x absolute-y indexed-indirect-x indirect-indexed-y";

/**
 * Hand-written NMOS 6502 data/flag table, independent of the compiler opcode grid.
 * Columns: opcode, forms, input registers, output registers, input N/Z, output N/Z,
 * effective memory accesses. RMW keeps both writes. Calls, raw transfers and status
 * restoration are barriers, tested separately rather than inferred as data operations.
 */
const TABLE = [
  ["lda", alu, "", "a", "", "nz", "r"],
  ["ldx", indexX, "", "x", "", "nz", "r"],
  ["ldy", indexY, "", "y", "", "nz", "r"],
  ["sta", stores, "a", "", "", "", "w"],
  ["stx", "zero-page zero-page-y absolute", "x", "", "", "", "w"],
  ["sty", "zero-page zero-page-x absolute", "y", "", "", "", "w"],
  ["adc", alu, "a", "a", "", "nz", "r"],
  ["sbc", alu, "a", "a", "", "nz", "r"],
  ["and", alu, "a", "a", "", "nz", "r"],
  ["ora", alu, "a", "a", "", "nz", "r"],
  ["eor", alu, "a", "a", "", "nz", "r"],
  ["cmp", alu, "a", "", "", "nz", "r"],
  ["cpx", "immediate zero-page absolute", "x", "", "", "nz", "r"],
  ["cpy", "immediate zero-page absolute", "y", "", "", "nz", "r"],
  ["bit", "zero-page absolute", "a", "", "", "nz", "r"],
  ["asl", shifts, "a", "a", "", "nz", "rww"],
  ["lsr", shifts, "a", "a", "", "nz", "rww"],
  ["rol", shifts, "a", "a", "", "nz", "rww"],
  ["ror", shifts, "a", "a", "", "nz", "rww"],
  ["inc", updates, "", "", "", "nz", "rww"],
  ["dec", updates, "", "", "", "nz", "rww"],
  ["tax", "implied", "a", "x", "", "nz", ""],
  ["tay", "implied", "a", "y", "", "nz", ""],
  ["txa", "implied", "x", "a", "", "nz", ""],
  ["tya", "implied", "y", "a", "", "nz", ""],
  ["tsx", "implied", "s", "x", "", "nz", ""],
  ["txs", "implied", "x", "s", "", "", ""],
  ["inx", "implied", "x", "x", "", "nz", ""],
  ["iny", "implied", "y", "y", "", "nz", ""],
  ["dex", "implied", "x", "x", "", "nz", ""],
  ["dey", "implied", "y", "y", "", "nz", ""],
  ["clc", "implied", "", "", "", "", ""],
  ["cld", "implied", "", "", "", "", ""],
  ["cli", "implied", "", "", "", "", ""],
  ["clv", "implied", "", "", "", "", ""],
  ["sec", "implied", "", "", "", "", ""],
  ["sed", "implied", "", "", "", "", ""],
  ["sei", "implied", "", "", "", "", ""],
  ["nop", "implied", "", "", "", "", ""],
  ["pha", "implied", "as", "s", "", "", "?"],
  ["php", "implied", "s", "s", "nz", "", "?"],
  ["pla", "implied", "s", "as", "", "nz", "?"],
  ["beq", "relative", "", "", "z", "", "?"],
  ["bne", "relative", "", "", "z", "", "?"],
  ["bmi", "relative", "", "", "n", "", "?"],
  ["bpl", "relative", "", "", "n", "", "?"],
  ["bcc", "relative", "", "", "", "", "?"],
  ["bcs", "relative", "", "", "", "", "?"],
  ["bvc", "relative", "", "", "", "", "?"],
  ["bvs", "relative", "", "", "", "", "?"],
] as const;

const cases = TABLE.flatMap(([opcode, modes, inputs, outputs, readsNz, writesNz, accesses]) =>
  modes.split(" ").map((mode) => ({ opcode, mode, inputs, outputs, readsNz, writesNz, accesses })),
);
const sorted = (values: readonly string[]) => [...values].sort();

describe("known-value instruction assumptions against a hand-written 6502 table", () => {
  it.each(cases)(
    "should preserve the independent effects of $opcode/$mode",
    ({ opcode, mode, inputs, outputs, readsNz, writesNz, accesses }) => {
      const operand: MachineOperand | null =
        mode === "implied" || mode === "accumulator"
          ? null
          : mode === "immediate"
            ? { kind: "immediate", value: 7 }
            : {
                kind: "absolute",
                value: mode.includes("zero-page") || mode.includes("indirect") ? 0x40 : 0x2400,
              };
      const instruction = machineInstruction(NMOS_6510, opcode, mode, operand);
      const memoryShift = ["asl", "lsr", "rol", "ror"].includes(opcode) && mode !== "accumulator";
      const used = new Set((memoryShift ? "" : inputs).split(""));
      if (["zero-page-x", "absolute-x", "indexed-indirect-x"].includes(mode)) used.add("x");
      if (["zero-page-y", "absolute-y", "indirect-indexed-y"].includes(mode)) used.add("y");
      expect(sorted(instruction.uses.registers)).toEqual(sorted([...used]));
      expect(sorted(instruction.defines.registers)).toEqual(
        sorted((memoryShift ? "" : outputs).split("")),
      );
      expect(sorted(instruction.uses.flags.filter((flag) => flag === "n" || flag === "z"))).toEqual(
        sorted(readsNz.split("")),
      );
      expect(
        sorted(instruction.defines.flags.filter((flag) => flag === "n" || flag === "z")),
      ).toEqual(sorted(writesNz.split("")));
      const envelope = instructionAccessEnvelope({
        cpu: NMOS_6510,
        instruction,
        pc: 0x900,
        pointees: [{ start: 0x2400, end: 0x2400 }],
      });
      const actual =
        envelope === null
          ? "?"
          : envelope
              .filter((access) => access.role === "data")
              .map((access) => (access.kind === "read" ? "r" : "w"))
              .join("");
      const expected = ["immediate", "accumulator"].includes(mode) ? "" : accesses;
      expect(actual).toBe(expected);
    },
  );

  it.each(TABLE)("should cover every legal form of the modelled %s opcode", (opcode, modes) => {
    expect(sorted(NMOS_6510.opcodes[opcode]!.forms.map((form) => form.mode))).toEqual(
      sorted(modes.split(" ")),
    );
  });
});

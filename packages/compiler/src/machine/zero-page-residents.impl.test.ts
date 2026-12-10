import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { bindingLabel, machineInstruction } from "./lower-control.js";
import type { MachineFunction, MachineInstruction } from "./machine-types.js";
import {
  narrowResidentAccess,
  narrowResidentAccesses,
  pairResidents,
  residentLabels,
} from "./zero-page-residents.js";

const { checked } = effectFixture(`module Game;
let hot: byte = 0;
let warm: byte = 0;
let cold: byte = 0;
function main(): void { hot = hot + 1; warm = warm + 1; cold = cold + 1; }`);
const global = (name: string) => {
  const found = checked.program.semantic.globals.find(
    (row) => row.name?.replace(/^Game\./u, "") === name,
  );
  if (found === undefined) throw new Error(`Missing ${name}`);
  return found.id;
};
const [hot, warm, cold] = [global("hot"), global("warm"), global("cold")];
const residents = residentLabels([{ global: hot, address: 0x06, released: ["home"] }]);
const label = (opcode: string, name: string, extra: object = {}) =>
  machineInstruction(NMOS_6510, opcode, "absolute", {
    kind: "label",
    label: bindingLabel("global", name === "hot" ? hot : warm),
    ...extra,
  });
const form = ({ opcode, mode, cost }: MachineInstruction) => [
  opcode,
  mode,
  cost.bytes,
  cost.minCycles,
];

describe("narrowing resident accesses", () => {
  it("addresses a whole-byte access to a resident in zero page, one byte and one cycle shorter", () => {
    for (const opcode of ["lda", "sta", "inc", "cmp", "adc"]) {
      const before = label(opcode, "hot");
      const after = narrowResidentAccess(before, residents, NMOS_6510);
      expect(after.mode).toBe("zero-page");
      expect(after.operand).toBe(before.operand);
      expect(after.cost.bytes).toBe(before.cost.bytes - 1);
      expect(after.cost.minCycles).toBe(before.cost.minCycles - 1);
    }
  });

  it("leaves other bytes, partial operands and other modes alone", () => {
    const unchanged = [
      label("lda", "warm"),
      label("lda", "hot", { offset: 1 }),
      label("lda", "hot", { addressByte: "low" }),
      machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 6 }),
    ];
    for (const instruction of unchanged)
      expect(narrowResidentAccess(instruction, residents, NMOS_6510)).toBe(instruction);
  });

  it("rebuilds only the bodies and blocks it changes", () => {
    const body = (id: string, instructions: MachineInstruction[]): MachineFunction => ({
      id,
      blocks: [{ label: `${id}.entry`, instructions, terminator: { kind: "return" } }],
    });
    const untouched = body("cold", [label("lda", "warm")]);
    const touched = body("hot", [label("lda", "hot"), label("sta", "warm")]);
    const [first, second] = narrowResidentAccesses([untouched, touched], residents, NMOS_6510);
    expect(first).toBe(untouched);
    expect(second!.blocks[0]!.instructions.map(form)).toEqual([
      ["lda", "zero-page", 2, 3],
      ["sta", "absolute", 3, 4],
    ]);
  });
});

describe("pairing residents with released bytes", () => {
  const byte = (address: number) => ({ address, released: [`home.${address}`] });

  it("gives the lowest released byte to the most accessed module byte", () => {
    const pairs = pairResidents(
      [
        { global: cold, accesses: 2 },
        { global: hot, accesses: 11 },
        { global: warm, accesses: 6 },
      ],
      [byte(0x0b), byte(0x06), byte(0x09)],
    );
    expect(pairs.map(({ global, address, released }) => [global, address, released])).toEqual([
      [hot, 0x06, ["home.6"]],
      [warm, 0x09, ["home.9"]],
      [cold, 0x0b, ["home.11"]],
    ]);
  });

  it("offers no more residents than free bytes and never an unused module byte", () => {
    const pairs = pairResidents(
      [
        { global: cold, accesses: 0 },
        { global: hot, accesses: 3 },
        { global: warm, accesses: 1 },
      ],
      [byte(0x07)],
    );
    expect(pairs.map(({ global }) => global)).toEqual([hot]);
    expect(pairResidents([{ global: cold, accesses: 0 }], [byte(0x07)])).toEqual([]);
  });
});

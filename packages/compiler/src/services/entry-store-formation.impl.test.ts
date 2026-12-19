import { expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { storeFormationMatches } from "./entry-store-formation.js";

const source = { sourceId: "test.blend", start: 0, end: 1 };
const instruction = (opcode: string, value?: number) =>
  machineInstruction(
    NMOS_6510,
    opcode,
    value === undefined ? "implied" : "immediate",
    value === undefined ? null : { kind: "immediate", value },
    [],
    source,
  );
const store = machineInstruction(
  NMOS_6510,
  "sta",
  "indirect-indexed-y",
  { kind: "absolute", value: 2 },
  [],
  source,
);

it.each([
  [0, 1, "iny"],
  [1, 0, "dey"],
  [255, 0, "iny"],
  [0, 255, "dey"],
] as const)("should authenticate %s to %s by the actual %s step", (before, after, opcode) => {
  const expected = [instruction("clc"), instruction("ldy", after), instruction("lda", 7), store];
  const actual = [
    instruction("ldy", before),
    instruction("clc"),
    instruction(opcode),
    instruction("lda", 7),
    store,
  ];
  expect(storeFormationMatches(actual, actual.length - 1, expected, () => true)).toBe(true);
  const wrong = [instruction("ldy", 17), ...actual.slice(1)];
  expect(storeFormationMatches(wrong, wrong.length - 1, expected, () => true)).toBe(false);
  const unknown = actual.slice(1);
  expect(storeFormationMatches(unknown, unknown.length - 1, expected, () => true)).toBe(false);
});

it("should reject a changed non-Y pointer step and exhausted structural work", () => {
  const expected = [instruction("clc"), instruction("ldy", 0), instruction("lda", 7), store];
  const actual = [instruction("ldy", 0), instruction("clc"), instruction("lda", 7), store];
  expect(storeFormationMatches(actual, 3, expected, () => true)).toBe(true);
  expect(
    storeFormationMatches(
      [actual[0]!, instruction("sec"), ...actual.slice(2)],
      3,
      expected,
      () => true,
    ),
  ).toBe(false);
  expect(storeFormationMatches(actual, 3, expected, () => false)).toBe(false);
});

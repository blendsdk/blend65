import { expect, it } from "vitest";
import {
  boundAddressByte,
  boundAddressInput,
  boundAddressOrigin,
  foldedAddressOperand,
} from "./bound-address-origins.js";
import { machineInstruction } from "./lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { routeStableAddress } from "../services/route-address-inputs.js";
import { routeProgram } from "../../test-support/route-input-fixture.js";

it("should keep operand structure unchanged while instruction copies retain address provenance", () => {
  const origin = { requestId: "local.buffer", offset: 2, byte: "low" } as const;
  const operand = boundAddressByte(origin, 0x3000);
  const instruction = machineInstruction(NMOS_6510, "lda", "immediate", operand);
  const copied = { ...instruction, source: null };
  expect(operand).toEqual({ kind: "immediate", value: 2 });
  expect(Reflect.ownKeys(operand)).toEqual(["kind", "value"]);
  expect(boundAddressOrigin(copied)).toEqual(origin);
  expect(boundAddressInput(copied)).toBe(true);
});

it("should not infer an address origin from a reconstructed equal immediate", () => {
  const program = routeProgram("module Game; function main(): void { asm_nop(); }");
  const operand = boundAddressByte({ requestId: "local.buffer", offset: 2, byte: "low" }, 0x3000);
  const instruction = machineInstruction(NMOS_6510, "lda", "immediate", { ...operand });
  expect(boundAddressOrigin(instruction)).toBeUndefined();
  expect(boundAddressInput(instruction)).toBe(false);
  expect(routeStableAddress(instruction, program, program, { remaining: 200_000 })).toBe(false);
});

it("should retain folded address dependence without claiming the original address byte", () => {
  const operand = boundAddressByte({ requestId: "local.buffer", offset: 2, byte: "low" }, 0x3000);
  const folded = foldedAddressOperand({ kind: "immediate", value: 3 }, [operand]);
  const instruction = machineInstruction(NMOS_6510, "lda", "immediate", folded);
  expect(folded).toEqual({ kind: "immediate", value: 3 });
  expect(boundAddressInput(instruction)).toBe(true);
  expect(boundAddressOrigin(instruction)).toBeUndefined();
});

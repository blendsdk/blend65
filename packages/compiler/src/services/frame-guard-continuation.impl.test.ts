import { expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction, MachineInstruction } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { frameGuardContinuationCloses } from "./size-observer-input-guards.js";

/** Build a counted leaf or caller whose exit is an actual hardware return. */
function body(id: string, ...instructions: readonly MachineInstruction[]): MachineFunction {
  return { id, blocks: [{ label: `${id}.entry`, instructions, terminator: { kind: "return" } }] };
}

function call(label: string): MachineInstruction {
  return machineInstruction(NMOS_6510, "jsr", "absolute", { kind: "label", label });
}

it("follows changed guard carry across its return and through the next call", () => {
  const guard = body(
    "guard",
    machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 0 }),
  );
  const patrol = body("patrol");
  const useCarry = machineInstruction(NMOS_6510, "adc", "immediate", {
    kind: "immediate",
    value: 0,
  });
  const startup = body("startup", call("frame"));
  const frame = body("frame", call("guard.entry"), call("patrol"), useCarry);
  expect(
    frameGuardContinuationCloses({ functions: [frame, guard, patrol], startup }, guard.blocks[0]!),
  ).toBe(false);
  const clearCarry = body("patrol", machineInstruction(NMOS_6510, "clc", "implied", null));
  expect(
    frameGuardContinuationCloses(
      { functions: [frame, guard, clearCarry], startup },
      guard.blocks[0]!,
    ),
  ).toBe(true);
});

import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectedProfile } from "../machine/lowering-test-support.js";
import type { MachineBlock, MachineInstruction } from "../machine/machine-types.js";
import { body, itemProducerSettled, side } from "./size-observer-complement-field-layout.js";

const cpu = selectedProfile().cpu;
const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const adc = () =>
  machineInstruction(cpu, "adc", "immediate", Object.freeze({ kind: "immediate", value: 1 }));

/** A real bound body for `main`, to carry the crafted symbolic blocks below. */
function realMain() {
  const input = effectFixture(
    "module Game;function main():void{poke($C200,peek($C100));}",
    "size",
    false,
  );
  const main = input.checked.program.semantic.functions.find(
    (fn) => fn.id === input.checked.program.semantic.main,
  );
  if (main === undefined) throw new Error("Expected the source main");
  const bound = body(
    side(input.reference.shared, input.reference.checked.lowered.program.functions),
    main.id,
    main,
  );
  if (bound === null) throw new Error("Expected a bound main");
  return bound;
}

/**
 * Ask about the `adc` ending one crafted symbolic block, as an occurrence of a
 * real bound body whose symbolic function holds only that block.
 */
function settles(prefix: readonly MachineInstruction[]): boolean {
  const real = realMain();
  const producer = adc();
  const block: MachineBlock = Object.freeze({
    label: "probe",
    instructions: Object.freeze([...prefix, producer]),
    terminator: Object.freeze({ kind: "return" as const }),
  });
  const crafted = { ...real, symbolic: { ...real.symbolic, blocks: [block] } };
  const template = real.items[0];
  if (template === undefined) throw new Error("Expected a real occurrence to copy");
  const item = {
    ...template,
    block,
    index: prefix.length,
    instruction: producer,
    source: producer,
  };
  return itemProducerSettled(crafted, item, "a");
}

// A decimal add leaves A in BCD but N and Z from the binary sum, so an
// observer must not accept it as the producer of a forwarded byte.
describe("an observed producer occurrence", () => {
  it("should refuse an add made with D set", () => {
    expect(settles([implied("sed"), implied("clc")])).toBe(false);
  });

  it("should accept a binary add", () => {
    expect(settles([implied("clc")])).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { asynchronouslyStable } from "./entry-forwarded-borrows.js";
import { RELAY_SOURCE as SOURCE, body, borrows, range } from "./forwarded-borrows-test-support.js";

describe("asynchronous writers of a forwarded copy", () => {
  const IRQ = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
let flag: byte = 0;
let spare: byte = 0;
interrupt function handler(): void {
  flag = peek($C103);
}
function main(): void {
  setIRQ(&handler);
  spare = 1;
  restoreIRQ();
}`;

  /** Final address of one global. */
  function global(program: MachineProgram, name: string): number {
    const source = program.cycleSource!.semantic.globals.find((g) => g.name === name);
    const label = source === undefined ? undefined : bindingLabel("global", source.id);
    const address = program.cycleData?.find(([id]) => id === label)?.[1];
    if (address === undefined) throw new Error(`Missing ${name}`);
    return address;
  }

  it("should refuse any byte an interrupt handler can write and accept the others", () => {
    const program = effectFixture(IRQ, "size", false).reference.shared.layout.program;
    const flag = global(program, "flag");
    const spare = global(program, "spare");
    expect(asynchronouslyStable(program, new Set([spare]), () => true)).toBe(true);
    expect(asynchronouslyStable(program, new Set([flag]), () => true)).toBe(false);
  });

  /** The relay program with an exclusive NMI handler that returns by `rti`. */
  const nmi = (handler: string) =>
    effectFixture(
      SOURCE.replace(
        "module Game;",
        `module Game;\nimport { setNMIExclusive, restoreNMI } from c64.system;\nlet flag: byte = 0;\ninterrupt function handler(): void { ${handler} }`,
      )
        .replace("  asm_sei();", "  setNMIExclusive(&handler);")
        .replace("  relay(other, 3);\n}", "  relay(other, 3);\n  restoreNMI();\n}"),
      "none",
      false,
    ).reference.shared.layout.program;

  /** The zero-page byte the relay's copy passes its incoming pointer through. */
  const scratch = (program: MachineProgram): number => {
    const store = body(program, "relay").blocks[0]!.instructions.find(
      (i) => i.opcode === "sta" && i.operand?.kind === "absolute" && i.operand.value < 0x100,
    );
    if (store?.operand?.kind !== "absolute") throw new Error("Expected a zero-page copy byte");
    return store.operand.value;
  };

  it("should forward borrows past an rti-terminal handler that cannot write the copy", () => {
    // An exclusive NMI handler returns by rti, so entry routes stay visible and
    // the relay and its callee both receive borrows.
    const program = nmi("flag = peek($C104);");
    expect(program.functions.some((fn) => fn.id.includes("nminv_exclusive"))).toBe(true);
    expect(borrows(program, "relay").size).toBe(1);
    expect(borrows(program, "draw").size).toBe(1);
  });

  it("should refuse a forwarded copy through a byte an rti-terminal handler writes", () => {
    const byte = scratch(nmi("flag = peek($C104);"));
    const hex = byte.toString(16).padStart(4, "0");
    const program = nmi(`poke($${hex}, peek($C104));`);
    // The relay still copies through the byte the handler may overwrite mid-copy.
    expect(scratch(program)).toBe(byte);
    expect(borrows(program, "relay").size).toBe(1);
    expect(borrows(program, "draw").size).toBe(0);
    expect(range(program)).toBeUndefined();
  });

  it("should refuse every byte when a handler writes through an unknown address", () => {
    const program = effectFixture(
      IRQ.replace("flag = peek($C103);", "poke(peekw($C110), 1);"),
      "size",
      false,
    ).reference.shared.layout.program;
    expect(asynchronouslyStable(program, new Set([global(program, "spare")]), () => true)).toBe(
      false,
    );
  });
});

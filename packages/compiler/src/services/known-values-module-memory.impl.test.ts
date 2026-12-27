import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingLabel } from "../machine/lower-control.js";
import { knownValueMemory } from "./known-values-memory.js";
import { knownValuesEntrant } from "./known-values-candidate.js";
import { reuseKnownValues } from "../machine/known-values.js";
import { checkKnownValues } from "../machine/known-values-check.js";

/** Find the allocator's actual module byte without inventing a function-storage request. */
function moduleFixture(placed: boolean, extra = "") {
  const input = effectFixture(
    `module Game;
    ${placed ? "place(at: $C100)" : ""} let lives: byte;
    function main(): void {
      lives = peek($C010); ${extra}
      poke($0400, lives); poke($D020, lives); while (true) {}
    }`,
    "size",
    false,
  );
  const global = input.checked.program.semantic.globals.find(
    (global) => global.storage === "module",
  );
  if (global === undefined) throw new Error("Missing declared module variable");
  const address = new Map(input.reference.shared.layout.program.cycleData).get(
    bindingLabel("global", global.id),
  );
  if (address === undefined) throw new Error("Missing placed module byte");
  return { input, address };
}

describe("function-local facts about declared module bytes", () => {
  it.each([false, true])("should admit an unexposed module byte with placed=%s", (placed) => {
    const { input, address } = moduleFixture(placed);
    const { layout, certificate } = input.reference.shared;
    const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
    expect(memory.bytes.has(address)).toBe(true);
    expect([...memory.privateBytes.values()].some((bytes) => bytes.has(address))).toBe(false);
    const entrant = knownValuesEntrant({
      pipeline: input.reference.checked,
      shared: input.reference.shared,
    });
    expect(entrant).toBeDefined();
  });

  it.each(["poke($D1, 0);", "poke(peekw($C110), 0);"])(
    "should exclude module bytes when raw writes do not preserve firmware routing: %s",
    (extra) => {
      const { input, address } = moduleFixture(true, extra);
      const { layout, certificate } = input.reference.shared;
      const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
      expect(memory.bytes.has(address)).toBe(false);
    },
  );

  it("should update a placed module fact after a direct raw write to the same byte", () => {
    const { input, address } = moduleFixture(true, "poke($C100, 3);");
    const { layout, certificate } = input.reference.shared;
    const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
    expect(memory.bytes.has(address)).toBe(true);
    const proposed = reuseKnownValues(layout.program, input.checked.profile.cpu, memory);
    expect(proposed.edits.length).toBeGreaterThan(0);
    expect(checkKnownValues(layout.program, proposed.program, proposed.edits, memory)).toBe(true);
    expect(
      proposed.program.functions.flatMap((fn) =>
        fn.blocks.flatMap((block) =>
          block.instructions.filter(
            (instruction) =>
              instruction.opcode === "sta" &&
              instruction.operand?.kind === "absolute" &&
              instruction.operand.value === address &&
              instruction.memory.some((effect) => effect.volatile),
          ),
        ),
      ),
    ).toHaveLength(1);
  });

  it("should require the complete firmware proof after the module address is exposed", () => {
    const { input, address } = moduleFixture(true, "poke($C110, peek(&lives)); poke($D1, 0);");
    const { layout, certificate } = input.reference.shared;
    const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
    expect(memory.bytes.has(address)).toBe(false);
  });
});

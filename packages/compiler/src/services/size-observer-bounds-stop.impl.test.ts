import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { body, side } from "./size-observer-complement-field-layout.js";

/** A borrowed array and runtime index keep the comparison necessary. */
const SOURCE = `module Game;
let data: byte[8] = [;0];
let index: byte;
function sample(data: byte[8], ordinal: byte): void { data[ordinal] = 42; }
function main(): void { sample(data, index); }
`;

describe("bounds stop layout binding", () => {
  it("rejects a placed stop that can return even though its symbolic jump still loops", () => {
    const { reference } = effectFixture(SOURCE, "size", true, "original");
    const { shared } = reference;
    const symbolic = reference.checked.lowered.program.functions;
    const program = shared.layout.program;
    const sample = program.functions.find((fn) => fn.sourceName === "Game.sample");
    if (sample?.sourceFunction === undefined) throw new Error("Missing checked sample function");
    const owner = sample.sourceFunction;

    expect(body(side(shared, symbolic), owner)).not.toBeNull();
    const loop = sample.blocks.find(({ label }) => label.endsWith(".bounds.stop.loop"));
    const returned = sample.blocks.find(({ terminator }) => terminator.kind === "return");
    if (loop?.terminator.kind !== "jump" || returned === undefined)
      throw new Error("Expected both a bounds loop and a normal return");
    const retargeted = { ...loop, terminator: { ...loop.terminator, target: returned.label } };
    const functions = program.functions.map<MachineFunction>((fn) =>
      fn === sample
        ? { ...fn, blocks: fn.blocks.map((block) => (block === loop ? retargeted : block)) }
        : fn,
    );
    const damaged = { ...shared, layout: { ...shared.layout, program: { ...program, functions } } };

    expect(body(side(damaged, symbolic), owner) === null, "Reject the changed jump target").toBe(
      true,
    );
  });
});

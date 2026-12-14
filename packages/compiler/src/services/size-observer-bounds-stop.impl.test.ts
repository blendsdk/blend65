import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { body, side } from "./size-observer-complement-field-layout.js";

/** A borrowed array and runtime index keep the comparison necessary. */
const BOUNDS_SOURCE = `module Game;
let data: byte[8] = [;0];
let index: byte;
function sample(data: byte[8], ordinal: byte): void { data[ordinal] = 42; }
function main(): void { sample(data, index); }
`;

/** Both words reach the divider from runtime values. */
const DIVISION_SOURCE = `module Game;
let left: word;
let right: word;
place(at: $3400) let answer: word;
function sample(): void { answer = left % right; }
function main(): void { sample(); }
`;

describe("safety stop layout binding", () => {
  it.each([
    { source: BOUNDS_SOURCE, suffix: ".bounds.stop.loop" },
    { source: DIVISION_SOURCE, suffix: ".zero-stop.loop" },
  ])("rejects changed jumps at $suffix", ({ source, suffix }) => {
    const { reference } = effectFixture(source, "size", true, "original");
    const { shared } = reference;
    const symbolic = reference.checked.lowered.program.functions;
    const program = shared.layout.program;
    const sample = program.functions.find((fn) => fn.sourceName === "Game.sample");
    if (sample?.sourceFunction === undefined) throw new Error("Missing checked sample function");
    const owner = sample.sourceFunction;

    expect(body(side(shared, symbolic), owner)).not.toBeNull();
    const loop = sample.blocks.find(({ label }) => label.endsWith(suffix));
    const returned = sample.blocks.find(({ terminator }) => terminator.kind === "return");
    if (loop?.terminator.kind !== "jump" || returned === undefined)
      throw new Error("Expected both a safety loop and a normal return");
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

    const entry = loop.label.slice(0, -".loop".length);
    /** Retarget the JMP in both representations so general edge equality alone would pass. */
    const repeatEntry = (fn: MachineFunction): MachineFunction =>
      fn.id !== sample.id
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) =>
              block.label === loop.label && block.terminator.kind === "jump"
                ? { ...block, terminator: { ...block.terminator, target: entry } }
                : block,
            ),
          };
    const repeated = {
      ...shared,
      layout: {
        ...shared.layout,
        program: { ...program, functions: program.functions.map(repeatEntry) },
      },
    };
    expect(
      body(side(repeated, symbolic.map(repeatEntry)), owner) === null,
      "Reject even when both layouts jump back to SEI",
    ).toBe(true);
  });
});

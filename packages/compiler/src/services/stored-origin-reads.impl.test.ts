import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { bindingLabel } from "../machine/lower-control.js";
import type {
  MachineInstruction,
  MachineObserverOrigin,
  MachineProgram,
} from "../machine/machine-types.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { storedOriginReads } from "./entry-stored-read-ranges.js";

/** Lower real source through the final-layout path. */
function placed(source: string): MachineProgram {
  return effectFixture(source, "size", false).reference.shared.layout.program;
}

describe("direct reads realizing a borrowed load", () => {
  const SOURCE = `module Game;
struct Config { limit: byte; lane: byte; }
let config: Config = { limit: 0, lane: 0 };
place(at: $4000) let out: byte;
function plot(settings: const Config): void { out = settings.lane; }
function main(): void { plot(config); }`;

  /** A program, its `plot` body, the source load and an origin-carrying direct read. */
  function fixture() {
    const program = placed(SOURCE);
    const fn = program.functions.find((body) => body.sourceName === "Game.plot")!;
    const owner = program.cycleSource!.semantic.functions.find((f) => f.id === fn.sourceFunction)!;
    const load = owner.blocks
      .flatMap((block) => block.operations)
      .find((operation) => operation.kind === "load" && operation.place.path.length === 1)!;
    if (load.kind !== "load") throw new Error("Expected the field load");
    const config = program.cycleSource!.semantic.globals.find((g) => g.name === "config")!;
    const template = fn.blocks
      .flatMap((block) => block.instructions)
      .find((i) => i.opcode === "lda" && i.mode === "absolute")!;
    const origin: MachineObserverOrigin = {
      kind: "typed",
      operation: load,
      recipe: "typed-fixed",
      position: 0,
      length: 1,
      byte: 0,
      place: { ...load.place, root: config.id },
    };
    const label = bindingLabel("global", config.id);
    /** The same direct read at another byte of the record. */
    const atByte = (offset: number): MachineInstruction["operand"] => ({
      kind: "label",
      label,
      offset,
    });
    const read: MachineInstruction = {
      ...template,
      operand: atByte(1),
      memory: [],
      observerOrigins: [origin],
    };
    const base = program.cycleData!.find(([id]) => id === bindingLabel("global", config.id))![1];
    const literal = literalResolver(valueDefinitions(owner.blocks));
    /** Resolve the load with one replaced read in the body's entry block. */
    const resolve = (replacement: MachineInstruction) =>
      storedOriginReads(
        program,
        { ...fn, blocks: [{ ...fn.blocks[0]!, instructions: [replacement] }] },
        load,
        1,
        literal,
      );
    expect(bindingIdentityKey(config.id)).not.toBe(bindingIdentityKey(load.place.root));
    return { read, origin, base, resolve, atByte };
  }

  it("should accept a read whose origin names the operation, the place and its final byte", () => {
    const { read, base, resolve } = fixture();
    expect(resolve(read)).toEqual([[expect.objectContaining({ address: base + 1, index: 0 })]]);
  });

  it("should refuse a read whose address is not the named member", () => {
    const { read, resolve, atByte } = fixture();
    expect(resolve({ ...read, operand: atByte(0) })).toBeUndefined();
  });

  it("should refuse a read claiming a member of a different path", () => {
    const { read, origin, resolve, atByte } = fixture();
    // The claimed member and the address agree with each other, not with the load.
    const other: MachineObserverOrigin = {
      ...origin,
      place: { ...origin.place!, path: [{ kind: "field", name: "limit" }] },
    };
    expect(resolve({ ...read, operand: atByte(0), observerOrigins: [other] })).toBeUndefined();
  });

  it("should refuse an indexed or volatile read and a read of another operation", () => {
    const { read, origin, resolve } = fixture();
    expect(
      resolve({ ...read, observerOrigins: [{ ...origin, recipe: "typed-indexed" }] }),
    ).toBeUndefined();
    expect(
      resolve({
        ...read,
        memory: [
          {
            kind: "read",
            address: read.memory[0]?.address ?? { kind: "absolute", value: 0 },
            width: 1,
            volatile: true,
            order: 0,
          },
        ],
      } as MachineInstruction),
    ).toBeUndefined();
    expect(resolve({ ...read, observerOrigins: [] })).toBeUndefined();
  });
});

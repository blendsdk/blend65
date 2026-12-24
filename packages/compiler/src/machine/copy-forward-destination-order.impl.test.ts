import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticFunction } from "../semantic/operations.js";
import { destinationWrites } from "./copy-forward-destinations.js";
import { referenceIndex } from "./copy-forward-source-reads.js";
import type { SourceReadContext } from "./copy-forward-source-reads.js";
import type { MachineFunction, MachineInstruction } from "./machine-types.js";

/**
 * A read of a run-time address is compared against the order of every store
 * to memory it may find, and of every raw access, CPU-state change and call.
 * Lowering parks both members of `p` before storing them:
 * `LDA $C300; STA t1; LDA $C301; STA t3; LDA t1; STA p.x; LDA t3; STA p.y`.
 * Computing `p.x` straight into place moves its store past the second
 * hardware read; computing `p.y` straight into place moves it past the store
 * of `p.x`. Asked to keep that order, the rewrite leaves both where they are,
 * and still takes a store no such read can find. Each case below changes one
 * fact of that decision; a scalar whose address is formed is covered with the
 * word fixture of the general rewrite tests.
 */
const SOURCE = `module Game;
struct T{x:byte;y:byte;}
let g:T;
function show(s:T):void{poke($C200,s.x);poke($C201,s.y);}
function main():void{
let p:T={x:peek($C300),y:peek($C301)};poke($C204,peek(peekw($C110)));show(p);
g={x:peek($C302),y:peek($C303)};
}`;

const input = effectFixture(SOURCE, "size", false, "original");
const program = input.candidate.lowered.program;
const facts = program.storageSelection!.sourceFacts;
const main = program.functions.find((fn) => fn.sourceName?.endsWith(".main"))!;
const lowered = main.blocks[0]!.instructions;
const requests = [...input.candidate.lowered.inventory.requests, ...program.requiredStorage];

/** The request a plain storage operand names, or the empty string. */
const requestOf = (instruction: MachineInstruction | undefined): string =>
  instruction?.operand?.kind === "storage" ? instruction.operand.requestId : "";

/** Position of the first instruction matching a predicate, from a start. */
function find(predicate: (instruction: MachineInstruction) => boolean, from = 0): number {
  const at = lowered.findIndex((instruction, index) => index >= from && predicate(instruction));
  if (at < 0) throw new Error("Missing lowered instruction");
  return at;
}

const isRaw = (instruction: MachineInstruction) =>
  instruction.observerOrigins?.some(({ kind, byte }) => kind === "raw" && byte !== null) === true;
const absoluteAt = (address: number) => (instruction: MachineInstruction) =>
  instruction.operand?.kind === "absolute" && instruction.operand.value === address;

// The record `p`: two hardware reads, each parked, then both members stored.
const readX = find(absoluteAt(0xc300));
const [parkX, readY, parkY, reloadX, storeX, reloadY, storeY] = lowered.slice(readX + 1, readX + 8);
/** The parked record shape, followed by a load that replaces A for the dead-register proof. */
const RECORD = lowered.slice(readX, readX + 8);
const tail = lowered[readX]!;
const recordHome = requestOf(storeX);

// The module record `g`, parked the same way as `p`.
const readGlobal = find(absoluteAt(0xc302));
const GLOBAL = lowered.slice(readGlobal, readGlobal + 8);

const sourceFunction = (fn: MachineFunction): SemanticFunction | undefined =>
  facts.program.semantic.functions.find((entry) => entry.id === fn.sourceFunction);

interface Order {
  readonly keep?: boolean;
  readonly formed?: ReadonlySet<string>;
}

/** Run the rewrite on `main` with its first block replaced by these instructions. */
function rewrite(instructions: readonly MachineInstruction[], order: Order = {}) {
  const fn: MachineFunction = {
    ...main,
    blocks: [
      { ...main.blocks[0]!, instructions: [...instructions, tail] },
      ...main.blocks.slice(1),
    ],
  };
  const bodies = [
    program.startup,
    ...program.functions.map((entry) => (entry === main ? fn : entry)),
  ];
  const context: SourceReadContext = {
    cpu: input.checked.profile.cpu,
    program,
    source: facts.program,
    requests,
    lifetimes: (semantic) => facts.functions.get(semantic)?.lifetimes,
    semanticFor: sourceFunction,
  };
  return destinationWrites(
    {
      context,
      index: referenceIndex(bodies),
      asynchronous: false,
      bodies: new Map(bodies.map((body) => [body.id, body])),
      flagsDeadAt: () => true,
      loopCounters: new Set(),
      order: {
        formed: order.formed ?? new Set(),
        globals: new Set(facts.program.semantic.globals.map(({ id }) => bindingIdentityKey(id))),
        keep: order.keep ?? false,
      },
    },
    fn,
  );
}

/** The destinations whose store moved. */
function movedInto(instructions: readonly MachineInstruction[], order?: Order) {
  const result = rewrite(instructions, order);
  return {
    crossings: result.crossings,
    homes: result.sites.map(({ index }) => {
      const moved = result.fn.blocks[0]!.instructions[index]!;
      return moved.operand?.kind === "storage"
        ? `${moved.operand.requestId}:${moved.operand.offset ?? 0}`
        : moved.operand?.kind === "label"
          ? `${moved.operand.label}:${moved.operand.offset ?? 0}`
          : "?";
    }),
  };
}

describe("the parked shapes this fixture relies on", () => {
  it("should park both record members behind the two hardware reads", () => {
    expect(isRaw(lowered[readX]!)).toBe(true);
    expect(isRaw(readY!)).toBe(true);
    expect(requestOf(parkX)).toBe(requestOf(reloadX));
    expect(requestOf(parkY)).toBe(requestOf(reloadY));
    expect(requestOf(storeY)).toBe(recordHome);
    expect(storeX!.storeLabel?.place).not.toBeNull();
  });
});

describe("a record a run-time-address read may find", () => {
  it("should compute both members straight into place when the order need not be kept", () => {
    const { homes, crossings } = movedInto(RECORD);
    expect(homes).toEqual([`${recordHome}:0`, `${recordHome}:1`]);
    // Once `p.x` is in place, the window of `p.y` is empty.
    expect(crossings).toBe(1);
  });

  it("should leave both stores where they are when the order is kept", () => {
    expect(movedInto(RECORD, { keep: true })).toEqual({ homes: [], crossings: 0 });
  });

  it("should still take a member whose window holds nothing compared", () => {
    const code = [lowered[readX]!, parkX!, reloadX!, storeX!];
    expect(movedInto(code, { keep: true })).toEqual({ homes: [`${recordHome}:0`], crossings: 0 });
  });

  it("should keep the order of two stores to the record, not only of raw accesses", () => {
    // `p.y` is parked, `p.x` is stored from a private load, then `p.y` is stored.
    const code = [readY!, parkY!, reloadX!, storeX!, reloadY!, storeY!];
    expect(movedInto(code)).toEqual({ homes: [`${recordHome}:1`], crossings: 1 });
    expect(movedInto(code, { keep: true })).toEqual({ homes: [], crossings: 0 });
  });
});

describe("a module record", () => {
  it("should always be compared, and keep its order when asked", () => {
    expect(movedInto(GLOBAL).crossings).toBe(1);
    expect(movedInto(GLOBAL, { keep: true })).toEqual({ homes: [], crossings: 0 });
  });
});

describe("what the read compares inside the window", () => {
  /** `p.x` parked behind one instruction; the record is always protected. */
  const behind = (instruction: MachineInstruction) => [
    lowered[readX]!,
    parkX!,
    instruction,
    reloadX!,
    storeX!,
  ];
  /** Whether `p.x` stays in place behind this instruction when the order is kept. */
  const keptBehind = (instruction: MachineInstruction) =>
    movedInto(behind(instruction), { keep: true }).homes.length === 0;
  const plain = reloadY!;
  const implied = (opcode: string) =>
    ({ ...plain, opcode, mode: "implied", operand: null }) as MachineInstruction;

  it.each([
    ["a raw access", readY!],
    ["a CPU-state change", implied("sei")],
    ["a source timing barrier", implied("nop")],
    [
      "a store to a fixed address",
      {
        ...parkY!,
        mode: "absolute",
        operand: { kind: "absolute", value: 0xc000 },
      } as MachineInstruction,
    ],
    ["a store the lowering identified", storeY!],
  ])("should keep the order behind %s", (_name, instruction) => {
    expect(keptBehind(instruction)).toBe(true);
  });

  it.each([
    ["a load of a private temporary", plain],
    ["a register transfer", implied("tax")],
    ["a store to a private temporary", parkY!],
  ])("should still move past %s", (_name, instruction) => {
    expect(keptBehind(instruction)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { MachineFunction, MachineInstruction } from "../machine/machine-types.js";
import { validLocalStorageLifetime } from "../semantic/local-storage-lifetimes.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { ValueLifetime } from "../semantic/whole-program.js";
import { earlyWriteOccupancy, earlyWriteSites } from "./early-write-occupancy.js";
import type { EarlyWriteObligation, EarlyWriteSite } from "./early-write-occupancy.js";
import { positionKey, sourceAccessPositions } from "./interference.js";
import type { StorageRequest } from "./storage-types.js";

/**
 * A word call result parked before it reaches its variable is stored straight
 * into the variable, so the variable's home is written before the store the
 * source wrote. Storage must then keep that home from the early write on, and
 * only for as long as the actual code needs it.
 */
const SOURCE = `module Game;
let result: word;
let result2: word;
let counter: word = 0;
function touch(): void { poke($C1F0, peek($C1F0) + 1); }
function next(): word { counter += 3; return counter; }
function early(): void {
  let q: word = peekw($C010);
  poke($C020, 1);
  let v: word = next();
  touch();
  result = v;
  poke($C021, 2);
  result2 = q;
}
function main(): void { early(); }`;

/** The optimized Closed candidate, its source facts and the home written early. */
function scenario() {
  const input = effectFixture(SOURCE, "size", false, "original", undefined, true);
  const program = input.candidate.lowered.program;
  const facts = program.storageSelection!.sourceFacts;
  const body = program.functions.find((fn) => fn.sourceName?.endsWith(".early"));
  if (body === undefined) throw new Error("Missing body");
  const fn = facts.program.semantic.functions.find((entry) => entry.id === body.sourceFunction);
  if (fn === undefined) throw new Error("Missing source function");
  const block = body.blocks[0]!;
  // The call result's high byte, stored straight after the call returns.
  const index = block.instructions.findIndex(
    (instruction, at) =>
      instruction.earlyWrite !== undefined && block.instructions[at - 1]?.opcode === "jsr",
  );
  if (index < 0) throw new Error("Expected the call result written early");
  const moved = block.instructions[index]!;
  const id = moved.operand?.kind === "storage" ? moved.operand.requestId : "";
  const inventory = input.candidate.shared.certificate.inventory.requests;
  const request = inventory.find((entry) => entry.id === id);
  const other = inventory.find(
    (entry) => entry.storageClass === "local" && entry.owner === fn.id && entry.id !== id,
  );
  const declared =
    input.reference.kind === "feasible"
      ? input.reference.shared.certificate.inventory.requests.find((entry) => entry.id === id)
      : undefined;
  if (request === undefined || other === undefined || declared === undefined)
    throw new Error("Missing requests");
  const sealed = facts.functions.get(fn)?.lifetimes.get(bindingIdentityKey(request.binding!));
  if (sealed === undefined) throw new Error("Missing sealed occupancy");
  return { input, program, facts, body, fn, index, moved, request, other, declared, sealed };
}

const fixture = scenario();

/** The source operation index an instruction's span names. */
function operationOf(fn: SemanticFunction, instruction: MachineInstruction): number {
  const source = instruction.source!;
  const matches = sourceAccessPositions(fn).get(
    JSON.stringify([source.sourceId, source.start, source.end]),
  );
  if (matches?.length !== 1) throw new Error("Expected one position");
  return matches[0]!.position.operation;
}

/** The body's block with one instruction list, as a site of the moved store. */
function siteWith(instructions: readonly MachineInstruction[], index: number): EarlyWriteSite {
  const block = { ...fixture.body.blocks[0]!, instructions };
  return {
    fn: { ...fixture.body, blocks: [block, ...fixture.body.blocks.slice(1)] },
    block,
    index,
  };
}

/** The extension for one edited copy of the block holding the moved store. */
function extend(
  instructions: readonly MachineInstruction[],
  index = fixture.index,
  request: StorageRequest = fixture.request,
  lifetime: ValueLifetime = fixture.sealed,
) {
  return earlyWriteOccupancy(request, fixture.fn, [siteWith(instructions, index)], lifetime, []);
}

/** The block's instructions. */
const code = () => fixture.body.blocks[0]!.instructions;

/** The first instruction after the moved store matching a test. */
function after(test: (instruction: MachineInstruction) => boolean): number {
  const found = code().findIndex((instruction, at) => at > fixture.index && test(instruction));
  if (found < 0) throw new Error("Missing instruction");
  return found;
}

/** A plain access to one byte of the home written early. */
const homeByte = (offset: number, opcode: string) => (instruction: MachineInstruction) =>
  instruction.opcode === opcode &&
  instruction.operand?.kind === "storage" &&
  instruction.operand.requestId === fixture.request.id &&
  (instruction.operand.offset ?? 0) === offset;

/** A store of the second poke, which runs after the home's last read. */
const lateStore = () =>
  code()[
    after(
      (instruction) =>
        instruction.operand?.kind === "absolute" && instruction.operand.value === 0xc021,
    )
  ]!;

/** Insert one instruction at a position of the block. */
function inserted(at: number, instruction: MachineInstruction): readonly MachineInstruction[] {
  return [...code().slice(0, at), instruction, ...code().slice(at)];
}

describe("a home written before the store the source wrote", () => {
  it("should occupy the home from the early write, and no further than the code needs", () => {
    const { request, sealed, declared } = fixture;
    const final = new Set(request.lifetime.liveAt.map(positionKey));
    const block = fixture.fn.blocks.find((entry) => entry.id === sealed.definition.block)!.id;
    expect(sealed.liveAt.every((position) => final.has(positionKey(position)))).toBe(true);
    expect(
      final.has(positionKey({ block, operation: operationOf(fixture.fn, fixture.moved) })),
    ).toBe(true);
    expect(final.size).toBeGreaterThan(sealed.liveAt.length);
    expect(final.size).toBeLessThan(declared.lifetime.liveAt.length);
  });

  it("should derive the longer occupancy separately from the sealed one", () => {
    const key = bindingIdentityKey(fixture.request.binding!);
    expect(validLocalStorageLifetime(fixture.facts.program, key, fixture.sealed)).toBe(true);
    expect(validLocalStorageLifetime(fixture.facts.program, key, fixture.request.lifetime)).toBe(
      false,
    );
  });

  it("should count the call whose result is now written straight into the home", () => {
    const call = code()[fixture.index - 1]!;
    expect(call.opcode).toBe("jsr");
    const spans = (lifetime: ValueLifetime) =>
      lifetime.callsCrossed.map((span) => `${span.start}:${span.end}`);
    const site = `${call.source!.start}:${call.source!.end}`;
    expect(spans(fixture.sealed)).not.toContain(site);
    expect(spans(fixture.request.lifetime)).toContain(site);
  });

  it("should return the sealed occupancy itself when nothing was written early", () => {
    expect(earlyWriteOccupancy(fixture.request, fixture.fn, [], fixture.sealed, [])).toBe(
      fixture.sealed,
    );
  });

  it("should occupy every position between the early write and the replaced store", () => {
    // Pretend the replaced store was the copy into `result`, two calls later.
    const target = code()[after(homeByte(1, "lda"))]!;
    const instructions = code().map((instruction, at) =>
      at === fixture.index
        ? { ...instruction, earlyWrite: { through: target.source! } }
        : instruction,
    );
    const extended = extend(instructions);
    expect(extended).not.toBeNull();
    const first = operationOf(fixture.fn, fixture.moved);
    const last = operationOf(fixture.fn, target);
    const block = fixture.sealed.definition.block;
    const live = new Set(extended!.liveAt.map(positionKey));
    for (let operation = first; operation <= last; operation += 1)
      expect(live.has(positionKey({ block, operation })), `operation ${operation}`).toBe(true);
    const touch = code().find(
      (instruction, at) => at > fixture.index && instruction.opcode === "jsr",
    )!;
    expect(extended!.callsCrossed.map((span) => span.start)).toContain(touch.source!.start);
  });

  it("should add positions the sealed occupancy lacks between the two stores", () => {
    // Pretend the early write happened at the first poke, before the call.
    const poke = code().find(
      (instruction) =>
        instruction.operand?.kind === "absolute" && instruction.operand.value === 0xc020,
    )!;
    const instructions = code().map((instruction, at) =>
      at === fixture.index ? { ...instruction, source: poke.source } : instruction,
    );
    const extended = extend(instructions);
    expect(extended).not.toBeNull();
    const block = fixture.sealed.definition.block;
    const sealed = new Set(fixture.sealed.liveAt.map(positionKey));
    const live = new Set(extended!.liveAt.map(positionKey));
    const first = operationOf(fixture.fn, poke);
    const last = operationOf(fixture.fn, code()[after(homeByte(0, "sta"))]!);
    const interior = Array.from({ length: last - first - 1 }, (_, step) =>
      positionKey({ block, operation: first + 1 + step }),
    ).filter((key) => !sealed.has(key));
    expect(interior.length).toBeGreaterThan(0);
    for (const key of interior) expect(live.has(key), key).toBe(true);
  });

  it("should refuse when the replaced store's position is not already occupied", () => {
    const instructions = code().map((instruction, at) =>
      at === fixture.index
        ? { ...instruction, earlyWrite: { through: lateStore().source! } }
        : instruction,
    );
    expect(extend(instructions)).toBeNull();
  });

  it("should refuse an instruction before the next access that runs where the home is free", () => {
    expect(extend(code())).not.toBeNull();
    const at = fixture.index + 1;
    expect(extend(inserted(at, lateStore()), fixture.index)).toBeNull();
  });

  it("should keep checking past an access to another byte of the home", () => {
    const at = after(homeByte(0, "sta")) + 1;
    expect(extend(inserted(at, lateStore()))).toBeNull();
  });

  it("should stop checking at the next access to the same byte", () => {
    const at = after(homeByte(1, "lda")) + 1;
    expect(extend(inserted(at, lateStore()))).not.toBeNull();
  });

  /**
   * The block split after the low byte's store, as a later pass may split it,
   * with the second part under `label` and an extra instruction at its start.
   */
  function split(label: string, extra: MachineInstruction, target = label) {
    const head = fixture.body.blocks[0]!;
    const at = after(homeByte(0, "sta")) + 1;
    const first = {
      ...head,
      instructions: code().slice(0, at),
      terminator: { kind: "fallthrough", target } as const,
    };
    const second = { ...head, label, instructions: [extra, ...code().slice(at)] };
    const body: MachineFunction = { ...fixture.body, blocks: [first, second] };
    return earlyWriteOccupancy(
      fixture.request,
      fixture.fn,
      [{ fn: body, block: first, index: fixture.index }],
      fixture.sealed,
      [],
    );
  }

  it("should follow the wait into a split of the same source block", () => {
    const label = `${fixture.body.blocks[0]!.label}.fallthrough.0`;
    expect(split(label, code()[after(homeByte(0, "sta")) + 1]!)).not.toBeNull();
    expect(split(label, lateStore())).toBeNull();
  });

  it("should end the wait at a block of another source block", () => {
    expect(split("elsewhere", lateStore())).not.toBeNull();
  });

  it("should refuse a successor the body does not hold", () => {
    expect(split("elsewhere", lateStore(), "nowhere")).toBeNull();
  });

  it("should refuse a transfer with no source position before the next access", () => {
    const call = code()[fixture.index - 1]!;
    expect(extend(inserted(fixture.index + 1, { ...call, source: null }))).toBeNull();
  });

  it("should refuse a marker on a store into another home", () => {
    // `q` is occupied over the whole window, so only the store's own home refuses.
    const sealed = fixture.facts.functions
      .get(fixture.fn)
      ?.lifetimes.get(bindingIdentityKey(fixture.other.binding!))!;
    expect(sealed.liveAt.length).toBeGreaterThan(fixture.sealed.liveAt.length);
    expect(extend(code(), fixture.index, fixture.other, sealed)).toBeNull();
  });

  it("should refuse a moved store that lost its marker", () => {
    const instructions = code().map((instruction, at) => {
      if (at !== fixture.index) return instruction;
      const { earlyWrite: _marker, ...unmarked } = instruction;
      return unmarked;
    });
    expect(extend(instructions)).toBeNull();
  });
});

describe("the cleanup's record of a moved store", () => {
  /** The record the cleanup keeps for the fixture's moved store. */
  const record = (changes: Partial<EarlyWriteObligation> = {}): EarlyWriteObligation => ({
    body: fixture.body.id,
    requestId: fixture.request.id,
    offset: fixture.moved.operand?.kind === "storage" ? (fixture.moved.operand.offset ?? 0) : 0,
    store: fixture.moved.source!,
    through: fixture.moved.earlyWrite!.through,
    ...changes,
  });

  /** The extension of the unedited block, checked against some records. */
  const withRecords = (
    records: readonly EarlyWriteObligation[],
    sites = [siteWith(code(), fixture.index)],
  ) => earlyWriteOccupancy(fixture.request, fixture.fn, sites, fixture.sealed, records);

  it("should extend the occupancy when the record finds its marked store", () => {
    expect(withRecords([record()])).toEqual(withRecords([]));
    expect(withRecords([record()])).not.toBeNull();
  });

  it("should refuse a record whose store lost its marker, instead of keeping the sealed occupancy", () => {
    expect(withRecords([record()], [])).toBeNull();
  });

  it("should refuse a record naming another span, byte or body", () => {
    const other = lateStore().source!;
    expect(other).not.toEqual(fixture.moved.source);
    expect(other).not.toEqual(fixture.moved.earlyWrite!.through);
    expect(withRecords([record({ store: other })])).toBeNull();
    expect(withRecords([record({ through: other })])).toBeNull();
    expect(withRecords([record({ offset: 7 })])).toBeNull();
    expect(withRecords([record({ body: "fn.elsewhere" })])).toBeNull();
  });

  it("should refuse a record for another home", () => {
    expect(withRecords([record({ requestId: fixture.other.id })])).toBeNull();
  });

  it("should refuse a record that two marked stores both answer", () => {
    const site = siteWith(code(), fixture.index);
    expect(withRecords([record()], [site, site])).toBeNull();
  });

  it("should refuse a record whose store is still in place but unmarked", () => {
    const unmarked = code().map((instruction, at) => {
      if (at !== fixture.index) return instruction;
      const { earlyWrite: _marker, ...plain } = instruction;
      return plain;
    });
    expect(withRecords([record()], [siteWith(unmarked, fixture.index)])).toBeNull();
  });
});

describe("finding the stores written early", () => {
  it("should group each marked home store under the home it writes", () => {
    const sites = earlyWriteSites(fixture.program.functions);
    expect(sites.get(fixture.request.id)?.map((site) => site.index)).toContain(fixture.index);
  });

  it("should ignore a marker on an instruction that no longer stores into a home", () => {
    const block = fixture.body.blocks[0]!;
    const plain = block.instructions.find((instruction) => instruction.operand?.kind === "label")!;
    const body: MachineFunction = {
      ...fixture.body,
      blocks: [
        {
          ...block,
          instructions: [{ ...plain, earlyWrite: { through: plain.source! } }],
        },
      ],
    };
    expect([...earlyWriteSites([body]).keys()]).toEqual([]);
  });
});

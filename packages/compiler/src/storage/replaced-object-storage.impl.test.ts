import { afterEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { blockBytes } from "../layout/c64-layout-objects.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import * as lifetimes from "../semantic/local-storage-lifetimes.js";
import type { EarlyWriteObligation } from "./early-write-occupancy.js";
import { logicalStorageForLowering, projectMachineStorage } from "./selection.js";
import type { StorageRequest } from "./storage-types.js";

/**
 * The cleanup can compute a field's value straight into a record, a little before the source
 * starts to build that record. It may do so only while the record's bytes belong to the record,
 * so it has to work with the wider life. Storage may still use the shorter one, extended back to
 * the first value that was computed early.
 */

/**
 * The cleanup computes fields of `early` and `read` into them, and only copies those of `plain`.
 * In `early` it moves whole words, which gains the most. In `read` each value is stored where it
 * was read, right before the record is built.
 */
const SOURCE = `module Game;
struct Span{low:word;high:word;tag:byte;}
place(at:$C200) let log:word[64];
place(at:$C280) let count:byte=0;
function note(value:word):void{log[count]=value;count+=1;}
function build(entry:word):void{
let early:Span={low:peekw(entry+16)+5,high:peekw(entry+20),tag:peek(entry+36)};
note(early.tag);note(early.low+early.high);note(early.high);}
function copy():void{
poke($C290,1);
let plain:Span={low:$1234,high:$5678,tag:9};
pokew($C292,plain.low+plain.high);poke($C294,plain.tag);pokew($C296,plain.high);}
function fetch():void{
poke($C2B0,1);
let read:Span={low:peekw($C310),high:peekw($C312),tag:peek($C314)};
pokew($C2B2,read.low+read.high);poke($C2B4,read.tag);
poke($C2B8,2);}
function main():void{build($C0C0);build($C0C4);copy();fetch();}`;

const fixture = () => effectFixture(SOURCE, "size", false, "original", undefined, true);

/** Whether a binding is the record of this name. */
const isRecord = (binding: StorageRequest["binding"], name: string) =>
  binding !== null && SOURCE.slice(binding.span.start, binding.span.end).startsWith(`let ${name}:`);

/** Build the program and read what became of its records. */
function build() {
  const input = fixture();
  const { program } = input.checked;
  const { layout, certificate } = input.candidate.shared;
  const blocks = layout.program.functions.flatMap((fn) => fn.blocks);
  const wide = lifetimes.deriveLocalStorageLifetimes(program);
  const short = lifetimes.deriveReplacedObjectLifetimes(program);
  /** Source text of the first operation at which a life has begun. */
  const textAt = (liveAt: readonly { readonly block: string; readonly operation: number }[]) => {
    const [{ block, operation }] = [...liveAt].sort((a, b) => a.operation - b.operation) as [
      (typeof liveAt)[number],
    ];
    const found = program.semantic.functions
      .flatMap((fn) => fn.blocks)
      .find(({ id }) => id === block)!.operations[operation]!;
    return SOURCE.slice(found.span.start, found.span.end);
  };
  const record = (name: string) => {
    const request = certificate.inventory.requests.find(({ binding }) => isRecord(binding, name))!;
    const key = bindingIdentityKey(request.binding!);
    return {
      stored: request.lifetime.liveAt.length,
      text: textAt(request.lifetime.liveAt),
      wide: wide.get(key)!.liveAt.length,
      short: short.get(key)!.liveAt.length,
    };
  };
  return {
    bytes: blocks.reduce((sum, block) => sum + blockBytes(block)!, 0),
    record,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("a record that begins where a complete new object is built", () => {
  it("should begin at the first field that was stored into it early", () => {
    const life = build().record("read");
    // Longer than the shorter life by the stores before the record is built, and by nothing else.
    expect(life.stored).toBeGreaterThan(life.short);
    expect(life.stored).toBeLessThan(life.wide);
    expect(life.text).toMatch(/^peekw\(\$C310\)/u);
  });

  it("should mark those stores as needed for the shorter life only", () => {
    const { lowered, shared } = fixture().candidate;
    const { id } = shared.certificate.inventory.requests.find(({ binding }) =>
      isRecord(binding, "read"),
    )!;
    const marks = lowered.program.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .filter(({ operand }) => operand?.kind === "storage" && operand.requestId === id)
      .flatMap(({ earlyWrite }) => earlyWrite ?? []);
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every(({ shorterOnly }) => shorterOnly === true)).toBe(true);
  });

  it("should get the shorter life in storage when no field was", () => {
    const life = build().record("plain");
    expect(life.short).toBeLessThan(life.wide);
    expect(life.stored).toBe(life.short);
  });

  it.each([
    { shorterOnly: true, keeps: "the sealed life" },
    { shorterOnly: undefined, keeps: "the whole function" },
  ])(
    "should keep $keeps when a record of an early store finds no store (shorter only: $shorterOnly)",
    ({ shorterOnly }) => {
      const { loweringInput, candidate, checked } = fixture();
      const { lowered } = candidate;
      if (loweringInput === undefined || !("binder" in lowered)) throw new Error("Missing input");
      const canonical = logicalStorageForLowering(loweringInput);
      if (canonical === null) throw new Error("Missing logical storage");
      const { functions, startup, requiredStorage } = lowered.program;
      const request = canonical.requests.find(({ binding }) => isRecord(binding, "read"))!;
      const lost = functions
        .flatMap((fn) =>
          fn.blocks.flatMap((block) => block.instructions.map((one) => ({ fn, one }))),
        )
        .find(
          ({ one: { operand } }) => operand?.kind === "storage" && operand.requestId === request.id,
        )!;
      const record: EarlyWriteObligation = {
        body: lost.fn.id,
        requestId: request.id,
        offset: 0,
        store: checked.program.semantic.functions[0]!.id.span,
        through: lost.one.source!,
        ...(shorterOnly && { shorterOnly }),
      };
      const projected = projectMachineStorage(
        loweringInput,
        canonical,
        functions,
        startup,
        requiredStorage,
        undefined,
        undefined,
        [record],
      );
      if (projected.kind !== "complete") throw new Error(projected.reason);
      const life = projected.inventory.requests.find(({ id }) => id === request.id)!.lifetime;
      const sealed = lifetimes
        .deriveLocalStorageLifetimes(loweringInput.sourceFacts!.program)
        .get(bindingIdentityKey(request.binding!))!;
      expect(sealed.liveAt.length).toBeLessThan(request.lifetime.liveAt.length);
      expect(life.liveAt).toHaveLength(
        shorterOnly ? sealed.liveAt.length : request.lifetime.liveAt.length,
      );
    },
  );

  it("should not stop the cleanup from computing the field early, which costs code", () => {
    const now = build();
    // What happens when the cleanup is given the shorter life as well.
    const { deriveLocalStorageLifetimes } = lifetimes;
    vi.spyOn(lifetimes, "deriveLocalStorageLifetimes").mockImplementation((program) =>
      deriveLocalStorageLifetimes(program, true),
    );
    const lost = build();
    // Each of the two words now takes a detour through a temporary.
    expect(lost.bytes - now.bytes).toBeGreaterThanOrEqual(20);
  });
});

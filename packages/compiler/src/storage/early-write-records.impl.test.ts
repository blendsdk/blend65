import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction, MachineInstruction } from "../machine/machine-types.js";
import type { SourceSpan } from "../project/types.js";
import { closeStorage } from "./closure.js";
import type { EarlyWriteObligation } from "./early-write-occupancy.js";
import { logicalStorageForLowering, projectMachineStorage } from "./selection.js";
import type { StorageHome } from "./storage-types.js";

/**
 * A store the cleanup moved earlier must keep its home occupied over the whole
 * stretch it moved across, even when a later pass drops the instruction's
 * marker. These tests take a real optimized lowering, edit its code the way a
 * marker-dropping pass would, and run the real storage projection and closure
 * on it.
 *
 * In each program `d` is read once early, is dead in the middle and is then
 * overwritten with a computed value. The cleanup stores that value straight
 * into `d`. The test moves that early store back to `d`'s read, so both ends of
 * the stretch are positions `d` already occupies and only the middle is not.
 * Something else lives in the middle: a local `q`, or a called body's own
 * local. Without the extra occupancy, storage may give it `d`'s bytes.
 */

/** `q` lives only between `d`'s read and its overwrite. */
const LOCAL = `module Game;
let result: word;
function early(): void {
  let d: word = peekw($C010);
  poke($C030, byte(d));
  let q: word = peekw($C020);
  poke($C031, byte(q));
  poke($C032, byte(q >> 8));
  d = peekw($C012) + 1;
  result = d;
}
function main(): void { early(); }`;

/** A called body with its own local runs between `d`'s read and its overwrite. */
const CALL = `module Game;
let result: word;
function touch(): void {
  let t: word = peekw($C1F0);
  poke($C1F2, byte(t));
  poke($C1F3, byte(t >> 8));
}
function early(): void {
  let d: word = peekw($C010);
  poke($C030, byte(d));
  touch();
  d = peekw($C012) + 1;
  result = d;
}
function main(): void { early(); }`;

/** One optimized lowering and the pieces of it the tests edit. */
function scenario(source: string) {
  const fixture = effectFixture(source, "size", false, "original", undefined, true);
  const input = fixture.loweringInput;
  if (input === undefined) throw new Error("Missing lowering input");
  const lowered = fixture.candidate.lowered;
  if (!("binder" in lowered)) throw new Error("Missing closed lowering");
  const body = lowered.program.functions.find((fn) => fn.sourceName?.endsWith(".early"));
  if (body === undefined) throw new Error("Missing body");
  return { input, lowered, body };
}

/** Key one source span by its text range. */
const spanText = (span: SourceSpan | null) => (span === null ? "" : `${span.start}:${span.end}`);

/** The request a plain storage operand names, or an empty string. */
const requestOf = (instruction: MachineInstruction) =>
  instruction.operand?.kind === "storage" ? instruction.operand.requestId : "";

/** The source text one span covers. */
const textOf = (source: string, span: SourceSpan) => source.slice(span.start, span.end);

/**
 * The lowering with `d`'s early stores moved back to `d`'s own read, as two
 * records the cleanup would keep for them, and the homes of `d` and the value
 * living in the middle after projection and closure.
 */
function closedHomes(
  source: string,
  middle: (body: MachineFunction, functions: readonly MachineFunction[]) => string,
  edit: { readonly marker: boolean; readonly records: boolean },
) {
  const { input, lowered, body } = scenario(source);
  const code = body.blocks[0]!.instructions;
  const moved = code.filter((instruction) => instruction.earlyWrite !== undefined);
  const d = requestOf(moved.find((instruction) => instruction.opcode === "sta")!);
  const early = moved.filter((instruction) => requestOf(instruction) === d);
  expect(early.map((instruction) => instruction.operand)).toHaveLength(2);
  // `d`'s read feeds the first poke; the early stores now follow it under its span.
  const read = code.findIndex(
    (instruction) =>
      instruction.operand?.kind === "absolute" && instruction.operand.value === 0xc030,
  );
  const span = code[read]!.source!;
  expect(textOf(source, span)).toBe("poke($C030, byte(d))");
  const shifted = early.map((instruction) => {
    const { earlyWrite, ...plain } = instruction;
    return Object.freeze({ ...(edit.marker ? { earlyWrite } : {}), ...plain, source: span });
  });
  const rest = code.filter((instruction) => !early.includes(instruction));
  const at = rest.indexOf(code[read]!) + 1;
  const instructions = [...rest.slice(0, at), ...shifted, ...rest.slice(at)];
  const edited: MachineFunction = Object.freeze({
    ...body,
    blocks: Object.freeze([
      Object.freeze({ ...body.blocks[0]!, instructions: Object.freeze(instructions) }),
      ...body.blocks.slice(1),
    ]),
  });
  const functions = lowered.program.functions.map((fn) => (fn === body ? edited : fn));
  const records: EarlyWriteObligation[] = early.map((instruction) =>
    Object.freeze({
      body: body.id,
      requestId: d,
      offset: instruction.operand?.kind === "storage" ? (instruction.operand.offset ?? 0) : 0,
      store: span,
      through: instruction.earlyWrite!.through,
    }),
  );
  const initial = logicalStorageForLowering(input);
  if (initial === null) throw new Error("Missing logical storage");
  const projection = projectMachineStorage(
    input,
    initial,
    functions,
    lowered.program.startup,
    lowered.program.requiredStorage,
    undefined,
    undefined,
    edit.records ? records : [],
  );
  if (projection.kind !== "complete") throw new Error(projection.reason);
  const closed = closeStorage(projection.inventory, input.profile.storage, lowered.binder);
  if (closed.kind !== "complete") throw new Error(JSON.stringify(closed));
  const home = (id: string) => {
    const found = closed.placement.homes.find((entry) => entry.requestId === id);
    if (found === undefined) throw new Error(`Missing home for ${id}`);
    return found;
  };
  const other = middle(body, functions);
  return { d: home(d), other: home(other), span: spanText(span) };
}

/** `q`, found by the store that fills it. */
const localQ = (body: MachineFunction) => {
  const fill = body.blocks[0]!.instructions.find(
    (instruction) =>
      instruction.earlyWrite !== undefined &&
      requestOf(instruction) !== "" &&
      !requestOf(instruction).startsWith("machine:"),
  );
  return requestOf(fill!);
};

/** `touch`'s own local, found by the first home store in its body. */
const calleeLocal = (_body: MachineFunction, functions: readonly MachineFunction[]) => {
  const touch = functions.find((fn) => fn.sourceName?.endsWith(".touch"));
  const store = touch?.blocks
    .flatMap((block) => block.instructions)
    .find(
      (instruction) =>
        ["sta", "stx"].includes(instruction.opcode) &&
        requestOf(instruction) !== "" &&
        !requestOf(instruction).startsWith("machine:"),
    );
  if (store === undefined) throw new Error("Missing callee local");
  return requestOf(store);
};

/** Whether two homes share any byte. */
const overlap = (left: StorageHome, right: StorageHome) =>
  left.address < right.address + right.bytes && right.address < left.address + left.bytes;

describe("a moved store whose marker a later pass dropped", () => {
  describe("with another local living between the two ends", () => {
    it("should keep the local apart from the home while the marker stays", () => {
      const { d, other } = closedHomes(LOCAL, localQ, { marker: true, records: true });
      expect(overlap(d, other)).toBe(false);
    });

    it("should keep the local apart once the marker is gone and the record remains", () => {
      const { d, other } = closedHomes(LOCAL, localQ, { marker: false, records: true });
      expect(overlap(d, other)).toBe(false);
    });

    it("should keep the local apart even when nothing records the move", () => {
      // Both ends are occupied and nothing says that the middle is. Storage used to look at the
      // ends only, and gave the bytes to the local. Now it follows the value through the
      // finished code, from its read back to its store, and finds the middle by itself.
      const { d, other } = closedHomes(LOCAL, localQ, { marker: false, records: false });
      expect(overlap(d, other)).toBe(false);
    });
  });

  describe("with a call between the two ends", () => {
    it("should keep the called body's local apart while the marker stays", () => {
      const { d, other } = closedHomes(CALL, calleeLocal, { marker: true, records: true });
      expect(overlap(d, other)).toBe(false);
    });

    it("should keep the called body's local apart once the marker is gone", () => {
      const { d, other } = closedHomes(CALL, calleeLocal, { marker: false, records: true });
      expect(overlap(d, other)).toBe(false);
    });

    it("should keep the called body's local apart even when nothing records the move", () => {
      // The call lies between the store and the read of the value. Storage used to miss that
      // without a record; following the value through the finished code, it meets the call.
      const { d, other } = closedHomes(CALL, calleeLocal, { marker: false, records: false });
      expect(overlap(d, other)).toBe(false);
    });
  });
});

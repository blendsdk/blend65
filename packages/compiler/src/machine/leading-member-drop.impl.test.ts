import { describe, expect, it } from "vitest";
import type { MemoryWriteOperation, SemanticOperation } from "../semantic/operations.js";
import { machineInstruction } from "./lower-control.js";
import { withoutLeadingMember } from "./lower-memory.js";
import { appendScalarPrefix } from "./lower-scalar.js";
import type { MachineInstruction, MachineObserverOrigin } from "./machine-types.js";
import { BYTE, selectedProfile, sourceBinding, sourceSpan } from "./lowering-test-support.js";

/**
 * The repeated-read shortcut drops the leading load of a selected sequence.
 * When that load is the setup member of a raw write, every later member of the
 * same write must move down one position and the write's length must shrink,
 * or the final check reads the gap as a missing access.
 */
const cpu = selectedProfile().cpu;
const span = sourceSpan(7100);
const write: MemoryWriteOperation = {
  kind: "memory-write",
  address: "address",
  value: "value",
  width: 1,
  byteOrder: "low-first",
  volatile: true,
  span,
};
const other: MemoryWriteOperation = { ...write, span: sourceSpan(7200) };
const assignment: SemanticOperation = {
  kind: "binary",
  result: "sum",
  operator: "+",
  left: "a",
  right: "b",
  type: BYTE,
  integer: null,
  span,
};

/** One raw association; `byte` is the volatile access order, null for setup. */
function raw(
  position: number,
  length: number,
  byte: number | null = null,
  operation: MemoryWriteOperation = write,
): MachineObserverOrigin {
  return { kind: "raw", operation, recipe: "raw-fixed", position, length, byte };
}

/** A plain load of a private home carrying the given associations. */
function setup(...observerOrigins: MachineObserverOrigin[]): MachineInstruction {
  return {
    ...machineInstruction(cpu, "lda", "storage", { kind: "storage", requestId: "home" }, [], span),
    observerOrigins,
  };
}

/** The volatile store that performs the write. */
function access(...observerOrigins: MachineObserverOrigin[]): MachineInstruction {
  return {
    ...machineInstruction(
      cpu,
      "sta",
      "absolute",
      { kind: "absolute", value: 0xd020 },
      [
        {
          kind: "write",
          address: { kind: "absolute", value: 0xd020 },
          width: 1,
          volatile: true,
          order: 0,
        },
      ],
      span,
    ),
    observerOrigins,
  };
}

/** Positions and lengths of every raw association of `operation`, in order. */
function numbering(
  instructions: readonly MachineInstruction[],
  operation: MemoryWriteOperation = write,
): readonly (readonly [number, number])[] {
  return instructions.flatMap(({ observerOrigins }) =>
    (observerOrigins ?? [])
      .filter((origin) => origin.operation === operation)
      .map((origin) => [origin.position, origin.length] as const),
  );
}

describe("dropping the leading member of a raw sequence", () => {
  it("renumbers three remaining members of the same write from zero", () => {
    const selected = [setup(raw(0, 4)), setup(raw(1, 4)), setup(raw(2, 4)), access(raw(3, 4, 0))];
    const instructions: MachineInstruction[] = [];
    appendScalarPrefix(instructions, selected, assignment, false, true);
    expect(instructions.map(({ opcode }) => opcode)).toEqual(["lda", "lda", "sta"]);
    expect(numbering(instructions)).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
    // The access keeps its volatile byte and its memory effect.
    expect(instructions.at(-1)!.observerOrigins![0]!.byte).toBe(0);
    expect(instructions.at(-1)!.memory).toEqual(selected.at(-1)!.memory);
  });

  it("leaves associations of another operation as they are", () => {
    const selected = [setup(raw(0, 2)), access(raw(1, 2, 0), raw(4, 6, null, other))];
    const remaining = withoutLeadingMember(selected);
    expect(numbering(remaining)).toEqual([[0, 1]]);
    expect(numbering(remaining, other)).toEqual([[4, 6]]);
  });

  it("keeps the sequence whole when its last member lies outside the selection", () => {
    // Position 2 of 3 was emitted elsewhere; renumbering only position 1 would
    // leave that member at the old length.
    const selected = [setup(raw(0, 3)), setup(raw(1, 3))];
    expect(withoutLeadingMember(selected)).toBe(selected);
  });

  it("keeps the sequence whole when the rest repeats one position and misses another", () => {
    const selected = [setup(raw(0, 3)), setup(raw(2, 3)), access(raw(2, 3, 0))];
    expect(withoutLeadingMember(selected)).toBe(selected);
  });

  it("never drops a leading member that performs a volatile access", () => {
    const selected = [access(raw(0, 2, 0)), access(raw(1, 2, 1))];
    expect(withoutLeadingMember(selected)).toBe(selected);
    const instructions: MachineInstruction[] = [];
    appendScalarPrefix(instructions, selected, assignment, false, true);
    expect(instructions).toEqual(selected);
  });

  it("leaves typed associations alone, since they count effective bytes only", () => {
    const load: MachineObserverOrigin["operation"] = {
      kind: "load",
      result: "loaded",
      place: { root: sourceBinding(7300), path: [] },
      type: BYTE,
      integer: null,
      span,
    };
    const typed = (position: number): MachineObserverOrigin => ({
      kind: "typed",
      operation: load,
      recipe: "typed-fixed",
      position,
      length: 2,
      byte: position,
    });
    const selected = [setup(raw(0, 2), typed(0)), access(raw(1, 2, 0), typed(1))];
    const remaining = withoutLeadingMember(selected);
    expect(numbering(remaining)).toEqual([[0, 1]]);
    expect(remaining[0]!.observerOrigins![1]).toBe(selected[1]!.observerOrigins![1]);
  });

  it("never drops a volatile access, even without a raw association", () => {
    const selected = [access(), setup()];
    expect(withoutLeadingMember(selected)).toBe(selected);
  });

  it("never drops a leading member recorded as an effective byte", () => {
    const selected = [setup(raw(0, 2, 0)), access(raw(1, 2, 1))];
    expect(withoutLeadingMember(selected)).toBe(selected);
  });

  it("keeps the remaining instructions themselves when nothing is numbered", () => {
    const plain = machineInstruction(cpu, "clc", "implied", null);
    const selected = [setup(), plain];
    const remaining = withoutLeadingMember(selected);
    expect(remaining).toEqual([plain]);
    expect(remaining[0]).toBe(plain);
  });
});

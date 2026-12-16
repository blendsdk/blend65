import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction, MachineInstruction } from "../machine/machine-types.js";
import { borrowedFieldAccess, stagesClosed } from "./size-observer-borrowed-field.js";
import { body, side } from "./size-observer-complement-field-layout.js";
import { matchLowByteReadInputs } from "./size-observer-low-byte-read-inputs.js";
import type { Item } from "./size-observer-complement-field-layout.js";

/** The real input library reads two borrowed snapshot fields through one staged pointer. */
const SAVED = readFileSync(
  new URL("../../../../test/rd05/fixtures/input-saved-caller.blend", import.meta.url),
  "utf8",
);
const READER = "c64.input.snapshotCompatible";

/** Field byte offset named by a typed read's own source place. */
function fieldOffset(item: Item): number {
  const origin = item.source.observerOrigins?.find((value) => value.kind === "typed");
  const place = origin?.kind === "typed" ? origin.operation : undefined;
  if (place?.kind !== "load") throw new Error("Expected a typed field read");
  let type = place.place.rootType,
    offset = 0;
  for (const part of place.place.path) {
    if (part.kind !== "field" || type?.kind !== "struct") break;
    const field = type.fields.find((value) => value.name === part.name)!;
    offset += field.offset;
    type = field.type;
  }
  return offset;
}

/**
 * Bind the original reader, optionally inserting identical instructions into
 * its symbolic and placed entry block before instruction `at`.
 */
function reader(insert?: {
  at: number;
  block?: number;
  instructions: (fn: MachineFunction, physical: boolean) => MachineInstruction[];
}) {
  const input = effectFixture(SAVED, "size", false, "low-byte");
  const packet = [
    ...input.candidate.lowered.program.storageSelection!.sourceFacts.functions.values(),
  ].find((value) => value.function.name === READER)!;
  const edit = (functions: readonly MachineFunction[], physical: boolean) =>
    functions.map((fn) =>
      fn.sourceFunction !== packet.function.id || insert === undefined
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block, index) =>
              index !== (insert.block ?? 0)
                ? block
                : {
                    ...block,
                    instructions: [
                      ...block.instructions.slice(0, insert.at),
                      ...insert.instructions(fn, physical),
                      ...block.instructions.slice(insert.at),
                    ],
                  },
            ),
          },
    );
  const shared = {
    ...input.reference.shared,
    layout: {
      ...input.reference.shared.layout,
      program: {
        ...input.reference.shared.layout.program,
        functions: edit(input.reference.shared.layout.program.functions, true),
      },
    },
  };
  const pair = body(
    side(shared, edit(input.reference.checked.lowered.program.functions, false)),
    packet.function.id,
    packet.function,
  );
  if (pair === null) throw new Error("Expected the bound original reader");
  const formal = [...pair.view.requests.values()].find(
    (value) =>
      value.owner === packet.function.id &&
      value.binding === [...packet.storage!.parameters.values()][0]!.parameter,
  )!;
  const reads = pair.items.filter(
    (item) =>
      item.block === pair.actual.blocks[0] &&
      item.source.opcode === "lda" &&
      item.source.operand?.kind === "indirect-y",
  );
  return { input, pair, formal, reads, cpu: input.checked.profile.cpu, packet };
}

describe("borrowed field stage recognition", () => {
  it("shares one stage between both entry reads and selects each byte with Y", () => {
    const { pair, formal, reads, cpu } = reader();
    expect(reads).toHaveLength(2);
    const [first, second] = reads.map((read) =>
      borrowedFieldAccess(cpu, pair, read, formal.id, fieldOffset(read)),
    );
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second!.stage.map(({ key }) => key)).toEqual(first!.stage.map(({ key }) => key));
    expect(first!.reads.slice(0, 2)).toEqual(reads);
    expect(first!.select.map(({ source }) => source.opcode)).toEqual(["ldy"]);
    expect(second!.select).toHaveLength(1);
    expect(second!.select[0]).not.toBe(first!.select[0]);
  });

  it("keeps a shared stage unless every read it serves is replaced", () => {
    const { pair, formal, reads, cpu } = reader();
    const access = borrowedFieldAccess(cpu, pair, reads[0]!, formal.id, fieldOffset(reads[0]!))!;
    const replaced = (items: readonly Item[]) =>
      new Map(items.map((item) => [item.key, `${item.key}'`] as const));
    expect(access.reads.length).toBeGreaterThanOrEqual(2);
    expect(stagesClosed(pair, [access], replaced([reads[0]!]))).toBe(false);
    expect(stagesClosed(pair, [access], replaced(access.reads.slice(1)))).toBe(false);
    expect(stagesClosed(pair, [access], replaced(access.reads))).toBe(true);
  });

  it("rejects the wrong field offset for the same staged read", () => {
    const { pair, formal, reads, cpu } = reader();
    const offset = fieldOffset(reads[0]!);
    expect(borrowedFieldAccess(cpu, pair, reads[0]!, formal.id, offset + 1)).toBeNull();
    expect(borrowedFieldAccess(cpu, pair, reads[0]!, formal.id, offset + 256)).toBeNull();
  });

  it("rejects a Y use between the removed Y selection and its read", () => {
    const plain = reader();
    const at = plain.reads[0]!.index;
    const { pair, formal, reads, cpu } = reader({
      at,
      instructions: () => [
        machineInstruction(plain.input.checked.profile.cpu, "tya", "implied", null),
      ],
    });
    expect(borrowedFieldAccess(cpu, pair, reads[0]!, formal.id, fieldOffset(reads[0]!))).toBeNull();
  });

  it("rejects a stage whose value crossed a call before the read", () => {
    const plain = reader();
    const at = plain.reads[0]!.index - 1;
    const { pair, formal, reads, cpu } = reader({
      at,
      instructions: (fn) => [
        machineInstruction(plain.input.checked.profile.cpu, "jsr", "absolute", {
          kind: "label",
          label: fn.id,
        }),
      ],
    });
    expect(borrowedFieldAccess(cpu, pair, reads[0]!, formal.id, fieldOffset(reads[0]!))).toBeNull();
  });

  it("treats any other write to a pointer byte, including an address alias, as unproved", () => {
    const plain = reader();
    const operand = plain.reads[0]!.source.operand;
    if (operand?.kind !== "indirect-y") throw new Error("Expected an indirect field read");
    const home = plain.pair.view.homes.get(operand.requestId)!.address;
    const alias = (address: number) =>
      reader({
        at: plain.reads[0]!.index - 1,
        instructions: () => [
          machineInstruction(plain.cpu, "inc", "zero-page", { kind: "absolute", value: address }),
        ],
      });
    for (const target of [home, home + 1]) {
      const { pair, formal, reads, cpu } = alias(target);
      expect(
        borrowedFieldAccess(cpu, pair, reads[0]!, formal.id, fieldOffset(reads[0]!)),
        `INC $${target.toString(16)}`,
      ).toBeNull();
    }
    const control = alias(home === 0xfb ? 0xfd : 0xfb);
    expect(
      borrowedFieldAccess(
        control.cpu,
        control.pair,
        control.reads[0]!,
        control.formal.id,
        fieldOffset(control.reads[0]!),
      ),
      "an unrelated zero-page write keeps the proof",
    ).not.toBeNull();
  });

  it("keeps the stage for a retained byte read after a partial rewrite or an indirect store", () => {
    const plain = reader();
    const operand = plain.reads[1]!.source.operand;
    if (operand?.kind !== "indirect-y") throw new Error("Expected an indirect field read");
    const pointer = operand.requestId,
      home = plain.pair.view.homes.get(pointer)!.address;
    const byte = (opcode: string, offset: number, physical: boolean) =>
      physical
        ? machineInstruction(plain.cpu, opcode, "zero-page", {
            kind: "absolute",
            value: home + offset,
          })
        : machineInstruction(plain.cpu, opcode, "storage", {
            kind: "storage",
            requestId: pointer,
            offset,
          });
    const variants = {
      "partial rewrite only": (physical: boolean) => [byte("sta", 0, physical)],
      "partial rewrite then high-byte read": (physical: boolean) => [
        byte("sta", 0, physical),
        byte("lda", 1, physical),
      ],
      "indirect store through the pointer": (physical: boolean) => [
        physical
          ? machineInstruction(plain.cpu, "sta", "indirect-indexed-y", {
              kind: "absolute",
              value: home,
            })
          : machineInstruction(plain.cpu, "sta", "indirect-indexed-y", {
              kind: "indirect-y",
              requestId: pointer,
              offset: 0,
            }),
      ],
    };
    const closed = Object.fromEntries(
      Object.entries(variants).map(([name, instructions]) => {
        const { pair, formal, reads, cpu } = reader({
          at: plain.reads[1]!.index + 1,
          instructions: (_fn, physical) => instructions(physical),
        });
        const access = borrowedFieldAccess(
          cpu,
          pair,
          reads[0]!,
          formal.id,
          fieldOffset(reads[0]!),
        )!;
        const indirect = access.reads.filter(
          (item) => item.source.opcode === "lda" && item.source.mode === "indirect-indexed-y",
        );
        return [
          name,
          stagesClosed(
            pair,
            [access],
            new Map(indirect.map((item) => [item.key, `${item.key}'`] as const)),
          ),
        ];
      }),
    );
    expect(closed).toEqual({
      "partial rewrite only": true,
      "partial rewrite then high-byte read": false,
      "indirect store through the pointer": false,
    });
  });

  it("reports the staged page and Y selection to the bus envelope", () => {
    const { input, pair, reads, packet } = reader();
    const after = body(
      side(input.candidate.shared, input.candidate.lowered.program.functions),
      packet.function.id,
      packet.function,
    )!;
    const witnesses = matchLowByteReadInputs(input, packet, pair, after, new Map());
    if (typeof witnesses === "string") throw new Error(witnesses);
    for (const read of reads) {
      const witness = witnesses.before.find((access) => access.item === read)!;
      const selected = fieldOffset(read) & 255;
      expect(selected).toBeGreaterThan(0);
      expect(witness.index).toEqual({ start: selected, end: selected });
      expect(witness.pointees).toHaveLength(1);
      expect(witness.pointees![0]!.start).toBe(witness.pointees![0]!.end);
    }
  });

  it("treats an indirect store as a possible pointer write even with a typed origin", () => {
    const plain = reader();
    const operand = plain.reads[0]!.source.operand;
    if (operand?.kind !== "indirect-y") throw new Error("Expected an indirect field read");
    const home = plain.pair.view.homes.get(operand.requestId)!.address;
    const origins = plain.reads[0]!.source.observerOrigins;
    const proved = (instructions: (physical: boolean) => MachineInstruction[]) => {
      const { pair, formal, reads, cpu } = reader({
        at: plain.reads[0]!.index - 1,
        instructions: (_fn, physical) => instructions(physical),
      });
      return borrowedFieldAccess(cpu, pair, reads[0]!, formal.id, fieldOffset(reads[0]!)) !== null;
    };
    const store = (physical: boolean) => ({
      ...machineInstruction(
        plain.cpu,
        "sta",
        "indirect-indexed-y",
        physical
          ? { kind: "absolute", value: home }
          : { kind: "indirect-y", requestId: operand.requestId, offset: 0 },
      ),
      ...(origins === undefined ? {} : { observerOrigins: origins }),
    });
    expect(
      proved((physical) => [store(physical)]),
      "typed indirect store",
    ).toBe(false);
    expect(
      proved(() => [machineInstruction(plain.cpu, "nop", "implied", null)]),
      "an instruction without memory access keeps the proof",
    ).toBe(true);
  });

  it("keeps earlier definitions across an indexed or merely possible pointer write", () => {
    const plain = reader();
    const operand = plain.reads[1]!.source.operand;
    if (operand?.kind !== "indirect-y") throw new Error("Expected an indirect field read");
    const pointer = operand.requestId,
      home = plain.pair.view.homes.get(pointer)!.address;
    const lowRead = (physical: boolean) =>
      physical
        ? machineInstruction(plain.cpu, "lda", "zero-page", { kind: "absolute", value: home })
        : machineInstruction(plain.cpu, "lda", "storage", {
            kind: "storage",
            requestId: pointer,
            offset: 0,
          });
    const indexX = machineInstruction(plain.cpu, "ldx", "immediate", {
      kind: "immediate",
      value: 1,
    });
    const namedIndexed = (physical: boolean) =>
      machineInstruction(
        plain.cpu,
        "sta",
        "absolute-x",
        physical
          ? { kind: "absolute", value: home }
          : { kind: "storage", requestId: pointer, offset: 0 },
      );
    const zeroPageIndexed = () =>
      machineInstruction(plain.cpu, "sta", "zero-page-x", { kind: "absolute", value: 0 });
    const closed = (instructions: (physical: boolean) => MachineInstruction[]) => {
      const { pair, formal, reads, cpu } = reader({
        at: plain.reads[1]!.index + 1,
        instructions: (_fn, physical) => instructions(physical),
      });
      const access = borrowedFieldAccess(cpu, pair, reads[0]!, formal.id, fieldOffset(reads[0]!))!;
      const indirect = access.reads.filter(
        (item) => item.source.opcode === "lda" && item.source.mode === "indirect-indexed-y",
      );
      return stagesClosed(
        pair,
        [access],
        new Map(indirect.map((item) => [item.key, `${item.key}'`] as const)),
      );
    };
    expect(
      closed((physical) => [indexX, namedIndexed(physical)]),
      "indexed write only",
    ).toBe(true);
    expect(
      closed((physical) => [indexX, namedIndexed(physical), lowRead(physical)]),
      "STA ptr,X then a retained low-byte read",
    ).toBe(false);
    expect(
      closed(() => [indexX, zeroPageIndexed()]),
      "zero-page indexed write only",
    ).toBe(true);
    expect(
      closed((physical) => [indexX, zeroPageIndexed(), lowRead(physical)]),
      "STA $00,X then a retained low-byte read",
    ).toBe(false);
  });
});

/** A borrowed record read again in a later block: once in an arm, once after the join. */
const INHERITED = `module Game;
struct Rec { a: byte; b: byte; c: byte; }
place(at: $C100) let one: Rec;
place(at: $C110) let two: Rec;
function f(r: const Rec): void {
  poke($C200, r.b);
  if (peek($C300) == 0) { poke($C201, r.b); } else { poke($C203, 0); }
  poke($C202, r.b);
}
function main(): void { one.b = peek($C301); two.b = peek($C302); f(one); f(two); }`;

/**
 * Bind `f` from the reference build after editing one block's instructions in
 * both its symbolic and placed copies, so the binding stays consistent.
 */
function edited(
  changes: Readonly<
    Record<string, (instructions: readonly MachineInstruction[]) => MachineInstruction[]>
  >,
  jumps: Readonly<Record<string, string>> = {},
) {
  const input = effectFixture(INHERITED, "size", false, "low-byte");
  const packet = [
    ...input.candidate.lowered.program.storageSelection!.sourceFacts.functions.values(),
  ].find((value) => value.function.name === "Game.f")!;
  const counts = new Map<string, number>();
  const edit = (functions: readonly MachineFunction[]) =>
    functions.map((fn) =>
      fn.sourceFunction !== packet.function.id
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => {
              const from = Object.keys(jumps).find((key) => block.label.endsWith(key));
              const target =
                from === undefined
                  ? undefined
                  : fn.blocks.find((other) => other.label.endsWith(jumps[from]!))!.label;
              const retargeted =
                target === undefined
                  ? block
                  : {
                      ...block,
                      terminator: {
                        kind: "jump" as const,
                        opcode: "jmp" as const,
                        target,
                        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                      },
                    };
              const suffix = Object.keys(changes).find((key) => block.label.endsWith(key));
              if (suffix === undefined) return retargeted;
              counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
              return { ...retargeted, instructions: changes[suffix]!(block.instructions) };
            }),
          },
    );
  const shared = {
    ...input.reference.shared,
    layout: {
      ...input.reference.shared.layout,
      program: {
        ...input.reference.shared.layout.program,
        functions: edit(input.reference.shared.layout.program.functions),
      },
    },
  };
  const pair = body(
    side(shared, edit(input.reference.checked.lowered.program.functions)),
    packet.function.id,
    packet.function,
  );
  for (const suffix of Object.keys(changes))
    expect(counts.get(suffix), `${suffix} exists in both copies`).toBe(2);
  if (pair === null) throw new Error("Expected the bound reader");
  const parameter = bindingIdentityKey(packet.function.parameters[0]!.id);
  const formal = [...pair.view.requests.values()].find(
    (value) =>
      value.owner === packet.function.id &&
      value.binding !== null &&
      bindingIdentityKey(value.binding) === parameter,
  )!;
  const readIn = (suffix: string) =>
    pair.items.find(
      (item) =>
        item.block.label.endsWith(suffix) &&
        item.source.opcode === "lda" &&
        item.source.operand?.kind === "indirect-y",
    )!;
  return { pair, formal, readIn, cpu: input.checked.profile.cpu };
}

/** Drop the block's own `LDY #k`, leaving Y to come from its predecessors. */
const withoutLdy = (instructions: readonly MachineInstruction[]) =>
  instructions.filter((i) => !(i.opcode === "ldy" && i.mode === "immediate"));

describe("borrowed field Y selected before the read's block", () => {
  it("should accept the arm's read while it still selects its own Y", () => {
    const { pair, formal, readIn, cpu } = edited({});
    const read = readIn(":if-true");
    expect(borrowedFieldAccess(cpu, pair, read, formal.id, fieldOffset(read))).not.toBeNull();
  });

  it("should accept a Y every predecessor selected for the same field", () => {
    const { pair, formal, readIn, cpu } = edited({ ":if-true": withoutLdy });
    const read = readIn(":if-true");
    const access = borrowedFieldAccess(cpu, pair, read, formal.id, fieldOffset(read));
    expect(access).not.toBeNull();
    expect(access!.y).toBe(fieldOffset(read));
    // Nothing in the arm selects Y, so removing the read removes no Y writer.
    expect(access!.select).toEqual([]);
  });

  it("should reject a Y the paths into the block disagree on", () => {
    const cpu = effectFixture(INHERITED, "size", false, "low-byte").checked.profile.cpu;
    const ldy2 = machineInstruction(cpu, "ldy", "immediate", { kind: "immediate", value: 2 });
    // The join keeps no selection of its own; one arm leaves Y=1, the other Y=2.
    const { pair, formal, readIn } = edited({
      ":if-false": (instructions) => [...instructions, ldy2],
      ":if-end": withoutLdy,
    });
    const join = readIn(":if-end");
    expect(borrowedFieldAccess(cpu, pair, join, formal.id, fieldOffset(join))).toBeNull();
  });

  it("should reject a Y at the routine's entry even when a path inside agrees on it", () => {
    const { cpu } = edited({});
    const ldy1 = machineInstruction(cpu, "ldy", "immediate", { kind: "immediate", value: 1 });
    // The last block loops back into the first with Y=1, so only the rule that
    // callers enter the first block with any Y rejects the inherited value.
    const { pair, formal, readIn } = edited(
      { ":entry": withoutLdy, ":if-end": (instructions) => [...instructions, ldy1] },
      { ":if-end": ":entry" },
    );
    const read = readIn(":entry");
    expect(borrowedFieldAccess(cpu, pair, read, formal.id, fieldOffset(read))).toBeNull();
  });

  it("should reject an inherited Y when an operand elsewhere resolves to the block", () => {
    const plain = edited({});
    const target = plain.readIn(":if-true").block.origin!;
    const naming = (value: number) => (instructions: readonly MachineInstruction[]) => [
      machineInstruction(plain.cpu, "lda", "absolute", { kind: "absolute", value }),
      ...instructions,
    ];
    const access = (made: ReturnType<typeof edited>) => {
      const read = made.readIn(":if-true");
      return borrowedFieldAccess(made.cpu, made.pair, read, made.formal.id, fieldOffset(read));
    };
    expect(access(edited({ ":if-true": withoutLdy, ":if-false": naming(target) }))).toBeNull();
    // The same block named as the routine's label plus an offset, as a call into it would be.
    const routine = plain.pair.actual;
    const start = plain.pair.view.labels.get(routine.id)!;
    const intoBlock = (instructions: readonly MachineInstruction[]) => [
      machineInstruction(plain.cpu, "jsr", "absolute", {
        kind: "label",
        label: routine.id,
        offset: target - start,
      }),
      ...instructions,
    ];
    expect(access(edited({ ":if-true": withoutLdy, ":if-false": intoBlock }))).toBeNull();
    // An address that starts no block of the routine changes nothing.
    expect(
      access(edited({ ":if-true": withoutLdy, ":if-false": naming(target + 0x100) })),
    ).not.toBeNull();
  });

  it("should reject a Y at the routine's own entry", () => {
    const { pair, formal, readIn, cpu } = edited({ ":entry": withoutLdy });
    const read = readIn(":entry");
    expect(borrowedFieldAccess(cpu, pair, read, formal.id, fieldOffset(read))).toBeNull();
  });
});

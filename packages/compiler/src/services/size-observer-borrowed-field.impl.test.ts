import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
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

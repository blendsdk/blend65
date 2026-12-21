import { describe, expect, it } from "vitest";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { RELAY_SOURCE as SOURCE, body, borrows, range } from "./forwarded-borrows-test-support.js";

/** Lower real source through the ordinary final-layout path. */
function placed(source = SOURCE): MachineProgram {
  return effectFixture(source, "none", false).reference.shared.layout.program;
}

/** Replace the instructions of one body's entry block. */
function editEntry(
  program: MachineProgram,
  name: string,
  edit: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[],
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) =>
      fn.sourceName !== `Game.${name}`
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block, index) =>
              index === 0 ? { ...block, instructions: edit(block.instructions) } : block,
            ),
          },
    ),
  };
}

/** A direct absolute store or load naming one exact address. */
function at(instruction: MachineInstruction, address: number): MachineInstruction {
  return { ...instruction, operand: { kind: "absolute", value: address } };
}

describe("forwarded borrow recovery", () => {
  it("should inherit every authenticated backing of the relay's own borrow", () => {
    const program = placed();
    const relay = [...borrows(program, "relay").values()];
    const draw = [...borrows(program, "draw").values()];
    expect(relay).toHaveLength(1);
    expect(draw).toHaveLength(1);
    const starts = (borrow: (typeof draw)[number]) =>
      [borrow.range, ...(borrow.range.alternatives ?? [])].map((r) => r.start);
    expect(starts(draw[0]!)).toEqual(starts(relay[0]!));
    // The relay's copy code joins the protected setup alongside the original lender's.
    expect(draw[0]!.setupCode.length).toBeGreaterThan(relay[0]!.setupCode.length);
    expect(range(program)).toMatchObject({ start: 0x4001, length: 128 });
  });

  it("should never prove the store when a lent record has an unmasked writer", () => {
    const program = placed(
      SOURCE.replace("other.row = peek($C103) & 3;", "other.row = peek($C103);"),
    );
    expect(borrows(program, "draw").size).toBe(1);
    expect(range(program)).toBeUndefined();
  });

  it("should refuse a forwarded slot rewritten between entry and the copy", () => {
    const program = placed();
    const [home] = [...borrows(program, "relay").keys()];
    const changed = editEntry(program, "relay", (instructions) => {
      const store = instructions.find((i) => i.opcode === "sta" && i.mode === "absolute");
      if (!store) throw new Error("Expected an absolute store in the relay");
      return [at(store, home!), ...instructions];
    });
    expect(borrows(changed, "draw").size).toBe(0);
    expect(range(changed)).toBeUndefined();
  });

  it("should refuse a copy taken from a borrowed slot of a different type", () => {
    const source = SOURCE.replace(
      "struct Cursor {",
      "struct Pair { left: byte; right: byte; }\nlet pair: Pair = { left: 0, right: 0 };\nstruct Cursor {",
    )
      .replace(
        "function relay(at: const Cursor, value: byte): void {",
        "function relay(spare: const Pair, at: const Cursor, value: byte): void {",
      )
      .replace("relay(cursor, 1);", "relay(pair, cursor, 1);")
      .replace("relay(other, 3);", "relay(pair, other, 3);");
    const program = placed(source);
    const homes = [...borrows(program, "relay").keys()];
    expect(homes).toHaveLength(2);
    expect(borrows(program, "draw").size).toBe(1);
    // Point the copy's loads at the other slot: equal width, different declared type.
    const entry = body(program, "relay").blocks[0]!.instructions;
    const copied = homes.find((home) =>
      entry.some(
        (i) => i.opcode === "lda" && i.operand?.kind === "absolute" && i.operand.value === home,
      ),
    )!;
    const spare = homes.find((home) => home !== copied)!;
    const changed = editEntry(program, "relay", (instructions) =>
      instructions.map((i) =>
        i.opcode === "lda" && i.operand?.kind === "absolute" && i.operand.value === copied
          ? at(i, spare)
          : i.opcode === "lda" && i.operand?.kind === "absolute" && i.operand.value === copied + 1
            ? at(i, spare + 1)
            : i,
      ),
    );
    expect(borrows(changed, "draw").size).toBe(0);
  });

  it("should refuse a copy in a relay that branches back to its own entry symbol", () => {
    const program = placed();
    const relay = body(program, "relay");
    const looping: MachineProgram = {
      ...program,
      functions: program.functions.map((fn) =>
        fn !== relay
          ? fn
          : {
              ...fn,
              blocks: fn.blocks.map((block, index) =>
                index === fn.blocks.length - 1
                  ? {
                      ...block,
                      terminator: {
                        kind: "jump",
                        opcode: "jmp",
                        target: relay.id,
                        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                      },
                    }
                  : block,
              ),
            },
      ),
    };
    // The jump names the body, not its entry block, and would re-run the copy.
    expect(relay.blocks[0]!.label).not.toBe(relay.id);
    expect(borrows(looping, "draw").size).toBe(0);
  });

  it("should refuse a copy taken after another call in the relay", () => {
    const program = placed(
      SOURCE.replace("let other: Cursor", "let ticks: byte = 0;\nlet other: Cursor")
        .replace("function relay(", "function touch(): void { ticks = 1; }\nfunction relay(")
        .replace("  draw(at, value);", "  touch();\n  draw(at, value);"),
    );
    expect(borrows(program, "relay").size).toBe(1);
    expect(borrows(program, "draw").size).toBe(0);
  });

  it("should refuse a copy made for a call outside the relay's entry block", () => {
    // The entry block copies the first record for the first call; the second,
    // conditional call copies a different record whose lender is unbounded.
    const source = SOURCE.replace(
      "let other: Cursor",
      "let wild: Cursor = { column: 0, row: 0 };\nlet other: Cursor",
    )
      .replace(
        "function relay(at: const Cursor, value: byte): void {\n  draw(at, value);\n}",
        "function relay(at: const Cursor, spare: const Cursor, value: byte): void {\n  draw(at, value);\n  if (value == 3) { draw(spare, 2); }\n}",
      )
      .replace("relay(cursor, 1);", "wild.row = peek($C104);\n  relay(cursor, wild, 1);")
      .replace("relay(other, 3);", "relay(other, wild, 3);");
    const program = placed(source);
    expect(borrows(program, "relay").size).toBe(2);
    expect(body(program, "relay").blocks.length).toBeGreaterThan(1);
    expect(range(program)).toBeUndefined();
  });

  it("should refuse an inherited backing that overlaps the callee's own storage", () => {
    const program = placed();
    expect(borrows(program, "draw").size).toBe(1);
    // Move the first record onto one of the callee's own homes. Allocation never
    // does this while the caller is live; the check must still refuse it.
    const draw = body(program, "draw");
    const homes = program.cycleStorage!.homes;
    const own = program
      .certifiedStorage!.filter(
        (request) => bindingIdentityKey(request.owner) === bindingIdentityKey(draw.sourceFunction!),
      )
      .map((request) => homes.find((home) => home.requestId === request.id)!)
      .filter((home) => !borrows(program, "draw").has(home.address));
    expect(own.length).toBeGreaterThan(0);
    const cursor = program.cycleSource!.semantic.globals.find((g) => g.name === "cursor")!;
    const label = bindingLabel("global", cursor.id);
    const moved: MachineProgram = {
      ...program,
      cycleData: program.cycleData!.map(([id, address]) =>
        id === label ? [id, own[0]!.address] : [id, address],
      ),
    };
    expect(borrows(moved, "relay").size).toBe(1);
    expect(borrows(moved, "draw").size).toBe(0);
  });

  it("should combine forwarded backings with a direct local lender", () => {
    const mixed = SOURCE.replace(
      "  relay(other, 3);",
      "  relay(other, 3);\n  let mine: Cursor = { column: 1, row: 1 };\n  draw(mine, 4);",
    );
    const program = placed(mixed);
    const draw = [...borrows(program, "draw").values()];
    expect(draw).toHaveLength(1);
    expect(1 + (draw[0]!.range.alternatives?.length ?? 0)).toBe(3);
    expect(range(program)).toBeDefined();
    const unbounded = placed(
      mixed.replace("cursor.row = peek($C101) & 3;", "cursor.row = peek($C101);"),
    );
    expect(range(unbounded)).toBeUndefined();
  });
});

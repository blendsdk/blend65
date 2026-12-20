import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { externalStoredByte, externalStoredWrites } from "./entry-firmware-writes.js";
import { storedWriterFootprints, storedWriters } from "./entry-stored-writers.js";

/** Real source and final storage; the inserted call tests actual external machine effects. */
function placed(): MachineProgram {
  return effectFixture(
    `module Game;
place(at: $4000) let pixels: byte[64];
let lane: byte = 0;
function main(): void { asm_sei(); asm_nop(); pixels[word(lane) * 16] = 9; }`,
    "none",
    false,
  ).reference.shared.layout.program;
}

/** Replace one physical NOP with an external call and its required explicit binary-mode reset. */
function called(program: MachineProgram, address: number, clear = true): MachineProgram {
  let count = 0;
  const functions = program.functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instructions: block.instructions.flatMap((i) => {
        if (i.opcode !== "nop") return [i];
        count++;
        return [
          machineInstruction(
            NMOS_6510,
            "jsr",
            "absolute",
            { kind: "absolute", value: address },
            [],
            i.source,
          ),
          ...(clear ? [machineInstruction(NMOS_6510, "cld", "implied", null, [], i.source)] : []),
        ];
      }),
    })),
  }));
  expect(count).toBe(1);
  return { ...program, functions };
}

/** Inspect one actual pixel destination without requiring unrelated firmware cycle pricing. */
function range(program: MachineProgram) {
  const store = program.functions
    .flatMap((fn) => fn.blocks.flatMap((b) => b.instructions))
    .find(
      (i) =>
        i.storeLabel?.place?.rootType?.kind === "array" &&
        i.storeLabel.place.rootType.length === 64,
    );
  expect(store).toBeDefined();
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((b) => [b.label, b] as const),
    ),
  );
  let work = 0;
  return guardedLoopWrites(program, blocks, (n) => (work += n) <= 2_000_000)?.writes.get(store!);
}

/** Compute complete external byte effects with the same conditional writer windows as the consumer. */
function effects(program: MachineProgram) {
  const writers = storedWriters(program, () => true)!;
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((b) => [b.label, b] as const),
    ),
  );
  const known = guardedLoopWrites(program, blocks, () => true)?.writes ?? new Map();
  const footprints = storedWriterFootprints(program, writers, known, () => true)!;
  return externalStoredWrites(program, writers, footprints, () => true);
}

const IRQ_SOURCE = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
place(at: $4000) let pixels: byte[64];
let lane: byte = 0;
interrupt function handler(): void { lane = peek($C103) & 3; }
function main(): void {
  setIRQ(&handler); asm_sei();
  pixels[word(lane) * 16] = 9;
  restoreIRQ();
}`;

/** Locate the actual indirect tail instead of reconstructing its generated label. */
function changedTail(
  program: MachineProgram,
  edit: (i: MachineInstruction) => readonly MachineInstruction[],
) {
  let changed = 0;
  const result = {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((b) => ({
        ...b,
        instructions: b.instructions.flatMap((i) => {
          if (i.opcode !== "jmp" || i.mode !== "indirect") return [i];
          changed++;
          return edit(i);
        }),
      })),
    })),
  };
  expect(changed).toBe(1);
  return result;
}

describe("profile-owned firmware write footprints", () => {
  it.each([
    { entry: 0xffba, written: 0xb8 },
    { entry: 0xffbd, written: 0xb7 },
  ])(
    "should preserve a program object outside the firmware footprint at $entry",
    ({ entry, written }) => {
      const program = called(placed(), entry);
      expect(range(program)).toBeDefined();
      expect(externalStoredByte(effects(program), 0x4000)).toBe(false);
      expect(externalStoredByte(effects(program), written)).toBe(true);
      expect(externalStoredByte(effects(program), 0x0100)).toBe(true);
    },
  );

  it("should deny a stored byte inside the documented workspace", () => {
    const program = called(placed(), 0xffba);
    const lane = program.data.find((d) => d.sourceName === "Game.lane");
    expect(lane).toBeDefined();
    const inside = {
      ...program,
      cycleData: program.cycleData!.map(
        ([id, address]) => [id, id === lane!.id ? 0xb8 : address] as const,
      ),
    };
    expect(range(inside)).toBeUndefined();
  });

  it("should keep external binary mode unknown until an actual CLD", () => {
    expect(range(called(placed(), 0xffba, false))).toBeUndefined();
    expect(range(called(placed(), 0xffba, true))).toBeDefined();
  });

  it("should keep binary mode unknown after a program callee tails into firmware", () => {
    const source = `module Game;
place(at: $4000) let pixels: byte[64];
let lane: byte = 0;
function firmware(): void { asm_nop(); }
function main(): void { asm_sei(); firmware(); pixels[word(lane) * 16] = 9; }`;
    const tail = (clear = false) => {
      const program = effectFixture(source, "none", false).reference.shared.layout.program;
      let changed = 0;
      let cleared = 0;
      const result = {
        ...program,
        functions: program.functions.map((fn) => {
          if (clear && fn.sourceName === "Game.main")
            return {
              ...fn,
              blocks: fn.blocks.map((block) => ({
                ...block,
                instructions: block.instructions.flatMap((i) => {
                  if (i.opcode !== "jsr") return [i];
                  cleared++;
                  return [i, machineInstruction(NMOS_6510, "cld", "implied", null)];
                }),
              })),
            };
          if (fn.sourceName !== "Game.firmware") return fn;
          changed++;
          return {
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: [
                machineInstruction(NMOS_6510, "jmp", "absolute", {
                  kind: "absolute",
                  value: 0xffba,
                }),
              ],
              terminator: { kind: "unreachable" as const },
            })),
          };
        }),
      };
      expect(changed).toBe(1);
      expect(cleared).toBe(clear ? 1 : 0);
      return result;
    };
    expect(range(tail())).toBeUndefined();
    expect(range(tail(true))).toBeDefined();
  });

  it.each([0xffd5, 0xc123])(
    "should deny an unbounded LOAD or unknown external target at %i",
    (address) => {
      expect(range(called(placed(), address))).toBeUndefined();
    },
  );

  it("should resolve the exact published stock IRQ link and deny its workspace bytes", () => {
    const program = effectFixture(IRQ_SOURCE, "size", false).reference.shared.layout.program;
    expect(program.cycleSource?.interruptContextAnalysis?.bindings.size).toBe(1);
    const byteEffects = effects(program);
    expect(externalStoredByte(byteEffects, 0xc6)).toBe(true);
    expect(externalStoredByte(byteEffects, 0x4000)).toBe(false);
    expect(range(program)).toBeDefined();
  });

  it("should deny an overwritten link or a terminal that does not read a published word", () => {
    const program = effectFixture(IRQ_SOURCE, "size", false).reference.shared.layout.program;
    expect(range(program)).toBeDefined();
    const overwritten = changedTail(program, (i) => {
      if (i.operand?.kind !== "absolute") throw new Error("Missing physical link");
      return [
        machineInstruction(
          NMOS_6510,
          "lda",
          "immediate",
          { kind: "immediate", value: 0 },
          [],
          i.source,
        ),
        machineInstruction(NMOS_6510, "sta", "absolute", i.operand, [], i.source),
        i,
      ];
    });
    expect(range(overwritten)).toBeUndefined();
    const unpublished = changedTail(program, (i) => [
      { ...i, operand: { kind: "absolute", value: 0xc100 } },
    ]);
    expect(range(unpublished)).toBeUndefined();
  });

  it("should deny a missing published capture without relying on an unknown writer", () => {
    const program = effectFixture(IRQ_SOURCE, "size", false).reference.shared.layout.program;
    const writers = storedWriters(program, () => true)!;
    const blocks = new Map(
      [program.startup, ...program.functions].flatMap((fn) =>
        fn.blocks.map((block) => [block.label, block] as const),
      ),
    );
    const known = guardedLoopWrites(program, blocks, () => true)!.writes;
    const footprints = storedWriterFootprints(program, writers, known, () => true)!;
    expect([...footprints.values()].every((ranges) => ranges !== undefined)).toBe(true);
    const missing = {
      ...program,
      cycleSource: {
        ...program.cycleSource!,
        interruptContextAnalysis: {
          ...program.cycleSource!.interruptContextAnalysis!,
          bindings: new Map(),
        },
      },
    };
    expect(
      externalStoredByte(
        externalStoredWrites(missing, writers, footprints, () => true),
        0x4000,
      ),
    ).toBe(true);
  });

  it("should inventory program predecessors reached through a second published link", () => {
    const source = IRQ_SOURCE.replace(
      "function main():",
      `interrupt function second(): void {
  lane = peek($C104) & 3;
}
function main():`,
    )
      .replace("setIRQ(&handler);", "setIRQ(&handler); setIRQ(&second);")
      .replace("restoreIRQ();", "restoreIRQ(); restoreIRQ();");
    const program = effectFixture(source, "size", false).reference.shared.layout.program;
    const captures = [...program.cycleSource!.interruptContextAnalysis!.bindings.values()].flatMap(
      (binding) => binding.captures,
    );
    expect(captures.some((capture) => !capture.predecessor.startsWith("stock:"))).toBe(true);
    expect(externalStoredByte(effects(program), 0x4000)).toBe(false);
    expect(range(program)).toBeDefined();
  });

  it("should widen the stock IRQ service if source writes its editor routing state", () => {
    const program = effectFixture(
      IRQ_SOURCE.replace(
        "pixels[word(lane) * 16] = 9;",
        "poke($0288, $40); pixels[word(lane) * 16] = 9;",
      ),
      "size",
      false,
    ).reference.shared.layout.program;
    expect(externalStoredByte(effects(program), 0x4000)).toBe(true);
    expect(range(program)).toBeUndefined();
  });

  it("should deny pointer arithmetic when the physical saved status can be overwritten", () => {
    const program = effectFixture(IRQ_SOURCE, "size", false).reference.shared.layout.program;
    expect(range(program)).toBeDefined();
    let replaced = 0;
    const changed = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.flatMap((i) => {
            if (i.opcode !== "plp" || i.source === null) return [i];
            replaced++;
            return [
              machineInstruction(
                NMOS_6510,
                "sta",
                "absolute",
                { kind: "absolute", value: 0x1f0 },
                [],
                i.source,
              ),
              i,
            ];
          }),
        })),
      })),
    };
    expect(replaced).toBeGreaterThan(0);
    expect(range(changed)).toBeUndefined();
  });
});

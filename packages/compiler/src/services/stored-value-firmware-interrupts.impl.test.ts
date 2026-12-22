import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { selectTargetProfile } from "../target/profile.js";
import { externalStoredByte, externalStoredWrites } from "./entry-firmware-writes.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { storedWriterFootprints, storedWriters } from "./entry-stored-writers.js";

/** Real source with an interruptible firmware-call site, not an emitted IRQ call. */
function placed(body = "", masked = false): MachineProgram {
  return effectFixture(
    `module Game;
place(at: $4000) let pixels: byte[64];
let lane: byte = 0;
function main(): void {
  ${masked ? "asm_sei();" : ""}
  ${body}
  asm_nop(); pixels[word(lane) * 16] = 9;
}`,
    "none",
    false,
  ).reference.shared.layout.program;
}

/** Use the actual external call and its required post-call binary reset. */
function called(program: MachineProgram, address: number): MachineProgram {
  let count = 0;
  const result = {
    ...program,
    functions: program.functions.map((fn) => ({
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
            machineInstruction(NMOS_6510, "cld", "implied", null, [], i.source),
          ];
        }),
      })),
    })),
  };
  expect(count).toBe(1);
  return result;
}

/** Observe the real array store, not an address-setup byte. */
function range(program: MachineProgram) {
  const store = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find((i) => i.storeLabel?.place?.path.some((part) => part.kind === "index"));
  expect(store).toBeDefined();
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((block) => [block.label, block] as const),
    ),
  );
  let work = 0;
  return guardedLoopWrites(program, blocks, (amount) => (work += amount) <= 2_000_000)?.writes.get(
    store!,
  );
}

/** Place the same loaded global at the independently chosen overlap-control byte. */
function movedLane(program: MachineProgram, address: number): MachineProgram {
  const lane = program.data.find((data) => data.sourceName === "Game.lane");
  expect(lane).toBeDefined();
  return {
    ...program,
    cycleData: program.cycleData!.map(
      ([id, value]) => [id, id === lane!.id ? address : value] as const,
    ),
  };
}

/** Ask the RAM consumer with the complete original program's proved destinations. */
function effects(program: MachineProgram, queried = program) {
  const writers = storedWriters(program, () => true)!;
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((block) => [block.label, block] as const),
    ),
  );
  const known = guardedLoopWrites(program, blocks, () => true)?.writes ?? new Map();
  const footprints = storedWriterFootprints(program, writers, known, () => true)!;
  return externalStoredWrites(queried, writers, footprints, () => true);
}

/**
 * LDA $C2C3; CMP $3038 contains the five cartridge-signature bytes in its
 * operands and second opcode when loaded at $8003. The block need not run:
 * its loaded bytes alone can change the stock NMI dispatch.
 */
function loadedCode(program: MachineProgram, origin: number, startup = false): MachineProgram {
  const block = {
    label: "fixture.loaded-code",
    origin,
    instructions: [
      machineInstruction(
        NMOS_6510,
        "lda",
        "absolute",
        { kind: "absolute", value: 0xc2c3 },
        [],
        null,
      ),
      machineInstruction(
        NMOS_6510,
        "cmp",
        "absolute",
        { kind: "absolute", value: 0x3038 },
        [],
        null,
      ),
    ],
    terminator: { kind: "return" as const },
  };
  return startup
    ? { ...program, startup: { ...program.startup, blocks: [...program.startup.blocks, block] } }
    : { ...program, functions: [...program.functions, { id: block.label, blocks: [block] }] };
}

describe("routine-local RAM effects composed with firmware interrupt routes", () => {
  it.each([0xffba, 0xffbd])(
    "should preserve program data outside every footprint with IRQs enabled at %i",
    (entry) => {
      const program = called(placed(), entry);
      expect(range(program)).toBeDefined();
      expect(externalStoredByte(effects(program), 0x4000)).toBe(false);
    },
  );

  it.each([0xffba, 0xffbd])(
    "should deny a clock byte written by an implicit stock IRQ during %i",
    (entry) => {
      const program = called(placed(), entry);
      expect(range(program)).toBeDefined();
      for (const address of [0xa0, 0xa1, 0xa2])
        expect(range(movedLane(program, address))).toBeUndefined();
    },
  );

  it("should include a returning stock NMI even after SEI", () => {
    const program = called(placed("", true), 0xffba);
    expect(range(program)).toBeDefined();
    expect(effects(program).writes).toContainEqual([
      { start: 0x0100, length: 256 },
      { start: 0x0091, length: 1 },
    ]);
    expect(effects(program).mayTerminate).toBe(true);
    expect(range(movedLane(program, 0x91))).toBeUndefined();
  });

  it("should invalidate the cartridge premise for bytes already present in the loaded image", () => {
    const program = called(placed("", true), 0xffba);
    expect(range(program)).toBeDefined();
    const lane = program.data.find((data) => data.sourceName === "Game.lane")!;
    const image = {
      ...lane,
      id: "fixture.loaded-signature",
      kind: "immutable" as const,
      sourceName: "Loaded signature",
      bytes: [0xc3, 0xc2, 0xcd, 0x38, 0x30],
    };
    const loaded = {
      ...program,
      data: [...program.data, image],
      cycleData: [...program.cycleData!, [image.id, 0x8004] as const],
    };
    expect(range(loaded)).toBeUndefined();
  });

  it.each([
    [0x8003, false],
    [0x8008, true],
  ] as const)("should check actual opcode exclusions for loaded code at %i", (origin, excluded) => {
    const program = called(placed("", true), 0xffba);
    expect(range(program)).toBeDefined();
    const loaded = loadedCode(program, origin);
    expect(effects(loaded).writes.every((ranges) => ranges !== undefined)).toBe(excluded);
    expect(range(loaded) !== undefined).toBe(excluded);
  });

  it("should use a loaded startup return opcode to exclude the signature", () => {
    const program = called(placed("", true), 0xffba);
    // The six instruction bytes end at $8003; RTS alone occupies $8004.
    const loaded = loadedCode(program, 0x7ffe, true);
    expect(effects(loaded).writes.every((ranges) => ranges !== undefined)).toBe(true);
    expect(range(loaded)).toBeDefined();
  });

  it.each([0x7ffd, 0x8009])(
    "should retain the stock bound for loaded code immediately outside the signature at %i",
    (origin) => {
      const program = called(placed("", true), 0xffba);
      const loaded = loadedCode(program, origin);
      expect(effects(loaded).writes.every((ranges) => ranges !== undefined)).toBe(true);
      expect(range(loaded)).toBeDefined();
    },
  );

  it("should keep a missing asynchronous-route publication unrestricted", () => {
    const program = called(placed(), 0xffba);
    expect(effects(program).writes.every((ranges) => ranges !== undefined)).toBe(true);
    const { stockFirmware: _arrivals, ...proof } = program.cycleSource!.interruptContextAnalysis!;
    const missing = {
      ...program,
      cycleSource: { ...program.cycleSource!, interruptContextAnalysis: proof },
    };
    expect(effects(program, missing).writes).toContain(undefined);
  });

  it.each([0x028f, 0x0290, 0x00d1, 0x00d2, 0x00d3, 0x0288, 0x00cc, 0x0289])(
    "should widen the stock IRQ if the program changes editor or routing state at %i",
    (address) => {
      const value = address === 0x0289 ? 255 : 0;
      expect(
        range(called(placed(`poke($${address.toString(16)}, ${value});`), 0xffba)),
      ).toBeUndefined();
    },
  );

  it.each([
    0x8004,
    0x8005,
    0x8006,
    0x8007,
    0x8008,
    0x02a1,
    ...Array.from({ length: 16 }, (_, index) => 0xdd0d + index * 16),
    0x0318,
    0x0328,
  ])("should widen stock NMI after a program write to its premise at %i", (address) => {
    const value = address >= 0xdd00 && address <= 0xddff ? 0x81 : 0;
    expect(
      range(called(placed(`poke($${address.toString(16)}, ${value});`, true), 0xffbd)),
    ).toBeUndefined();
  });

  it("should widen stock NMI for a word write into an ICR mirror", () => {
    const program = called(placed("pokew($DD1C, $8100);", true), 0xffbd);
    expect(range(program)).toBeUndefined();
  });

  it("should retain the stock bound for a different CIA2 register beside an ICR mirror", () => {
    expect(range(called(placed("poke($DD1C, $81);", true), 0xffbd))).toBeDefined();
  });

  it("should deny an OPEN whose RS-232 route is not proved inactive", () => {
    expect(range(called(placed("", true), 0xffc0))).toBeUndefined();
  });

  it.each([0x0001, 0xdc00, 0xd018, 0xdc0d])(
    "should not turn a missing device entry at %i into a no-effect proof",
    (address) => {
      expect(externalStoredByte(effects(called(placed(), 0xffba)), address)).toBe(true);
    },
  );

  it("should publish only the actual RAM writes of the returning RESTORE path", () => {
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing cooperative profile");
    const nmi = selected.profile.firmwareEffects.find((effect) => effect.address === 0xfe47)!;
    expect(nmi.writes).toEqual([
      { start: 0x0100, end: 0x01ff },
      { start: 0x0091, end: 0x0091 },
    ]);
    expect(nmi.unrestricted).toBe(false);
    expect(nmi.nonReturningPath).toBe("stop-restore-warm-start");
  });
});

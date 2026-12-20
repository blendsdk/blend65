import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { typedStoreEnvelopes } from "./entry-typed-store-ranges.js";
import { ordinaryStorageBody } from "./entry-storage-requests.js";

/** Lower through real storage closure; the final memory proof is the subject. */
function placed(body: string, declaration = "let lane: byte = 0;", extent = 64): MachineProgram {
  return effectFixture(
    `module Game;
place(at: $4000) let pixels: byte[${extent}];
${declaration}
function main(): void { asm_sei(); ${body} }`,
    "none",
    false,
  ).reference.shared.layout.program;
}

/** Return only the pixel store, not a local-array initialization. */
function range(program: MachineProgram, owner?: string, extent = 64) {
  const store = program.functions
    .filter((fn) => owner === undefined || fn.sourceName === owner)
    .flatMap((fn) => fn.blocks.flatMap((b) => b.instructions))
    .find(
      (i) =>
        i.storeLabel?.place?.rootType?.kind === "array" &&
        i.storeLabel.place.rootType.length === extent &&
        i.storeLabel.place.path.length > 0,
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

/** Change an actual emitted operation while retaining its source record. */
function change(
  program: MachineProgram,
  edit: (i: MachineInstruction) => MachineInstruction,
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((b) => ({ ...b, instructions: b.instructions.map(edit) })),
    })),
  };
}

describe("stored-byte ownership and initialization", () => {
  it("should preserve an anchored indexed envelope and reject a downward-shifted address", () => {
    const program = placed("lane = peek($C100) & 3; pixels[word(lane) + 1] = 9;");
    expect(range(program)).toMatchObject({ start: 0x4001, length: 4 });
    let shifted = 0;
    const changed = change(program, (i) => {
      if (i.opcode !== "adc" || i.operand?.kind !== "immediate" || i.operand.value !== 1) return i;
      shifted++;
      return { ...i, operand: { ...i.operand, value: 0 } };
    });
    expect(shifted).toBe(1);
    expect(range(changed)).toBeUndefined();
  });

  it("should keep a zero minimum when byte index addition can wrap", () => {
    const program = placed(
      "lane = peek($C100) & 7; pixels[byte(lane + 250)] = 9;",
      "let lane: byte = 0;",
      256,
    );
    expect(range(program, undefined, 256)).toMatchObject({ start: 0x4000, length: 256 });
  });

  it("should keep a zero minimum after a wrapping word expression is masked", () => {
    const program = placed("lane = peek($C100) & 7; pixels[(word(lane) + 65530) & 7] = 9;");
    expect(range(program)).toMatchObject({ start: 0x4000, length: 8 });
  });

  it("should carry a proved loop minimum into the same anchored envelope", () => {
    const program = placed("for (let i: byte = 3; i < 6; i += 1) { pixels[word(i) + 1] = 9; }");
    expect(range(program)).toMatchObject({ start: 0x4004, length: 3 });
  });

  it.each([
    [250, 0x4000, 512],
    [258, 0x4102, 254],
  ])("should preserve word-loop byte-interval proofs starting at %i", (initial, start, length) => {
    const program = placed(
      `for (let i: word = ${initial}; i < 512; i += 1) { pixels[i] = 9; }`,
      "let lane: byte = 0;",
      512,
    );
    expect(range(program, undefined, 512)).toMatchObject({ start, length });
  });

  it("should not treat BSS placeholder zeroes or later writers as initial contents", () => {
    const program = placed("pixels[word(lane) * 16] = 9; lane = 1;", "let lane: byte;");
    expect(program.data.find((d) => d.sourceName === "Game.lane")?.kind).toBe("bss");
    expect(range(program)).toBeUndefined();
  });

  it("should retain a loaded global and a local initialized before its read", () => {
    expect(range(placed("pixels[word(lane) * 16] = 9;"))).toBeDefined();
    expect(
      range(placed("let local: byte[1]; local[0] = 1; pixels[word(local[0]) * 16] = 9;")),
    ).toBeDefined();
  });

  it("should deny an SFA read before the activation writes its byte", () => {
    const program = placed("let local: byte[1]; pixels[word(local[0]) * 16] = 9; local[0] = 1;");
    expect(
      program.certifiedStorage?.some((r) => r.storageClass === "local" && r.type?.kind === "array"),
    ).toBe(true);
    expect(range(program)).toBeUndefined();
  });

  it("should not infer firmware-owned readback from a preceding poke", () => {
    expect(
      range(placed("poke($C6, 0); lane = peek($C6); pixels[word(lane) * 16] = 9;")),
    ).toBeUndefined();
  });

  it("should deny unowned firmware readback even if volatile metadata is absent", () => {
    const program = placed("poke($C6, 0); lane = peek($C6); pixels[word(lane) * 16] = 9;");
    let changed = 0;
    const nonvolatile = change(program, (i) => {
      if (i.opcode !== "lda" || i.operand?.kind !== "absolute" || i.operand.value !== 0xc6)
        return i;
      changed++;
      return { ...i, memory: i.memory.map((effect) => ({ ...effect, volatile: false })) };
    });
    expect(changed).toBe(1);
    expect(range(nonvolatile)).toBeUndefined();
  });

  it("should deny unowned ordinary RAM readback even without volatile metadata", () => {
    const program = placed("poke($C100, 0); lane = peek($C100); pixels[word(lane) * 16] = 9;");
    let changed = 0;
    const nonvolatile = change(program, (i) => {
      if (i.opcode !== "lda" || i.operand?.kind !== "absolute" || i.operand.value !== 0xc100)
        return i;
      changed++;
      return { ...i, memory: i.memory.map((effect) => ({ ...effect, volatile: false })) };
    });
    expect(changed).toBe(1);
    expect(range(nonvolatile)).toBeUndefined();
  });

  it("should not infer raw RAM contents from a store after the read", () => {
    expect(
      range(placed("lane = peek($C100); pixels[word(lane) * 16] = 9; poke($C100, 1);")),
    ).toBeUndefined();
  });

  it("should account for an actual LOAD call with no explicit memory effects", () => {
    const program = placed("asm_nop(); pixels[word(lane) * 16] = 9;");
    expect(range(program)).toBeDefined();
    let replaced = false;
    const load = change(program, (i) => {
      if (i.opcode !== "nop") return i;
      replaced = true;
      return {
        ...i,
        opcode: "jsr",
        mode: "absolute",
        operand: { kind: "absolute", value: 0xffd5 },
        memory: [],
      };
    });
    expect(replaced).toBe(true);
    expect(
      load.functions
        .flatMap((f) => f.blocks.flatMap((b) => b.instructions))
        .some(
          (i) =>
            i.opcode === "jsr" &&
            i.operand?.kind === "absolute" &&
            i.operand.value === 0xffd5 &&
            !i.memory.length,
        ),
    ).toBe(true);
    expect(range(load)).toBeUndefined();
  });

  it("should deny a read before initialization even when a previous function used the same SFA home", () => {
    const program = placed(
      "seed(); read();",
      `function seed(): void {
  let first: byte[1]; first[0] = 1; pixels[word(first[0]) * 16] = 9;
}
function read(): void {
  let second: byte[1]; pixels[word(second[0]) * 16] = 9; second[0] = 1;
}`,
    );
    const locals = program.certifiedStorage!.filter(
      (request) => request.storageClass === "local" && request.type?.kind === "array",
    );
    expect(locals).toHaveLength(2);
    const addresses = locals.map(
      (request) =>
        program.cycleStorage!.homes.find((home) => home.requestId === request.id)!.address,
    );
    expect(addresses[0]).toBe(addresses[1]);
    expect(range(program, "Game.read")).toBeUndefined();
  });

  it("should include unannotated none-mode IRQ writers during a mainline relay", () => {
    const source = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
place(at: $4000) let pixels: byte[64];
let lane: byte = 0;
let copied: byte = 0;
interrupt function handler(): void { lane = peek($C103); }
function relay(): void { lane = 3; copied = lane; }
function main(): void {
  setIRQ(&handler); relay(); asm_sei(); pixels[copied] = 9; restoreIRQ();
}`;
    const program = effectFixture(source, "none", false).reference.shared.layout.program;
    const handler = program.functions.find((fn) =>
      fn.blocks.some((block) =>
        block.instructions.some((i) => i.opcode === "jmp" && i.mode === "indirect"),
      ),
    );
    expect(handler).toBeDefined();
    const unannotated = {
      ...program,
      functions: program.functions.map((fn) => {
        const { executionContext: _context, ...body } = fn;
        return body;
      }),
    };
    expect(range(unannotated)).toBeUndefined();
    const bounded = effectFixture(
      source.replace("lane = peek($C103);", "lane = peek($C103) & 3;"),
      "none",
      false,
    ).reference.shared.layout.program;
    expect(range(bounded)).toBeDefined();
  });

  it.each(["none", "size"] as const)(
    "should never give an unannotated %s interrupt body an ordinary storage envelope",
    (mode) => {
      const source = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
place(at: $4000) let pixels: byte[64];
interrupt function handler(): void { pixels[peek($C103) & 3] = 9; }
function main(): void { setIRQ(&handler); asm_nop(); restoreIRQ(); }`;
      const program = effectFixture(source, mode, false).reference.shared.layout.program;
      const handler = program.functions.find((fn) =>
        fn.blocks.some((block) =>
          block.instructions.some((i) => i.opcode === "jmp" && i.mode === "indirect"),
        ),
      );
      expect(handler).toBeDefined();
      expect(
        handler!.blocks.some((block) =>
          block.instructions.some((i) => i.opcode === "sta" && i.mode === "indirect-indexed-y"),
        ),
      ).toBe(true);
      const { executionContext: _context, ...unannotated } = handler!;
      expect(ordinaryStorageBody(program, unannotated)).toBe(false);
      expect(
        typedStoreEnvelopes(
          program,
          unannotated,
          new Map(),
          () => true,
          undefined,
          undefined,
          true,
        ),
      ).toEqual([]);
    },
  );
});

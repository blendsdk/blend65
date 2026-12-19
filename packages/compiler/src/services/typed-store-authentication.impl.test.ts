import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { closedExecutionContext } from "./entry-execution-context.js";

/** Lower real source through final storage and layout without external tools. */
function placed(text: string, checked = false): MachineProgram {
  return effectFixture(text, "none", checked).reference.shared.layout.program;
}

/** Re-place edited blocks so tests retain actual, non-overlapping encoded intervals. */
function changeBlocks(
  program: MachineProgram,
  change: (block: MachineBlock) => MachineBlock,
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) => {
      let pc = fn.blocks[0]!.origin!;
      return {
        ...fn,
        blocks: fn.blocks.map((original) => {
          const block = change(original);
          const origin = pc;
          pc +=
            block.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
            (block.terminator.kind === "return"
              ? 1
              : "cost" in block.terminator
                ? block.terminator.cost.bytes
                : 0);
          return { ...block, origin };
        }),
      };
    }),
  };
}

/** Select the final labelled store, not an instruction that merely sets up its pointer. */
function labelled(program: MachineProgram): readonly MachineInstruction[] {
  return program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter((i) => i.storeLabel?.range !== undefined),
    ),
  );
}

const DIRECT = `module Game;
place(at: $4000) let cells: byte[8];
function main(): void {
  asm_sei();
  for (let i: byte = 0; i < 8; i += 1) { cells[i] = 7; }
}`;

const STEPPED = `module Game;
place(at: $4000) let cells: byte[8000];
function main(): void {
  asm_sei();
  for (let band: word = 0; band < 8000; band += 320) {
    cells[band + 319] = 7;
  }
}`;

describe("final instruction authentication for typed envelopes", () => {
  it("should retain only the applicable guards for stores in separate source loops", () => {
    const program = placed(
      DIRECT.replace(
        "cells[i] = 7; }",
        "cells[i] = 7; }\n  for (let j: byte = 0; j < 8; j += 1) { cells[j] = 8; }",
      ),
    );
    const stores = labelled(program);
    expect(stores).toHaveLength(2);
    for (const store of stores)
      expect(closedExecutionContext(program)?.guarded.writes.has(store)).toBe(true);
  });

  it("should reject a direct index whose actual Y producer exceeds its labelled bound", () => {
    const program = placed(DIRECT);
    const [store] = labelled(program);
    if (!store) throw new Error("Missing labelled direct store");
    expect(store.mode).toBe("absolute-y");
    expect(closedExecutionContext(program)?.guarded.writes.has(store)).toBe(true);
    let replaced = false;
    const changed = changeBlocks(program, (block) => ({
      ...block,
      instructions: block.instructions.map((i) => {
        if (i.opcode !== "ldy" || !block.instructions.includes(store)) return i;
        replaced = true;
        return machineInstruction(
          NMOS_6510,
          "ldy",
          "immediate",
          { kind: "immediate", value: 8 },
          [],
          i.source,
        );
      }),
    }));
    expect(replaced).toBe(true);
    expect(closedExecutionContext(changed)?.guarded.writes.has(store)).not.toBe(true);
  });

  it("should reject a complete authentic labelled sequence relocated after its guard", () => {
    const program = placed(DIRECT);
    const [store] = labelled(program);
    const fact = program.cycleLoops?.find((fact) => fact.bound === 8);
    const body = program.functions
      .flatMap((fn) => fn.blocks)
      .find((block) => store !== undefined && block.instructions.includes(store));
    if (!store || !fact || !body) throw new Error("Missing guarded direct-store control");
    expect(closedExecutionContext(program)?.guarded.writes.has(store)).toBe(true);
    const copied = body.instructions.map((i) => ({ ...i }));
    const relocated = copied.find((i) => i.storeLabel === store.storeLabel);
    if (!relocated) throw new Error("Missing complete relocated label");
    let inserted = false;
    const changed = changeBlocks(program, (block) => {
      if (block.label !== fact.exit.id) return block;
      inserted = true;
      return { ...block, instructions: [...copied, ...block.instructions] };
    });
    expect(inserted).toBe(true);
    expect(closedExecutionContext(changed)?.guarded.writes.has(relocated)).not.toBe(true);
  });

  it("should not let one guarded occurrence authorize the same instruction outside its guard", () => {
    const program = placed(DIRECT);
    const [store] = labelled(program);
    const fact = program.cycleLoops?.find((fact) => fact.bound === 8);
    const body = program.functions
      .flatMap((fn) => fn.blocks)
      .find((block) => store !== undefined && block.instructions.includes(store));
    if (!store || !fact || !body) throw new Error("Missing guarded shared-identity control");
    const changed = changeBlocks(program, (block) =>
      block.label === fact.exit.id
        ? { ...block, instructions: [...body.instructions, ...block.instructions] }
        : block,
    );
    expect(closedExecutionContext(changed)?.guarded.writes.has(store)).not.toBe(true);
  });

  it("should require actual guard dominance even when a source map claims the exit occurrence", () => {
    const program = placed(DIRECT);
    const [store] = labelled(program);
    const fact = program.cycleLoops?.find((fact) => fact.bound === 8);
    const body = program.functions
      .flatMap((fn) => fn.blocks)
      .find((block) => store !== undefined && block.instructions.includes(store));
    if (!store || !fact || !body) throw new Error("Missing actual guard-dominance control");
    const copied = body.instructions.map((i) => ({ ...i }));
    const relocated = copied.find((i) => i.storeLabel === store.storeLabel);
    if (!relocated) throw new Error("Missing authentic relocated instruction");
    const changed = changeBlocks(program, (block) =>
      block.label === fact.exit.id
        ? { ...block, instructions: [...copied, ...block.instructions] }
        : block,
    );
    const remapped: MachineProgram = {
      ...changed,
      functions: changed.functions.map((fn) =>
        fn.cycleBlocks === undefined
          ? fn
          : {
              ...fn,
              cycleBlocks: fn.cycleBlocks.map(
                ([source, labels]) =>
                  [
                    source,
                    labels.includes(body.label) ? [...labels, fact.exit.id] : labels,
                  ] as const,
              ),
            },
      ),
    };
    expect(closedExecutionContext(remapped)?.guarded.writes.has(relocated)).not.toBe(true);
  });

  it.each(["scaling", "byte increment"] as const)(
    "should authenticate a direct word store's actual %s",
    (part) => {
      const program = placed(
        DIRECT.replace("byte[8]", "word[8]").replace("= 7;", "= $1234;"),
        true,
      );
      const stores = labelled(program);
      expect(stores).toHaveLength(2);
      for (const store of stores) {
        expect(store.mode).toBe("absolute-y");
        expect(closedExecutionContext(program)?.guarded.writes.has(store)).toBe(true);
      }
      let replaced = false;
      const changed = changeBlocks(program, (block) => ({
        ...block,
        instructions: block.instructions.map((i) => {
          if (i.opcode !== (part === "scaling" ? "asl" : "iny")) return i;
          replaced = true;
          return machineInstruction(
            NMOS_6510,
            part === "scaling" ? "lsr" : "dey",
            i.mode,
            i.operand,
            [],
            i.source,
          );
        }),
      }));
      expect(replaced).toBe(true);
      expect(closedExecutionContext(changed)?.guarded.writes.has(stores[1]!)).not.toBe(true);
    },
  );

  it.each(["initialization", "update"] as const)(
    "should reject a recurrence-tightened range after changing its emitted %s",
    (part) => {
      const program = placed(STEPPED);
      const [store] = labelled(program);
      const fact = program.cycleLoops?.find((fact) => fact.step === 320);
      if (!store || !fact) throw new Error("Missing actual stepped range control");
      expect(store.storeLabel?.range).toMatchObject({ end: 7999 });
      expect(closedExecutionContext(program)?.guarded.writes.has(store)).toBe(true);
      let replaced = 0;
      const changed = changeBlocks(program, (block) => {
        const target = part === "update" ? fact.update.id : fact.preheader.id;
        if (block.label !== target) return block;
        return {
          ...block,
          instructions: block.instructions.map((i) => {
            if (i.mode !== "immediate" || i.operand?.kind !== "immediate") return i;
            if (part === "update" && i.opcode === "adc") {
              const value = replaced++ === 0 ? 1 : 0;
              return { ...i, operand: { kind: "immediate" as const, value } };
            }
            if (part === "initialization" && i.opcode === "lda" && i.operand.value === 0) {
              replaced += 1;
              return { ...i, operand: { kind: "immediate" as const, value: 1 } };
            }
            return i;
          }),
        };
      });
      expect(replaced).toBeGreaterThan(0);
      expect(closedExecutionContext(changed)?.guarded.writes.has(store)).not.toBe(true);
    },
  );
});

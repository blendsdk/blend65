import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";

const TABLE = `module Game;
struct Table { before: byte; values: word[256]; after: byte; }
place(at: $4000) let table: Table;
function main(): void {
  asm_sei();
  table.before = $A5;
  table.after = $5A;
  for (let i: word = 0; i < 256; i += 1) {
    table.values[i] = $1234 + i;
  }
}`;

const BITMAP = `module Game;
place(at: $4000) let bitmap: byte[8000];
function plot(cells: byte[8000], value: byte): void {
  for (let column: word = 36; column < 40; column += 1) {
    let base: word = column * 8;
    for (let band: word = 0; band < 25; band += 1) {
      for (let line: word = 0; line < 8; line += 1) {
        cells[base + band * 320 + line] = value;
      }
    }
  }
}
function main(): void { asm_sei(); plot(bitmap, 7); }`;

/** Lower actual source without an assembler or installed compiler output. */
function placed(source: string, mode: "none" | "size" = "none"): MachineProgram {
  const input = effectFixture(source, mode, false, mode === "size" ? "original" : undefined);
  return mode === "none"
    ? input.reference.shared.layout.program
    : input.candidate.shared.layout.program;
}

/** Inspect only stores implementing a dynamic typed selection, not pointer setup. */
function stores(program: MachineProgram): readonly MachineInstruction[] {
  return program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter(
        (i) => i.opcode === "sta" && (i.mode === "indirect-indexed-y" || i.mode === "absolute-y"),
      ),
    ),
  );
}

/** Preserve every unrelated instruction while changing the real labelled store identities. */
function changeStores(
  program: MachineProgram,
  change: (instruction: MachineInstruction) => MachineInstruction,
): MachineProgram {
  const selected = new Set(stores(program));
  return {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((i) => (selected.has(i) ? change(i) : i)),
      })),
    })),
  };
}

describe.each(["none", "size"] as const)("typed store range evidence in %s", (mode) => {
  it("should retain both scaled word bytes and publish their known entry cost", () => {
    const program = placed(TABLE, mode);
    const writes = stores(program);
    expect(writes).toHaveLength(2);
    expect(writes.map((i) => i.storeLabel)).toMatchObject([
      { byte: 0, range: { start: 1, end: 511 } },
      { byte: 1, range: { start: 2, end: 512 } },
    ]);
    expect(closedExecutionContext(program)).toMatchObject({
      codeStable: true,
      stackSafe: true,
      interruptsClosed: true,
    });
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  });

  it("should carry the affine bitmap bound through a stored and reloaded base", () => {
    const program = placed(BITMAP, mode);
    expect(stores(program)).toHaveLength(1);
    expect(stores(program)[0]?.storeLabel).toMatchObject({
      byte: 0,
      range: { start: 0, end: 7999 },
    });
    expect(closedExecutionContext(program)).toMatchObject({
      codeStable: true,
      stackSafe: true,
      interruptsClosed: true,
    });
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  });
});

it.each([
  ["runtime base", "peekw($C100)", true],
  ["wrapping product", "column * 2000", false],
  ["negative multiplier", "word(sword(column) * -8)", false],
] as const)("should not certify an affine store with a %s", (_name, base, priced) => {
  const program = placed(BITMAP.replace("column * 8", base));
  expect(stores(program)).toHaveLength(1);
  expect(stores(program)[0]?.storeLabel ?? {}).not.toHaveProperty("range");
  // Missing an affine envelope is still not an in-bounds proof. A separate
  // private-state assumption does not make unsupported arithmetic priceable.
  if (priced) {
    expect(stores(program)[0]?.storeLabel?.unboundedIndex).toBeDefined();
    expect(cycleWriteAssumptions(program)).toHaveLength(1);
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  } else {
    if (_name === "wrapping product")
      expect(stores(program)[0]?.storeLabel?.unboundedIndex).toBeUndefined();
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
  }
});

it("should not erase an unsupported non-loop guard from a conditional range", () => {
  const source = `module Game;
place(at: $4000) let bitmap: byte[8000];
function plot(cells: byte[8000], offset: word): void {
  if (offset < 8000) { cells[offset] = 7; }
}
function main(): void { asm_sei(); plot(bitmap, peekw($C100)); }`;
  const program = placed(source);
  expect(stores(program)).toHaveLength(1);
  expect(stores(program)[0]?.storeLabel ?? {}).not.toHaveProperty("range");
});

it("should not trust an absent or contradicted typed label", () => {
  const program = placed(TABLE);
  const missing = changeStores(program, ({ storeLabel: _label, ...instruction }) => instruction);
  expect(closedExecutionContext(missing)?.codeStable).not.toBe(true);
  const contradicted = changeStores(program, (i) => ({
    ...i,
    mode: "absolute",
    operand: { kind: "absolute", value: 1 },
  }));
  expect(closedExecutionContext(contradicted)?.codeStable).not.toBe(true);
  expect(closedExecutionContext(contradicted)?.stackSafe).not.toBe(true);
});

it("should reject copied range packets and labels reassigned to another byte", () => {
  const program = placed(TABLE);
  const copied = changeStores(program, (i) => {
    const label = i.storeLabel;
    if (!label?.range) throw new Error("Missing range in positive control");
    return { ...i, storeLabel: { ...label, range: { ...label.range, premises: [] } } };
  });
  expect(closedExecutionContext(copied)?.codeStable).not.toBe(true);
  const wrongByte = changeStores(program, (i) => {
    if (!i.storeLabel) throw new Error("Missing label in positive control");
    return { ...i, storeLabel: { ...i.storeLabel, byte: i.storeLabel.byte + 1 } };
  });
  expect(closedExecutionContext(wrongByte)?.codeStable).not.toBe(true);
});

it("should not close a range when its actual bitmap guard was changed", () => {
  const program = placed(BITMAP);
  const changed: MachineProgram = {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((i) =>
          i.opcode === "cmp" && i.operand?.kind === "immediate" && i.operand.value === 40
            ? { ...i, operand: { kind: "immediate" as const, value: 41 } }
            : i,
        ),
      })),
    })),
  };
  expect(closedExecutionContext(changed)?.codeStable).not.toBe(true);
  expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
});

it("should bind a high-byte-only guard to the actual source counter home", () => {
  const program = placed(TABLE);
  const fact = program.cycleLoops?.find((fact) => fact.bound === 256);
  if (!fact) throw new Error("Missing actual word-counter guard");
  let changed = false;
  const target: MachineProgram = {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => {
        if (block.label !== fact.header.id || block.instructions.length !== 1) return block;
        const load = block.instructions[0]!;
        if (load.opcode !== "lda" || load.operand?.kind !== "absolute")
          throw new Error("Missing actual high-byte load");
        changed = true;
        return {
          ...block,
          instructions: [{ ...load, operand: { kind: "absolute" as const, value: 0xc101 } }],
        };
      }),
    })),
  };
  expect(changed).toBe(true);
  expect(closedExecutionContext(target)?.codeStable).not.toBe(true);
});

it("should not use a range under stale source or allocation identity", () => {
  const program = placed(BITMAP);
  if (!program.cycleSource || !program.cycleStorage) throw new Error("Missing positive evidence");
  expect(
    closedExecutionContext({ ...program, cycleSource: { ...program.cycleSource } })?.codeStable,
  ).not.toBe(true);
  expect(
    closedExecutionContext({
      ...program,
      cycleStorage: { ...program.cycleStorage, inventoryHash: "stale" },
    })?.codeStable,
  ).not.toBe(true);
});

it("should authenticate a source-labelled tail delivery, but not an opaque jump", () => {
  const program = placed(BITMAP);
  const plot = program.functions.find((fn) => fn.sourceName?.endsWith(".plot"));
  const main = program.functions.find((fn) => fn.sourceName?.endsWith(".main"));
  if (!plot || !main) throw new Error("Missing actual caller and callee");
  const tail = (labelled: boolean): MachineProgram => ({
    ...program,
    functions: program.functions.map((fn) =>
      fn !== main
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => {
              const call = block.instructions.at(-1);
              if (call?.opcode !== "jsr") return block;
              return {
                ...block,
                instructions: block.instructions.slice(0, -1),
                terminator: {
                  kind: "jump" as const,
                  opcode: "jmp" as const,
                  target: plot.id,
                  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                  ...(labelled && call.source ? { source: call.source } : {}),
                },
              };
            }),
          },
    ),
  });
  expect(closedExecutionContext(tail(true))?.codeStable).toBe(true);
  expect(closedExecutionContext(tail(false))?.codeStable).not.toBe(true);
});

it("should follow only the reached startup return continuation after a borrowed body", () => {
  const program = placed(BITMAP);
  const restore = program.startup.blocks.find((block) => block.terminator.kind === "return");
  if (!restore) throw new Error("Missing actual return continuation");
  const changed: MachineProgram = {
    ...program,
    functions: program.functions.map((fn) =>
      !fn.sourceName?.endsWith(".plot")
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) =>
              block.terminator.kind !== "return"
                ? block
                : {
                    ...block,
                    terminator: {
                      kind: "jump" as const,
                      opcode: "jmp" as const,
                      target: restore.label,
                      cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                      continuation: true,
                    },
                  },
            ),
          },
    ),
  };
  expect(closedExecutionContext(changed)?.codeStable).toBe(true);
});

import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { validResultBackingCertificate } from "../storage/result-backings.js";

const SOURCE = `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at: $4000) let first: Record;
place(at: $4100) let second: Record;
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
function main(): void { asm_sei(); first = make(20); second = make(30); }
`;

/** Keep every unrelated instruction while changing the selected result stores. */
function changeStores(
  program: MachineProgram,
  change: (instruction: MachineInstruction) => MachineInstruction,
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) =>
          instruction.storeLabel?.result ? change(instruction) : instruction,
        ),
      })),
    })),
  };
}

it.each(["missing", "copied", "contradicted"] as const)(
  "should publish no result proof when its logical store evidence is %s",
  (damage) => {
    const program = effectFixture(SOURCE, "none", false).reference.shared.layout.program;
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
    let count = 0;
    const changed = changeStores(program, (instruction) => {
      count += 1;
      const label = instruction.storeLabel;
      if (!label?.result) throw new Error("Missing authentic result proof");
      if (damage === "missing") {
        const { storeLabel: _label, ...plain } = instruction;
        return plain;
      }
      return {
        ...instruction,
        storeLabel: {
          ...label,
          result: damage === "copied" ? { ...label.result } : label.result,
          byte: damage === "contradicted" ? label.byte + 1 : label.byte,
        },
      };
    });
    expect(count).toBe(3);
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  },
);

it("should reject a copied or stale result certificate even when its marker and homes match", () => {
  const program = effectFixture(SOURCE, "none", false).reference.shared.layout.program;
  const certificate = program.cycleStorage;
  if (!certificate?.resultBackings) throw new Error("Missing complete result certificate");
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  expect(deriveEntryPathCycles({ ...program, cycleStorage: { ...certificate } })).toEqual({
    kind: "unknown",
  });
  expect(
    deriveEntryPathCycles({
      ...program,
      cycleStorage: { ...certificate, resultBackingHash: "stale" },
    }),
  ).toEqual({ kind: "unknown" });
});

it("should reject same-content replacement of a nested finite-target collection after cached success", () => {
  const program = effectFixture(
    SOURCE.replace("first = make(20);", "let maker: fn(byte): Record = &make; first = maker(20);"),
    "none",
    false,
  ).reference.shared.layout.program;
  const targets = program.cycleSource?.indirectTargets;
  if (!(targets instanceof Map) || !targets.size)
    throw new Error("Missing actual target collection");
  expect(closedExecutionContext(program)?.codeStable).toBe(true);
  const [call, original] = [...targets][0]!;
  targets.set(call, [...original]);
  expect(validResultBackingCertificate(program.cycleStorage!, program.cycleSource!)).toBe(false);
  expect(closedExecutionContext(program)).toBeNull();
  targets.set(call, original);
});

it.each(["copied", "rewritten"] as const)(
  "should reject a %s call setup packet even when the visible setup matches it",
  (damage) => {
    const program = effectFixture(SOURCE, "none", false).reference.shared.layout.program;
    const first = program.data.find((data) => data.sourceName?.endsWith(".first"));
    const second = program.data.find((data) => data.sourceName?.endsWith(".second"));
    if (!first || !second) throw new Error("Missing actual caller objects");
    const rewrite = (step: MachineInstruction): MachineInstruction =>
      damage === "rewritten" && step.operand?.kind === "label" && step.operand.label === first.id
        ? { ...step, operand: { ...step.operand, label: second.id } }
        : step;
    let packets = 0;
    const changed: MachineProgram = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((step) => {
            if (!step.resultCalls) return rewrite(step);
            packets += step.resultCalls.length;
            return {
              ...rewrite(step),
              resultCalls: step.resultCalls.map((call) => ({
                ...call,
                setup: call.setup.map(rewrite),
              })),
            };
          }),
        })),
      })),
    };
    expect(packets).toBeGreaterThan(0);
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  },
);

it("should reject an altered actual Y producer rather than trusting a logical result byte", () => {
  const program = effectFixture(SOURCE, "none", false).reference.shared.layout.program;
  const changed: MachineProgram = {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) =>
          instruction.opcode === "ldy" && instruction.operand?.kind === "immediate"
            ? { ...instruction, operand: { kind: "immediate" as const, value: 255 } }
            : instruction,
        ),
      })),
    })),
  };
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
});

it("should reject a public recipe replacement even when it matches the changed actual Y", () => {
  const program = effectFixture(SOURCE, "none", false).reference.shared.layout.program;
  const changed: MachineProgram = {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => {
        const changeY = (instruction: MachineInstruction): MachineInstruction =>
          instruction.opcode === "ldy" && instruction.operand?.kind === "immediate"
            ? { ...instruction, operand: { kind: "immediate", value: 255 } }
            : instruction;
        return {
          ...block,
          instructions: block.instructions.map((instruction) => {
            const label = instruction.storeLabel;
            if (label?.result && !label.formation) throw new Error("Missing actual recipe");
            return label?.result
              ? {
                  ...changeY(instruction),
                  storeLabel: { ...label, formation: label.formation!.map(changeY) },
                }
              : changeY(instruction);
          }),
        };
      }),
    })),
  };
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
});

it("should invalidate cached success after a nested call-target set changes in place", () => {
  const program = effectFixture(
    SOURCE.replace("first = make(20);", "let maker: fn(byte): Record = &make; first = maker(20);"),
    "none",
    false,
  ).reference.shared.layout.program;
  const source = program.cycleSource;
  if (!source) throw new Error("Missing original source");
  const targets = source.indirectTargets;
  if (!(targets instanceof Map)) throw new Error("Missing observed target map");
  expect(closedExecutionContext(program)?.codeStable).toBe(true);
  const call = source.semantic.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .find((operation) => operation.kind === "indirect-call");
  if (!call || call.kind !== "indirect-call") throw new Error("Missing actual indirect call");
  const entries = [...targets.entries()];
  targets.clear();
  targets.set(call, []);
  expect(closedExecutionContext(program)).toBeNull();
  targets.clear();
  for (const [key, value] of entries) targets.set(key, value);
});

it("should reject one unsafe caller alternative even when the first caller is disjoint", () => {
  const program = effectFixture(SOURCE, "none", false).reference.shared.layout.program;
  const second = program.data.find((data) => data.sourceName?.endsWith(".second"));
  if (!second) throw new Error("Missing the second caller's actual object");
  expect(closedExecutionContext(program)?.stackSafe).toBe(true);
  const changed: MachineProgram = {
    ...program,
    cycleData: program.cycleData!.map(
      ([label, address]) => [label, label === second.id ? 0x0100 : address] as const,
    ),
  };
  expect(closedExecutionContext(changed)?.stackSafe).not.toBe(true);
  expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
});

it("should reject a callee write which changes its incoming pointer before construction", () => {
  const program = effectFixture(SOURCE, "none", false).reference.shared.layout.program;
  const relation = program.cycleStorage?.resultBackings?.[0];
  const home = program.cycleStorage?.homes.find(
    (home) => home.requestId === relation?.pointerRequestId,
  );
  if (!relation || !home) throw new Error("Missing incoming result slot");
  let changed = false;
  const target: MachineProgram = {
    ...program,
    functions: program.functions.map((fn) =>
      fn.sourceFunction !== relation.callee.function
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: block.instructions.map((instruction) => {
                if (changed || instruction.opcode !== "sta" || instruction.mode !== "absolute")
                  return instruction;
                changed = true;
                return {
                  ...instruction,
                  operand: { kind: "absolute" as const, value: home.address },
                };
              }),
            })),
          },
    ),
  };
  expect(changed).toBe(true);
  expect(closedExecutionContext(program)?.codeStable).toBe(true);
  expect(closedExecutionContext(target)?.codeStable).not.toBe(true);
});

it("should use the captured index when a later argument effect changes its source binding", () => {
  const source = `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at: $4000) let records: Record[4];
let index: byte = peek($C000);
function changeIndex(): byte { index = 255; return 20; }
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
function main(): void { asm_sei(); records[index & 3] = make(changeIndex()); }`;
  const program = effectFixture(source, "none", false).reference.shared.layout.program;
  expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
});

it("should close a caller's counted subobject bounds at the call rather than inside the callee", () => {
  const source = `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at: $4000) let records: Record[4];
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
function main(): void {
  asm_sei();
  for (let i: word = 0; i < 4; i += 1) { records[i] = make(byte(i)); }
}`;
  const program = effectFixture(source, "none", false).reference.shared.layout.program;
  expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
});

it("should not apply a foreground result proof to a routine also reached from a handler", () => {
  const source = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
struct Record { x: byte; y: byte; z: byte; }
place(at: $4000) let first: Record;
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
interrupt function handler(): void { let value: Record = make(5); poke($C200, value.x); }
function main(): void {
  asm_sei(); setIRQ(&handler); asm_cli(); first = make(20); asm_sei(); restoreIRQ();
}`;
  const program = effectFixture(source, "none", false).reference.shared.layout.program;
  const bodies = program.functions.filter((fn) => fn.sourceName?.endsWith(".make"));
  expect(bodies.length).toBeGreaterThanOrEqual(2);
  const entries =
    program.cycleStorage?.resultBackings?.filter((row) =>
      bodies.some((body) => body.sourceFunction === row.callee.function),
    ) ?? [];
  expect(entries.some((row) => row.callee.context.domain === "main")).toBe(true);
  expect(entries.some((row) => row.callee.context.domain === "irq")).toBe(true);
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

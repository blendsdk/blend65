import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { resultBackingWrites } from "./entry-result-backings.js";

/** Return an actual paged object through a hidden result slot, or copy a borrowed object into it. */
function large(bytes: number, copy = false): MachineProgram {
  const source = `module Game;
place(at:$4000) let first: byte[${bytes}];
place(at:$7000) let second: byte[${bytes}];
${
  copy
    ? `function make(source: byte[${bytes}]): byte[${bytes}] { return source; }`
    : `function make(): byte[${bytes}] { return [;7]; }`
}
function main(): void {
  asm_sei();
  first = make(${copy ? "second" : ""});
  second = make(${copy ? "first" : ""});
}`;
  return effectFixture(source, "none", false).reference.shared.layout.program;
}

describe("paged caller-owned result store recipes", () => {
  it.each([300, 1024])("should authenticate every page of a %i-byte result fill", (bytes) => {
    const program = large(bytes);
    const result = resultBackingWrites(program, () => true, 6);
    expect(result.envelopes.length).toBeGreaterThan(0);
    expect(
      result.envelopes.every((entry) => entry.range.start >= 0x4000 && entry.range.length <= bytes),
    ).toBe(true);
    expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  });

  it("should authenticate the existing directional copy for a borrowed 300-byte result", () => {
    const program = large(300, true);
    expect(resultBackingWrites(program, () => true, 6).envelopes.length).toBeGreaterThan(0);
    expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  });

  it("should authenticate a returned local whose large member is copied before its scalar field", () => {
    const source = `module Game;
struct Packet { data: byte[300]; tag: byte; }
place(at:$4000) let first: Packet;
place(at:$7000) let second: Packet;
function make(source: byte[300]): Packet {
  let value: Packet = { data:source, tag:9 };
  value.tag = 11;
  return value;
}
function main(): void { asm_sei(); first=make(second.data); second=make(first.data); }`;
    const program = effectFixture(source, "size", false).candidate.shared.layout.program;
    expect(resultBackingWrites(program, () => true, 6).envelopes.length).toBeGreaterThan(0);
    expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  });

  it("should reject a new entry into the counted region after its Y initialization", () => {
    const program = large(300);
    const block = program.functions
      .flatMap((fn) => fn.blocks)
      .find((block) => block.instructions.some((step) => step.storeLabel?.result));
    if (!block) throw new Error("Missing actual counted result writer");
    const first = program.startup.blocks[0]!;
    const changed: MachineProgram = {
      ...program,
      startup: {
        ...program.startup,
        blocks: program.startup.blocks.map((entry) =>
          entry !== first
            ? entry
            : {
                ...entry,
                terminator: { kind: "fallthrough", target: block.label },
              },
        ),
      },
    };
    expect(resultBackingWrites(program, () => true, 6).envelopes.length).toBeGreaterThan(0);
    expect(resultBackingWrites(changed, () => true, 6).envelopes).toHaveLength(0);
    expect(closedExecutionContext(changed)?.codeStable).not.toBe(true);
  });

  it.each(["page advance", "last-page count", "back edge"] as const)(
    "should reject a result recipe after its actual %s changes",
    (damage) => {
      const program = large(300);
      expect(closedExecutionContext(program)?.codeStable).toBe(true);
      let changed = false;
      const target: MachineProgram = {
        ...program,
        functions: program.functions.map((fn) => ({
          ...fn,
          blocks: fn.blocks.map((block) => {
            let terminator = block.terminator;
            if (
              !changed &&
              damage === "back edge" &&
              terminator.kind === "branch" &&
              terminator.opcode === "bne"
            ) {
              changed = true;
              terminator = { ...terminator, opcode: "beq" };
            }
            return {
              ...block,
              terminator,
              instructions: block.instructions.map((instruction) => {
                if (changed) return instruction;
                if (damage === "page advance" && instruction.opcode === "inc") {
                  changed = true;
                  return { ...instruction, opcode: "dec" };
                }
                if (
                  damage === "last-page count" &&
                  instruction.opcode === "cpy" &&
                  instruction.operand?.kind === "immediate" &&
                  instruction.operand.value === 44
                ) {
                  changed = true;
                  return { ...instruction, operand: { kind: "immediate" as const, value: 45 } };
                }
                return instruction;
              }),
            };
          }),
        })),
      };
      expect(changed).toBe(true);
      expect(closedExecutionContext(target)?.codeStable).not.toBe(true);
    },
  );
});

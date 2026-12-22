import { expect, it } from "vitest";
import { borrowedLoopFixture } from "../../test-support/borrowed-loop-cycles-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction, MachineTerminator } from "../machine/machine-types.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

/** Encode the absolute transfer from the injected startup back to the real startup. */
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
});

it.each(["disjoint", "operand", "return"] as const)(
  "should protect encoded writer bytes for a %s patch",
  (target) => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const cpu = input.checked.profile.cpu;
    const fill = program.functions.find((fn) => fn.sourceName?.endsWith("fill"));
    const header = fill?.blocks.find(
      (block) => block.terminator.kind === "branch" && block.terminator.opcode === "bcc",
    );
    const originalEntry = program.startup.blocks[0];
    if (header?.origin === undefined || !originalEntry)
      throw new Error("Missing actual loop and startup placement");

    // The actual header is LDA counter-low; CMP #$D0; LDA counter-high; SBC #7.
    // Replacing $D0 by zero changes the bound from 2000 to 1792.
    expect(header.instructions[0]?.cost.bytes).toBe(3);
    expect(header.instructions[1]).toMatchObject({
      opcode: "cmp",
      mode: "immediate",
      operand: { kind: "immediate", value: 0xd0 },
    });
    const boundByte = header.origin + 4;
    const load = (value: number) =>
      machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value });
    const store = (address: number) =>
      machineInstruction(cpu, "sta", "absolute", { kind: "absolute", value: address });
    const writer: MachineFunction = {
      id: "patchable-writer",
      blocks: [
        {
          label: "patchable-writer-entry",
          origin: 0xc800,
          instructions: [load(0), store(0xc200)],
          terminator: {
            kind: "return",
            opcode: "rts",
            cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
          },
        },
      ],
    };
    // The two STA operand bytes at $C803/$C804 are outside the loop and
    // caller-setup ranges. Once patched, that STA targets the loop's bound.
    const patchAddress = target === "disjoint" ? 0xc300 : target === "operand" ? 0xc803 : 0xc805;
    const drivenPort = originalEntry.instructions.findIndex(
      (instruction) =>
        instruction.opcode === "sta" &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === 0,
    );
    if (drivenPort < 0 || originalEntry.origin === undefined)
      throw new Error("Missing actual startup banking transaction");
    // Keep the patch before the application, but after real banking is established.
    // Moving this prefix (rather than duplicating it) preserves the independent cost.
    const prefix = originalEntry.instructions.slice(0, drivenPort + 1);
    const prefixBytes = prefix.reduce((sum, instruction) => sum + instruction.cost.bytes, 0);
    const patcher = {
      label: "patch-before-startup",
      origin: 0xc900,
      instructions: [
        ...prefix,
        machineInstruction(cpu, "cld", "implied", null),
        load(boundByte & 255),
        store(patchAddress),
        load(boundByte >>> 8),
        store(patchAddress + 1),
        machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: writer.id }),
      ],
      terminator: jump(originalEntry.label),
    };
    const cycles = deriveEntryPathCycles({
      ...program,
      startup: {
        ...program.startup,
        blocks: [
          patcher,
          {
            ...originalEntry,
            origin: originalEntry.origin + prefixBytes,
            instructions: originalEntry.instructions.slice(drivenPort + 1),
          },
          ...program.startup.blocks.slice(1),
        ],
      },
      functions: [...program.functions, writer],
    });
    if (target !== "disjoint") expect(cycles).toEqual({ kind: "unknown" });
    else {
      const original = deriveEntryPathCycles(program);
      if (original.kind !== "exact") throw new Error("Missing original exact-cycle control");
      // CLD, two LDA/STA pairs, JSR, LDA/STA/RTS and JMP add 35 nominal clocks.
      expect(cycles).toEqual({ kind: "exact", value: original.value + 35 });
    }
  },
);

it("should keep a borrowed store disjoint from encoded writers outside the loop", () => {
  const input = borrowedLoopFixture();
  const program = input.reference.shared.layout.program;
  const placed = program.data.find((data) => data.sourceName?.endsWith("placed"));
  if (!placed) throw new Error("Missing actual placed object");
  const changed = {
    ...program,
    cycleData: program.cycleData!.map(
      ([id, start]) => [id, id === placed.id ? 0xc7ff : start] as const,
    ),
    functions: [
      ...program.functions,
      {
        id: "borrow-overlaps-writer",
        blocks: [
          {
            label: "borrow-overlaps-writer-entry",
            origin: 0xc800,
            instructions: [
              machineInstruction(input.checked.profile.cpu, "sta", "absolute", {
                kind: "absolute",
                value: 0xc200,
              }),
            ],
            terminator: { kind: "return" as const },
          },
        ],
      },
    ],
  };
  // The declared array now covers the writer's code, not just ordinary RAM.
  expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
});

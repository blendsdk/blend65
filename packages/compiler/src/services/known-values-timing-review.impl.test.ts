import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import { selectedProfile } from "../machine/lowering-test-support.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { knownValuesTimingSafe } from "./known-values-timing.js";
import { createC64Startup } from "../layout/startup.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";

const cpu = selectedProfile().cpu;
const instruction = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "absolute", { kind: "absolute", value });
const branch = (target: string, fallthrough: string) => ({
  kind: "branch" as const,
  opcode: "bne",
  target,
  fallthrough,
  uses: { registers: [], flags: ["z" as const] },
  cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
});
const jump = (target: string) => ({
  kind: "jump" as const,
  opcode: "jmp" as const,
  target,
  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
});

/** A taken edge grows from three to four clocks, immediately before a device store. */
function placed(crossing: boolean, read?: MachineInstruction): MachineProgram {
  const origin = crossing ? 0x9fd : 0x9f9;
  const blocks: MachineBlock[] = [
    { label: "gate", origin, instructions: [], terminator: branch("write", "miss") },
    { label: "miss", origin: origin + 2, instructions: [], terminator: jump("exit") },
    {
      label: "write",
      origin: origin + 5,
      instructions: [instruction("sta", 0xd020)],
      terminator: { kind: "fallthrough", target: "exit" },
    },
    {
      label: "exit",
      origin: origin + 8,
      instructions: [],
      terminator: { kind: "return", opcode: "rts" },
    },
  ];
  return {
    functions: [{ id: "main", origin, blocks }],
    startup: {
      id: "startup",
      origin: 0x800,
      blocks: [
        {
          label: "startup.entry",
          origin: 0x800,
          instructions: read ? [read] : [],
          terminator: { kind: "return", opcode: "rts" },
        },
      ],
    },
    data: [],
    requiredStorage: [],
  };
}

/** Explicit volatile RAM reads differ from ordinary SFA loads in low memory. */
function volatileRead(address: number): MachineInstruction {
  return {
    ...instruction("lda", address),
    source: { sourceId: "src/game.blend", start: 10, end: 20 },
    memory: [
      {
        kind: "read",
        address: { kind: "absolute", value: address },
        width: 1,
        volatile: true,
        order: 0,
      },
    ],
  };
}

/** Isolate the actual constructor prefix through one configuration capture. */
function captured(crossing: boolean, sourceRead?: MachineInstruction, through = 1): MachineProgram {
  const input = placed(crossing);
  const config = {
    displayIndependent: true,
    restoreRequired: false,
    omitUnreadSaves: true,
    startupPolicy: "compact-unrolled" as const,
    borrowedZeroPage: [],
    initializerLabels: [],
    mainLabel: "main",
  };
  const built = createC64Startup({ ...config, profile: selectedProfile() });
  if (built.kind !== "complete") throw new Error("Expected actual startup constructor");
  const entry = built.startup.blocks[0]!;
  const last = entry.instructions.findLastIndex(
    (i) =>
      ["lda", "ldx", "ldy"].includes(i.opcode) &&
      i.operand?.kind === "absolute" &&
      i.operand.value === through,
  );
  if (last < 0) throw new Error("Missing actual port captures");
  return {
    ...input,
    storageProfileId: selectedProfile().id,
    c64Startup: config,
    startup: {
      ...input.startup,
      blocks: [
        {
          ...input.startup.blocks[0]!,
          instructions: [
            ...entry.instructions.slice(0, last + 1),
            ...(sourceRead ? [sourceRead] : []),
          ],
        },
      ],
    },
  };
}

/** Save nine clocks before a call whose internal wait discards all that credit. */
function calledWait(changed: boolean, crossing: boolean, wrapper = false) {
  const input = placed(crossing);
  const loads = Array.from({ length: 3 }, () =>
    machineInstruction(cpu, "lda", "zero-page", { kind: "absolute", value: 2 }),
  );
  const call = (label: string) =>
    machineInstruction(cpu, "jsr", "absolute", { kind: "label", label });
  const gate = input.functions[0]!.blocks[0]!;
  const entry: MachineBlock = {
    label: "entry",
    origin: gate.origin! - (changed ? 3 : 9),
    instructions: [...(changed ? [] : loads), call(wrapper ? "wrapper" : "waiter")],
    terminator: { kind: "fallthrough", target: "gate" },
  };
  const poll: MachineBlock = {
    label: "poll",
    origin: 0xb00,
    instructions: [
      instruction("lda", 0xd012),
      machineInstruction(cpu, "eor", "immediate", { kind: "immediate", value: 251 }),
    ],
    terminator: branch("poll", "waiter.exit"),
  };
  const program: MachineProgram = {
    ...input,
    functions: [
      {
        ...input.functions[0]!,
        origin: entry.origin!,
        blocks: [entry, ...input.functions[0]!.blocks],
      },
      {
        id: "waiter",
        origin: 0xb00,
        blocks: [
          poll,
          {
            label: "waiter.exit",
            origin: 0xb07,
            instructions: [],
            terminator: { kind: "return", opcode: "rts" },
          },
        ],
      },
      ...(wrapper
        ? [
            {
              id: "wrapper",
              origin: 0xc00,
              blocks: [
                {
                  label: "wrapper.entry",
                  origin: 0xc00,
                  instructions: [call("waiter")],
                  terminator: { kind: "return" as const, opcode: "rts" as const },
                },
              ],
            },
          ]
        : []),
    ],
  };
  const edits: KnownValueEdit[] = loads.map((load, index) => ({
    functionId: "main",
    block: "entry",
    index,
    before: [load],
    after: [],
  }));
  return { program, edits };
}

describe("known-value time-source and called-wait safeguards", () => {
  it.each([0, 1])(
    "should exempt only compiler-generated startup reads of processor port $%s",
    (address) => {
      expect(knownValuesTimingSafe(captured(false), captured(true), [])).toBe(true);
      const source = volatileRead(address);
      expect(knownValuesTimingSafe(captured(false, source), captured(true, source), [])).toBe(
        false,
      );
      const unauthenticated = { ...source, source: null };
      expect(
        knownValuesTimingSafe(placed(false, unauthenticated), placed(true, unauthenticated), []),
      ).toBe(false);
    },
  );

  it("should exempt the authenticated one-time CIA2 direction capture", () => {
    expect(
      knownValuesTimingSafe(
        captured(false, undefined, 0xdd02),
        captured(true, undefined, 0xdd02),
        [],
      ),
    ).toBe(true);
  });

  it("should keep an extra null-span device read strict when the constructor did not emit it", () => {
    const extra = { ...volatileRead(0xd012), source: null };
    expect(
      knownValuesTimingSafe(captured(false, extra, 0xdd02), captured(true, extra, 0xdd02), []),
    ).toBe(false);
  });

  it("should keep an otherwise authentic configuration read strict when its block loops", () => {
    const looping = (input: MachineProgram): MachineProgram => {
      const entry = input.startup.blocks[0]!;
      const next = entry.origin! + entry.instructions.reduce((n, i) => n + i.cost.bytes, 0) + 2;
      return {
        ...input,
        startup: {
          ...input.startup,
          blocks: [
            { ...entry, terminator: branch(entry.label, "startup.next") },
            {
              label: "startup.next",
              origin: next,
              instructions: [],
              terminator: { kind: "return", opcode: "rts" },
            },
          ],
        },
      };
    };
    expect(
      knownValuesTimingSafe(
        looping(captured(false, undefined, 0xdd02)),
        looping(captured(true, undefined, 0xdd02)),
        [],
      ),
    ).toBe(false);
  });

  it.each([1, 0xdd02])(
    "should keep a real module initializer's peek(%s) strict inside startup",
    (address) => {
      const fixture = effectFixture(
        `module Game; let sensed:byte=peek(${address});
      function main():void { poke($C100,sensed); }`,
        "size",
        false,
      );
      const program = fixture.reference.shared.layout.program;
      const read = [program.startup, ...program.functions]
        .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
        .find(
          (i) =>
            i.source !== null &&
            i.opcode === "lda" &&
            i.operand?.kind === "absolute" &&
            i.operand.value === address &&
            i.memory.some((m) => m.kind === "read" && m.volatile),
        );
      if (read === undefined) throw new Error("Missing real source initializer read");
      expect(
        knownValuesTimingSafe(captured(false, read, address), captured(true, read, address), []),
      ).toBe(false);
    },
  );

  it("should not exempt a processor-port read in an ordinary function", () => {
    const withRead = (input: MachineProgram): MachineProgram => ({
      ...input,
      functions: [
        ...input.functions,
        {
          id: "reader",
          origin: 0xc00,
          blocks: [
            {
              label: "reader.entry",
              origin: 0xc00,
              instructions: [{ ...volatileRead(1), source: null }],
              terminator: { kind: "return", opcode: "rts" },
            },
          ],
        },
      ],
    });
    expect(knownValuesTimingSafe(withRead(placed(false)), withRead(placed(true)), [])).toBe(false);
  });

  it("should count a volatile low-memory RMW's read even with only a write annotation", () => {
    const read = {
      ...instruction("inc", 0x00a2),
      memory: [
        {
          kind: "write" as const,
          address: { kind: "absolute" as const, value: 0x00a2 },
          width: 1 as const,
          volatile: true,
          order: 0,
        },
      ],
    };
    expect(knownValuesTimingSafe(placed(false, read), placed(true, read), [])).toBe(false);
  });
  it.each([
    0xd41c, 0xd41b, 0xd419, 0xd41a, 0xd013, 0xd014, 0xd01e, 0xd01f, 0xdc00, 0xdc01, 0xdd00, 0xd800,
    0xdfff, 0xd45c, 0xd053, 0xdc10, 0x00a0, 0x00a1, 0x00a2, 0x0001, 0x03ff, 0xa000, 0xe000,
  ])(
    "should reject a slower edge when a volatile read at $%s is not proved ordinary RAM",
    (address) => {
      const read = volatileRead(address);
      expect(knownValuesTimingSafe(placed(false, read), placed(true, read), [])).toBe(false);
    },
  );

  it.each([0x0400, 0x2400, 0x9fff, 0xc000, 0xcfff])(
    "should retain the cold allowance for a known ordinary-RAM volatile read at $%s",
    (address) => {
      const read = volatileRead(address);
      expect(knownValuesTimingSafe(placed(false, read), placed(true, read), [])).toBe(true);
    },
  );

  it.each(["jsr", "jmp"])("should make an external %s strict", (opcode) => {
    const call = instruction(opcode, 0xffde);
    expect(knownValuesTimingSafe(placed(false, call), placed(true, call), [])).toBe(false);
  });

  it("should accept an unchanged edge even when a SID envelope is read", () => {
    const input = placed(false, volatileRead(0xd41c));
    expect(knownValuesTimingSafe(input, input, [])).toBe(true);
  });

  it.each([false, true])(
    "should not credit nine pre-call clocks across a called wait (wrapper %s)",
    (wrapper) => {
      const before = calledWait(false, false, wrapper);
      const after = calledWait(true, true, wrapper);
      expect(knownValuesTimingSafe(before.program, after.program, before.edits)).toBe(false);
    },
  );

  it("should retain the nine-clock saving when a called wait has no slower continuation", () => {
    const before = calledWait(false, false);
    const after = calledWait(true, false);
    expect(knownValuesTimingSafe(before.program, after.program, before.edits)).toBe(true);
  });
});

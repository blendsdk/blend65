import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import { selectedProfile } from "../machine/lowering-test-support.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { knownValuesTimingSafe } from "./known-values-timing.js";

const cpu = selectedProfile().cpu;
const jump = (target: string) => ({
  kind: "jump" as const,
  opcode: "jmp" as const,
  target,
  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
});
const branch = (target: string, fallthrough: string) => ({
  kind: "branch" as const,
  opcode: "bne",
  target,
  fallthrough,
  uses: { registers: [], flags: ["z" as const] },
  cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
});
const read = (address: number) =>
  machineInstruction(cpu, "lda", "absolute", { kind: "absolute", value: address });

/** A contiguous body whose taken dispatch edge gains one page-crossing clock. */
function placed(crossing: boolean): MachineProgram {
  const origin = crossing ? 0x9fd : 0x9f9;
  const blocks: MachineBlock[] = [
    { label: "gate", origin, instructions: [], terminator: branch("write", "miss") },
    { label: "miss", origin: origin + 2, instructions: [], terminator: jump("exit") },
    {
      label: "write",
      origin: origin + 5,
      instructions: [
        machineInstruction(cpu, "sta", "absolute", { kind: "absolute", value: 0xd020 }),
      ],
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
    functions: [{ id: "f", origin, blocks }],
    data: [],
    requiredStorage: [],
    startup: {
      id: "startup",
      origin: 0x800,
      blocks: [
        {
          label: "startup.entry",
          origin: 0x800,
          instructions: [],
          terminator: { kind: "return", opcode: "rts" },
        },
      ],
    },
  };
}

/** Place a read in another body; classification must not inspect main alone. */
function withHelper(input: MachineProgram, instruction: MachineInstruction): MachineProgram {
  const helper: MachineFunction = {
    id: "helper",
    origin: 0xb00,
    blocks: [
      {
        label: "helper.entry",
        origin: 0xb00,
        instructions: [instruction],
        terminator: { kind: "return", opcode: "rts" },
      },
    ],
  };
  return { ...input, functions: [...input.functions, helper] };
}

/** Split the exact raster read/comparison across two blocks without changing its code bytes. */
function splitPoll(crossing: boolean): MachineProgram {
  const input = placed(crossing);
  const fn = input.functions[0]!;
  const origin = fn.origin! - 7;
  const blocks: MachineBlock[] = [
    {
      label: "poll.read",
      origin,
      instructions: [read(0xd012)],
      terminator: { kind: "fallthrough", target: "poll.test" },
    },
    {
      label: "poll.test",
      origin: origin + 3,
      instructions: [
        machineInstruction(cpu, "eor", "immediate", { kind: "immediate", value: 251 }),
      ],
      terminator: branch("poll.read", "gate"),
    },
    ...fn.blocks,
  ];
  return { ...input, functions: [{ ...fn, origin, blocks }] };
}

describe("known-value timing fallback", () => {
  it("should reject the extra post-wait branch clock when a raster poll spans two blocks", () => {
    expect(knownValuesTimingSafe(splitPoll(false), splitPoll(true), [])).toBe(false);
  });

  it.each([0xd011, 0xd012, 0xd019])(
    "should apply the strict rule for a helper read of $%s",
    (address) => {
      expect(
        knownValuesTimingSafe(
          withHelper(placed(false), read(address)),
          withHelper(placed(true), read(address)),
          [],
        ),
      ).toBe(false);
    },
  );

  it.each([
    0xdc04, 0xdc05, 0xdc06, 0xdc07, 0xdc08, 0xdc09, 0xdc0a, 0xdc0b, 0xdc0d, 0xdd04, 0xdd05, 0xdd06,
    0xdd07, 0xdd08, 0xdd09, 0xdd0a, 0xdd0b, 0xdd0d,
  ])("should apply the strict rule for a CIA timer, TOD or interrupt read at $%s", (address) => {
    expect(
      knownValuesTimingSafe(
        withHelper(placed(false), read(address)),
        withHelper(placed(true), read(address)),
        [],
      ),
    ).toBe(false);
  });

  it("should include time-dependent reads in startup", () => {
    const startupRead = (input: MachineProgram): MachineProgram => ({
      ...input,
      startup: {
        ...input.startup,
        blocks: input.startup.blocks.map((b) => ({ ...b, instructions: [read(0xd019)] })),
      },
    });
    expect(knownValuesTimingSafe(startupRead(placed(false)), startupRead(placed(true)), [])).toBe(
      false,
    );
  });

  it("should reject a slower edge when a volatile read has an unknown effective address", () => {
    const indirect = machineInstruction(
      cpu,
      "lda",
      "indirect-indexed-y",
      { kind: "absolute", value: 2 },
      [
        {
          kind: "read",
          address: { kind: "indirect-y-bound", pointer: 2, displacement: 0 },
          width: 1,
          volatile: true,
          order: 0,
        },
      ],
    );
    expect(
      knownValuesTimingSafe(
        withHelper(placed(false), indirect),
        withHelper(placed(true), indirect),
        [],
      ),
    ).toBe(false);
  });

  it.each(["irq", "nmi"] as const)(
    "should apply the strict rule for an installed %s handler",
    (domain) => {
      const handler = (input: MachineProgram): MachineProgram => {
        const withBody = withHelper(input, read(0x2000));
        return {
          ...withBody,
          functions: withBody.functions.map((fn) =>
            fn.id === "helper"
              ? {
                  ...fn,
                  executionContext: {
                    domain,
                    irq: domain === "irq" ? 1 : 0,
                    nmi: domain === "nmi" ? 1 : 0,
                  },
                }
              : fn,
          ),
        };
      };
      expect(knownValuesTimingSafe(handler(placed(false)), handler(placed(true)), [])).toBe(false);
    },
  );

  it("should not let savings elsewhere pay for a slower replaced window under the strict rule", () => {
    const old = withHelper(placed(false), read(0xdc04));
    const block: MachineBlock = {
      label: "work",
      origin: 0xc00,
      instructions: [
        machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 0 }),
        machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 0 }),
      ],
      terminator: { kind: "return", opcode: "rts" },
    };
    const replacement = read(0x2000);
    const before = {
      ...old,
      functions: [...old.functions, { id: "work", origin: 0xc00, blocks: [block] }],
    };
    const after = {
      ...old,
      functions: [
        ...old.functions,
        { id: "work", origin: 0xc00, blocks: [{ ...block, instructions: [replacement] }] },
      ],
    };
    const edits: KnownValueEdit[] = [
      { functionId: "work", block: "work", index: 0, before: [block.instructions[0]!], after: [] },
      {
        functionId: "work",
        block: "work",
        index: 1,
        before: [block.instructions[1]!],
        after: [replacement],
      },
    ];
    expect(knownValuesTimingSafe(before, after, edits)).toBe(false);
  });

  it("should keep a known volatile RAM address cold rather than treating every volatile read as a clock", () => {
    const fixed = {
      ...read(0x2400),
      memory: [
        {
          kind: "read" as const,
          address: { kind: "absolute" as const, value: 0x2400 },
          width: 1 as const,
          volatile: true,
          order: 0,
        },
      ],
    };
    expect(
      knownValuesTimingSafe(withHelper(placed(false), fixed), withHelper(placed(true), fixed), []),
    ).toBe(true);
  });

  it("should count a read-modify-write of an interrupt register as a time-dependent read", () => {
    const rmw = machineInstruction(cpu, "inc", "absolute", { kind: "absolute", value: 0xdc0d });
    expect(
      knownValuesTimingSafe(withHelper(placed(false), rmw), withHelper(placed(true), rmw), []),
    ).toBe(false);
  });

  it("should not infer a clock read from an unbounded envelope for ordinary nonvolatile RAM", () => {
    const ordinary = machineInstruction(
      cpu,
      "lda",
      "indirect-indexed-y",
      { kind: "absolute", value: 2 },
      [
        {
          kind: "read",
          address: { kind: "indirect-y-bound", pointer: 2, displacement: 0 },
          width: 1,
          volatile: false,
          order: 0,
        },
      ],
    );
    expect(
      knownValuesTimingSafe(
        withHelper(placed(false), ordinary),
        withHelper(placed(true), ordinary),
        [],
      ),
    ).toBe(true);
  });

  it("should reprice inline relative edges under the strict rule", () => {
    const inline = (input: MachineProgram): MachineProgram => ({
      ...input,
      functions: input.functions.map((fn) =>
        fn.id !== "f"
          ? fn
          : {
              ...fn,
              blocks: fn.blocks
                .filter((b) => b.label !== "miss")
                .map((b) =>
                  b.label !== "gate"
                    ? b
                    : {
                        ...b,
                        instructions: [
                          machineInstruction(cpu, "bne", "relative", {
                            kind: "label",
                            label: "write",
                          }),
                        ],
                        terminator: jump("write"),
                      },
                ),
            },
      ),
    });
    expect(
      knownValuesTimingSafe(
        inline(withHelper(placed(false), read(0xdc04))),
        inline(withHelper(placed(true), read(0xdc04))),
        [],
      ),
    ).toBe(false);
  });

  it("should still accept locally faster windows when all strict edges remain equal", () => {
    const base = withHelper(placed(false), read(0xdc04));
    const load = machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 0 });
    const block: MachineBlock = {
      label: "work",
      origin: 0xc00,
      instructions: [load, load],
      terminator: { kind: "return", opcode: "rts" },
    };
    const before = {
      ...base,
      functions: [...base.functions, { id: "work", origin: 0xc00, blocks: [block] }],
    };
    const after = {
      ...base,
      functions: [
        ...base.functions,
        { id: "work", origin: 0xc00, blocks: [{ ...block, instructions: [load] }] },
      ],
    };
    const edits: KnownValueEdit[] = [
      { functionId: "work", block: "work", index: 1, before: [load], after: [] },
    ];
    expect(knownValuesTimingSafe(before, after, edits)).toBe(true);
  });
});

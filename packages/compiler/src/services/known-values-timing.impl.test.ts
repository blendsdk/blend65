import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import { selectedProfile } from "../machine/lowering-test-support.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { knownValuesTimingSafe, slowerFunctions } from "./known-values-timing.js";

const cpu = selectedProfile().cpu;
const load = machineInstruction(cpu, "lda", "immediate", {
  kind: "immediate",
  value: 0,
});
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

/** Place a counted device wait followed by a branch whose taken edge can cross a page. */
function placed(crossing: boolean, loads: number): MachineProgram {
  const wait: MachineBlock = {
    label: "wait",
    origin: 0x900,
    instructions: [
      machineInstruction(cpu, "lda", "absolute", {
        kind: "absolute",
        value: 0xd012,
      }),
      machineInstruction(cpu, "eor", "immediate", {
        kind: "immediate",
        value: 251,
      }),
    ],
    terminator: branch("wait", "dispatch"),
  };
  const blocks: MachineBlock[] = [
    wait,
    {
      label: "dispatch",
      origin: 0x907,
      instructions: Array.from({ length: loads }, () => load),
      terminator: jump("gate"),
    },
    {
      label: "gate",
      origin: crossing ? 0x9fd : 0x9f9,
      instructions: [],
      terminator: branch("write", "miss"),
    },
    {
      label: "miss",
      origin: crossing ? 0x9ff : 0x9fb,
      instructions: [],
      terminator: jump("wait"),
    },
    {
      label: "write",
      origin: crossing ? 0xa02 : 0x9fe,
      instructions: [
        machineInstruction(cpu, "sta", "absolute", {
          kind: "absolute",
          value: 0xd020,
        }),
      ],
      terminator: jump("wait"),
    },
  ];
  const fn: MachineFunction = { id: "f", origin: 0x900, blocks };
  return {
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
    functions: [fn],
    data: [],
    requiredStorage: [],
  };
}

describe("known-value placed timing", () => {
  it("should allow a cold branch-page clock without a raster deadline", () => {
    const cold = (input: MachineProgram): MachineProgram => ({
      ...input,
      functions: input.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.slice(1).map((b) => ({
          ...b,
          // Removing the wait also reconnects its old backedges to live cold code.
          terminator:
            b.terminator.kind === "jump" && b.terminator.target === "wait"
              ? jump("dispatch")
              : b.terminator,
        })),
      })),
    });
    expect(knownValuesTimingSafe(cold(placed(false, 0)), cold(placed(true, 0)), [])).toBe(true);
  });

  it("should reject a page-crossing delay before a hardware write after a raster wait", () => {
    expect(knownValuesTimingSafe(placed(false, 0), placed(true, 0), [])).toBe(false);
  });

  it("should name the function whose branch got slower and no other", () => {
    const beside: MachineFunction = {
      id: "g",
      origin: 0xb00,
      blocks: [
        {
          label: "g.entry",
          origin: 0xb00,
          instructions: [load],
          terminator: { kind: "return", opcode: "rts" },
        },
      ],
    };
    const both = (input: MachineProgram): MachineProgram => ({
      ...input,
      functions: [beside, ...input.functions],
    });
    expect(slowerFunctions(both(placed(false, 0)), both(placed(true, 0)), [])).toEqual(["f"]);
    expect(slowerFunctions(both(placed(false, 0)), both(placed(false, 0)), [])).toEqual([]);
  });

  it("should pay a branch-page clock with earlier savings, never with later savings", () => {
    const edit: KnownValueEdit = {
      functionId: "f",
      block: "dispatch",
      index: 1,
      before: [load],
      after: [],
    };
    expect(knownValuesTimingSafe(placed(false, 2), placed(true, 1), [edit])).toBe(true);
    // The branch and write are reached without any saved clocks in this pair.
    // A saving on another path cannot make that visible prefix timely.
    const late: KnownValueEdit = { ...edit, block: "miss", index: 0 };
    const before = placed(false, 0),
      after = placed(true, 0);
    const old = before.functions[0]!;
    const withLateLoad = {
      ...before,
      functions: [
        {
          ...old,
          blocks: old.blocks.map((b) => (b.label === "miss" ? { ...b, instructions: [load] } : b)),
        },
      ],
    };
    expect(knownValuesTimingSafe(withLateLoad, after, [late])).toBe(false);
  });
});

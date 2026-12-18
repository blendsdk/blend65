import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineTerminator,
} from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";

const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
if (selected.kind !== "complete") throw new Error("Missing NMOS profile");
const cpu = selected.profile.cpu;
const anchor = "function:src/game.blend:0:1:b2:while-body";
const nop = machineInstruction(cpu, "nop", "implied", null);
const terminal = { kind: "unreachable" } as const;
const rts = {
  kind: "return",
  opcode: "rts",
  cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
} as const;
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
});
const call = (label: string) =>
  machineInstruction(cpu, "jsr", "absolute", { kind: "label", label });
const block = (
  label: string,
  origin: number,
  instructions: readonly MachineInstruction[],
  terminator: MachineTerminator,
): MachineBlock => ({ label, origin, instructions, terminator });

/**
 * Two terminal JSRs enter the endless routine. Fixed physical addresses make
 * the independent clock sum 2+3 + 2+6 + 2+6 + 2+3 = 26, with no RTS.
 * The iteration is one NOP and one JMP, costing five clocks.
 */
function fixture(): MachineProgram {
  return {
    startup: { id: "startup", blocks: [block("start", 0x1000, [nop], jump("main"))] },
    functions: [
      { id: "main", blocks: [block("main-entry", 0x2000, [nop, call("middle")], terminal)] },
      { id: "middle", blocks: [block("middle-entry", 0x3000, [nop, call("run")], terminal)] },
      {
        id: "run",
        blocks: [
          block("run-entry", 0x4000, [nop], jump(anchor)),
          block(anchor, 0x4004, [nop], jump(anchor)),
        ],
      },
    ],
    data: [],
    requiredStorage: [],
    cycleRegions: {
      anchor,
      startupPathId: `steady-state.entry:${anchor}`,
      iterationPathId: `steady-state.iteration:${anchor}`,
      site: { sourceId: "src/game.blend", start: 0, end: 1 },
      loops: [],
    },
  };
}

/** Retain the source anchor but thread executable edges to its byte-identical destination. */
function aliasedFixture(chain = false): MachineProgram {
  const program = fixture();
  return {
    ...program,
    functions: program.functions.map((fn) =>
      fn.id !== "run"
        ? fn
        : {
            ...fn,
            blocks: [
              block("run-entry", 0x4000, [nop], jump("work")),
              block(anchor, 0x4004, [], { kind: "fallthrough", target: chain ? "alias" : "work" }),
              ...(chain
                ? [block("alias", 0x4004, [], { kind: "fallthrough" as const, target: "work" })]
                : []),
              block("work", 0x4004, [nop], jump("work")),
            ],
          },
    ),
  };
}

/** Change only main's call block while keeping every callee's placed identity. */
function mainBlock(program: MachineProgram, change: (block: MachineBlock) => MachineBlock) {
  return {
    ...program,
    functions: program.functions.map((fn) =>
      fn.id === "main" ? { ...fn, blocks: fn.blocks.map(change) } : fn,
    ),
  };
}

/** Read the named region rather than depending on worst-first publication order. */
function cycles(program: MachineProgram, region: "entry" | "iteration") {
  return deriveProgramPathCycles(program).find(
    (path) => path.pathId === `steady-state.${region}:${anchor}`,
  )?.cycles;
}

describe("placed startup entering a called steady state", () => {
  it("should charge both JSRs and no RTS before the first anchor arrival", () => {
    const program = fixture();
    expect(cycles(program, "entry")).toEqual({ kind: "exact", value: 26 });
    expect(cycles(program, "iteration")).toEqual({ kind: "exact", value: 5 });
  });

  it.each([false, true])(
    "should price the retained zero-byte anchor with alias chain %s",
    (chain) => {
      const program = aliasedFixture(chain);
      expect(program.cycleRegions?.anchor).toBe(anchor);
      expect(cycles(program, "entry")).toEqual({ kind: "exact", value: 26 });
      expect(cycles(program, "iteration")).toEqual({ kind: "exact", value: 5 });
      const bytes = (value: MachineProgram) =>
        value.functions
          .flatMap((fn) => fn.blocks)
          .reduce(
            (total, b) =>
              total +
              b.instructions.reduce((sum, i) => sum + i.cost.bytes, 0) +
              ("cost" in b.terminator ? (b.terminator.cost?.bytes ?? 0) : 0),
            0,
          );
      expect(bytes(program)).toBe(bytes(fixture()));
    },
  );

  it.each(["misplaced", "cyclic", "jump", "nonempty"] as const)(
    "should not treat a %s anchor path as a free alias",
    (kind) => {
      const program = aliasedFixture();
      const functions = program.functions.map((fn) =>
        fn.id !== "run"
          ? fn
          : {
              ...fn,
              blocks: fn.blocks.map((b) => {
                if (b.label === "work" && (kind === "jump" || kind === "nonempty"))
                  return { ...b, origin: kind === "jump" ? 0x4007 : 0x4005 };
                if (b.label !== anchor) return b;
                if (kind === "misplaced") return { ...b, origin: 0x4005 };
                if (kind === "cyclic")
                  return { ...b, terminator: { kind: "fallthrough" as const, target: anchor } };
                if (kind === "jump") return { ...b, terminator: jump("work") };
                return { ...b, instructions: [nop] };
              }),
            },
      );
      const changed = { ...program, functions };
      expect(cycles(changed, "entry")).toEqual({ kind: "unknown" });
      expect(cycles(changed, "iteration")).toEqual({ kind: "unknown" });
    },
  );

  it("should price a never-returning call nested another level deep", () => {
    const program = mainBlock(fixture(), (b) => ({ ...b, instructions: [nop, call("outer")] }));
    const outer: MachineFunction = {
      id: "outer",
      blocks: [block("outer-entry", 0x3500, [nop, call("middle")], terminal)],
    };
    expect(cycles({ ...program, functions: [...program.functions, outer] }, "entry")).toEqual({
      kind: "exact",
      value: 34,
    });
  });

  it("should still charge a normally returning prefix helper's JSR and RTS", () => {
    const program = mainBlock(fixture(), (b) => ({
      ...b,
      instructions: [call("helper"), nop, call("middle")],
    }));
    const helper: MachineFunction = {
      id: "helper",
      blocks: [block("helper-entry", 0x5000, [nop], rts)],
    };
    expect(cycles({ ...program, functions: [...program.functions, helper] }, "entry")).toEqual({
      kind: "exact",
      value: 40,
    });
  });

  it("should refuse a supposedly terminal call whose callee actually returns", () => {
    const program = fixture();
    const functions = program.functions.map((fn) =>
      fn.id === "middle" ? { ...fn, blocks: [block("middle-entry", 0x3000, [nop], rts)] } : fn,
    );
    const changed = { ...program, functions };
    expect(cycles(changed, "entry")).toEqual({ kind: "unknown" });
    expect(cycles(changed, "iteration")).toEqual({ kind: "exact", value: 5 });
  });

  it.each([
    ["nonterminal block", (b: MachineBlock) => ({ ...b, terminator: jump("run") })],
    [
      "wrong opcode",
      (b: MachineBlock) => ({
        ...b,
        instructions: [nop, { ...call("middle"), opcode: "jmp" }],
      }),
    ],
    [
      "wrong mode",
      (b: MachineBlock) => ({
        ...b,
        instructions: [nop, { ...call("middle"), mode: "zero-page" as const }],
      }),
    ],
    [
      "non-label operand with a shadow label",
      (b: MachineBlock) => {
        // An extra property must not override the operand's actual discriminator.
        const operand = { kind: "absolute" as const, value: 0x3000, label: "middle" };
        return { ...b, instructions: [nop, { ...call("middle"), operand }] };
      },
    ],
    [
      "offset target",
      (b: MachineBlock) => ({
        ...b,
        instructions: [
          nop,
          { ...call("middle"), operand: { kind: "label" as const, label: "middle", offset: 1 } },
        ],
      }),
    ],
    [
      "internal block target",
      (b: MachineBlock) => ({
        ...b,
        instructions: [nop, call("middle-entry")],
      }),
    ],
    [
      "unproved call clocks",
      (b: MachineBlock) => ({
        ...b,
        instructions: [nop, { ...call("middle"), cost: { bytes: 3, minCycles: 5, maxCycles: 6 } }],
      }),
    ],
    [
      "unproved maximum call clocks",
      (b: MachineBlock) => ({
        ...b,
        instructions: [nop, { ...call("middle"), cost: { bytes: 3, minCycles: 6, maxCycles: 7 } }],
      }),
    ],
    [
      "wrong call width",
      (b: MachineBlock) => ({
        ...b,
        instructions: [nop, { ...call("middle"), cost: { bytes: 2, minCycles: 6, maxCycles: 6 } }],
      }),
    ],
  ] as const)("should not turn %s into a priced steady-state transfer", (_, change) => {
    expect(cycles(mainBlock(fixture(), change), "entry")).toEqual({ kind: "unknown" });
  });
});

import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction, machineState } from "../machine/lower-control.js";
import type { MachineBlock, MachineProgram } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { constantBranchEdges } from "./entry-constant-branch.js";
import { placedEdges } from "./entry-cycle-edges.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { measureCooperativeCycles } from "../../test-support/cooperative-cycle-fixture.js";
import { loopCodeVisible, loopMemoryMapping } from "./entry-loop-environment.js";

const input = effectFixture("module Game; function main():void {}", "none", false);
const source = input.checked.program;
const immediate = (value: number) =>
  machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value });
const store = (address: number) =>
  machineInstruction(NMOS_6510, "sta", "absolute", { kind: "absolute", value: address });
const rts = { kind: "return", opcode: "rts" } as const;

/** Place the known false BNE and its unpriceable arm at independently chosen RAM addresses. */
function branchBlocks(origin: number, done = origin + 4): readonly MachineBlock[] {
  return [
    {
      label: "test",
      origin,
      instructions: [immediate(0)],
      terminator: {
        kind: "branch",
        opcode: "bne",
        target: "never",
        fallthrough: "done",
        uses: machineState([], ["z"]),
        cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
      },
    },
    { label: "done", origin: done, instructions: [], terminator: rts },
    {
      label: "never",
      origin: origin + 6,
      instructions: [machineInstruction(NMOS_6510, "nop", "implied", null)],
      terminator: {
        kind: "jump",
        opcode: "jmp",
        target: "never",
        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
      },
    },
  ];
}

/**
 * The resident bytes at $C100 are an external NMI handler, not a represented
 * function. It patches the later LDA operand at $100B and restores A before RTI.
 */
function vectorFixture(first: number, second: number, sei = false): MachineProgram {
  const [test, done, never] = branchBlocks(0x100a);
  if (!test || !done || !never) throw new Error("Missing branch geometry");
  return {
    ...input.reference.shared.layout.program,
    startup: {
      id: "startup",
      blocks: [
        {
          ...test,
          label: "entry",
          origin: sei ? 0x0fff : 0x1000,
          instructions: [
            ...(sei ? [machineInstruction(NMOS_6510, "sei", "implied", null)] : []),
            immediate(0),
            store(first),
            immediate(0xc1),
            store(second),
            immediate(0),
          ],
        },
        done,
        never,
      ],
    },
    functions: [],
    data: [
      {
        id: "external-nmi-bytes",
        kind: "immutable",
        alignment: 1,
        bytes: [0x48, 0xa9, 1, 0x8d, 0x0b, 0x10, 0x68, 0x40],
      },
    ],
    cycleData: [["external-nmi-bytes", 0xc100]],
  };
}

/** Establish the CPU-port pins in unbanked startup before entering the placed test. */
function bankFixture(origin: number, pins: number, direction = 7): MachineProgram {
  const blocks = branchBlocks(origin);
  const template = vectorFixture(0xc200, 0xc201);
  return {
    ...template,
    startup: {
      id: "startup",
      blocks: [
        {
          label: "entry",
          origin: 0x1000,
          instructions: [immediate(direction), store(0), immediate(pins), store(1)],
          terminator: {
            kind: "jump",
            opcode: "jmp",
            target: "test",
            cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
          },
        },
        ...blocks,
      ],
    },
  };
}

describe("constant-branch closed execution context", () => {
  it("should not prune the placed external-NMI counterexample", () => {
    expect(deriveEntryPathCycles(vectorFixture(0x0318, 0x0319))).toEqual({ kind: "unknown" });
  });

  it("should not treat SEI as excluding a newly published NMI handler", () => {
    expect(deriveEntryPathCycles(vectorFixture(0x0318, 0x0319, true))).toEqual({
      kind: "unknown",
    });
  });

  it.each([0x0314, 0x0315, 0x0318, 0x0319, 0xfffa, 0xfffb, 0xfffc, 0xfffd, 0xfffe, 0xffff])(
    "should retain both edges after a raw vector-byte write to %i",
    (address) => {
      expect(deriveEntryPathCycles(vectorFixture(address, 0xc201))).toEqual({ kind: "unknown" });
    },
  );

  it("should retain the independent 22-clock disjoint-write control", () => {
    expect(measureCooperativeCycles(vectorFixture(0xc200, 0xc201))).toEqual({
      kind: "exact",
      value: 22,
    });
  });

  it.each([
    [0xa000, 3, "unknown"],
    [0xa000, 2, "exact"],
    [0x9fff, 3, "unknown"],
    [0x9ffe, 3, "unknown"],
    [0xd000, 3, "unknown"],
    [0xd000, 0, "exact"],
    [0xe000, 2, "unknown"],
    [0xe000, 0, "exact"],
  ] as const)("should fetch the represented bytes at %i under pins %i", (origin, pins, kind) => {
    const program = bankFixture(origin, pins);
    const cycles = deriveEntryPathCycles(program);
    if (pins === 0) {
      expect(loopMemoryMapping(program, new Set(), () => true)).toBe(0);
      expect(loopCodeVisible(origin, 4, 0)).toBe(true);
      // RAM fetch visibility alone cannot establish cooperative stock NMI entry.
      expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
      expect(cycles).toEqual({ kind: "unknown" });
    } else if (kind === "exact") expect(cycles).toEqual({ kind: "exact", value: 25 });
    else expect(cycles).toEqual({ kind: "unknown" });
  });

  it("should not replace released input pins with the output latch value", () => {
    expect(deriveEntryPathCycles(bankFixture(0xa000, 2, 6))).toEqual({ kind: "unknown" });
  });

  it("should retain unknown when source interrupt ownership is missing", () => {
    const program = vectorFixture(0xc200, 0xc201);
    // This metadata is supplied by real lowering, even for programs without loops.
    const {
      cycleLoops: _loops,
      cycleRegions: _regions,
      storageSelection: _selection,
      cycleSource: _source,
      ...without
    } = program;
    expect(deriveEntryPathCycles(without)).toEqual({
      kind: "unknown",
    });
  });

  it("should preserve the actual checked source on a branch-only none build", () => {
    const input = effectFixture("module Game; function main():void {}", "none", false);
    const retained = input.reference.shared.layout.program.cycleSource;
    expect(retained).toBe(input.candidate.lowered.program.cycleSource);
    expect(retained?.roots).toEqual(input.checked.program.roots);
    expect(retained?.semantic).toEqual(input.checked.program.semantic);
    expect(source.roots.some((root) => root.kind === "main")).toBe(true);
  });

  it("should keep both branch edges when an immediate's encoded byte can change", () => {
    const program = vectorFixture(0x100b, 0xc201);
    const block = program.startup.blocks[0];
    if (!block) throw new Error("Missing actual branch");
    const blocks = new Map(program.startup.blocks.map((item) => [item.label, item] as const));
    const edges = placedEdges(block, blocks);
    if (!edges || edges.length !== 2) throw new Error("Missing actual physical edges");
    expect(constantBranchEdges(block, edges, program)).toBe(edges);
    expect(closedExecutionContext(program)?.stackSafe).toBe(false);
  });
});

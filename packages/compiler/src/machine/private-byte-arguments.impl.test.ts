import { beforeAll, describe, expect, it } from "vitest";
import { roomSource } from "../../test-support/actor-publication-fixture.js";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { machineStorageAccesses } from "../storage/interference.js";
import { directCallSites } from "./call-site-facts.js";
import { bindingLabel, machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { specializePrivateByteArguments } from "./private-byte-arguments.js";
import { residentLabels } from "./zero-page-residents.js";

/** The independently feasible resident entrant before private call specialization. */
type Candidate = ReturnType<ReturnType<typeof spriteSuffixCostFixture>["frameCandidate"]>;

const incumbent = ":held-value-forms:zero-page-residents:sprite-between-bodies";
let placed: Candidate;
let leaf: MachineFunction;

beforeAll(() => {
  const fixture = spriteSuffixCostFixture(roomSource);
  placed = fixture.frameCandidate(incumbent);
  const floor = placed.pipeline.program.semantic.functions.find(
    ({ name }) => name === "Game.floorAt",
  );
  const body = placed.pipeline.lowered.program.functions.find(
    ({ sourceFunction }) => sourceFunction === floor?.id,
  );
  if (floor === undefined || body === undefined) throw new Error("Missing floor helper");
  leaf = body;
}, 120_000);

/** Reprove the real symbolic incumbent, optionally substituting a deliberate counterexample. */
function run(
  options: {
    readonly program?: WholeProgram;
    readonly functions?: readonly MachineFunction[];
    readonly startup?: MachineFunction;
    readonly residents?: ReadonlySet<string>;
  } = {},
) {
  const { pipeline, plan } = placed;
  const { inventory, program: machine } = pipeline.lowered;
  return specializePrivateByteArguments(
    options.program ?? pipeline.program,
    {
      functions: options.functions ?? machine.functions,
      startup: options.startup ?? machine.startup,
    },
    inventory,
    options.residents ?? residentLabels(plan.sourceFacts.zeroPageResidents),
    pipeline.profile.cpu,
  );
}

/** Replace one actual block without changing its source association or caller identity. */
function editBlock(
  block: MachineBlock,
  edit: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[],
) {
  return placed.pipeline.lowered.program.functions.map((fn) =>
    fn.blocks.includes(block)
      ? {
          ...fn,
          blocks: fn.blocks.map((row) =>
            row === block ? { ...row, instructions: edit(row.instructions) } : row,
          ),
        }
      : fn,
  );
}

/** The two actual call windows, including the precise instruction index before compaction. */
function calls() {
  const { functions, startup } = placed.pipeline.lowered.program;
  const sites = directCallSites([...functions, startup], leaf);
  if (sites?.length !== 2) throw new Error("Expected both floor calls");
  return sites;
}

describe("private leaf byte arguments", () => {
  it("replaces both argument windows and every parameter read without changing calls", () => {
    const candidate = run();
    expect(candidate).toBeDefined();
    if (candidate === undefined) return;
    const { functions, remap, parameters } = candidate;
    const { startup } = placed.pipeline.lowered.program;
    const successor = functions.find(({ id }) => id === leaf.id)!;
    const column = bindingLabel("global", placed.plan.sourceFacts.zeroPageResidents![0]!.global);
    const feet = bindingLabel("global", placed.plan.sourceFacts.zeroPageResidents![1]!.global);
    expect(successor.blocks[0]!.instructions[0]).toMatchObject({
      opcode: "lda",
      mode: "zero-page",
      operand: { label: column },
    });
    expect(successor.blocks.flatMap(({ instructions }) => instructions)).toContainEqual(
      expect.objectContaining({
        opcode: "cmp",
        mode: "zero-page",
        operand: expect.objectContaining({ label: feet }),
      }),
    );
    expect(successor.unmaterializedHomes).toEqual(expect.arrayContaining(parameters));
    const accesses = machineStorageAccesses([...functions, startup]);
    expect(parameters.every((id) => !accesses.has(id))).toBe(true);

    const newCalls = directCallSites([...functions, startup], successor)!;
    expect(newCalls).toHaveLength(2);
    for (const [at, { block, index }] of calls().entries()) {
      const after = newCalls[at]!;
      expect(after.block.instructions[after.index]).toBe(block.instructions[index]);
      expect(after.block.instructions).toHaveLength(block.instructions.length - 4);
      expect(remap({ label: block.label, index })).toEqual({
        label: block.label,
        index: index - 4,
      });
      expect(remap({ label: block.label, index: index - 1 })).toBeUndefined();
    }
  });

  it("refuses when one caller passes a different ordinary resident byte", () => {
    const { block, index } = calls()[1]!;
    const operand = {
      kind: "label" as const,
      label: bindingLabel("global", placed.plan.sourceFacts.zeroPageResidents![2]!.global),
    };
    const functions = editBlock(block, (instructions) =>
      instructions.map((instruction, at) =>
        at === index - 4 ? { ...instruction, operand } : instruction,
      ),
    );
    expect(run({ functions })).toBeUndefined();
  });

  it("refuses when one argument's byte is not a resident", () => {
    const residents = new Set(residentLabels(placed.plan.sourceFacts.zeroPageResidents));
    residents.delete(bindingLabel("global", placed.plan.sourceFacts.zeroPageResidents![0]!.global));
    expect(run({ residents })).toBeUndefined();
  });

  it("refuses work interleaved with argument staging", () => {
    const { block, index } = calls()[0]!;
    const intervening = machineInstruction(placed.pipeline.profile.cpu, "nop", "implied", null);
    const functions = editBlock(block, (instructions) => [
      ...instructions.slice(0, index - 2),
      intervening,
      ...instructions.slice(index - 2),
    ]);
    expect(run({ functions })).toBeUndefined();
  });

  it("refuses an escaped address even when both normal calls agree", () => {
    const { startup } = placed.pipeline.lowered.program;
    const [entry, ...rest] = startup.blocks;
    const expose = machineInstruction(placed.pipeline.profile.cpu, "lda", "immediate", {
      kind: "label",
      label: leaf.id,
      addressByte: "low",
    });
    expect(
      run({
        startup: {
          ...startup,
          blocks: [{ ...entry!, instructions: [expose, ...entry!.instructions] }, ...rest],
        },
      }),
    ).toBeUndefined();
  });

  it("refuses a leaf whose first instruction reads the original incoming status", () => {
    const observe = machineInstruction(placed.pipeline.profile.cpu, "php", "implied", null);
    const functions = editBlock(leaf.blocks[0]!, (instructions) => [observe, ...instructions]);
    expect(run({ functions })).toBeUndefined();
  });

  it("refuses a second callee load even if it reads the same plain parameter byte", () => {
    const functions = editBlock(leaf.blocks[0]!, ([load, ...tail]) => [
      load!,
      { ...load! },
      ...tail,
    ]);
    expect(run({ functions })).toBeUndefined();
  });

  it("refuses a parameter read that the supported callee forms cannot replace", () => {
    const parameters = placed.pipeline.lowered.inventory.requests.filter(
      ({ owner, storageClass }) => owner === leaf.sourceFunction && storageClass === "parameter",
    );
    const block = leaf.blocks.find(({ instructions }) =>
      instructions.some(
        ({ opcode, operand }) =>
          opcode === "cmp" &&
          operand?.kind === "storage" &&
          operand.requestId === parameters[1]!.id,
      ),
    )!;
    const functions = editBlock(block, (instructions) =>
      instructions.map((instruction) =>
        instruction.opcode === "cmp" && instruction.mode === "storage"
          ? machineInstruction(placed.pipeline.profile.cpu, "ldx", "storage", instruction.operand)
          : instruction,
      ),
    );
    expect(run({ functions })).toBeUndefined();
  });

  it("refuses an additional parameter observation outside the replaced caller windows", () => {
    const { block, index } = calls()[0]!;
    const oldHome = block.instructions[index - 3]!.operand;
    const additional = machineInstruction(placed.pipeline.profile.cpu, "lda", "storage", oldHome);
    const functions = editBlock(block, (instructions) => [...instructions, additional]);
    expect(run({ functions })).toBeUndefined();
  });

  it("refuses a leaf whose source effects could change a resident byte", () => {
    const program = placed.pipeline.program;
    const binding = placed.plan.sourceFacts.zeroPageResidents![1]!.global;
    const effects = program.effects.map((effect) =>
      effect.function === leaf.sourceFunction
        ? { ...effect, writes: [{ binding, path: [], readonly: false }] }
        : effect,
    );
    expect(run({ program: { ...program, effects } })).toBeUndefined();
  });

  it("refuses when an independently callable root could interleave a write", () => {
    const program = placed.pipeline.program;
    const roots = [...program.roots, { kind: "callable" as const, function: leaf.sourceFunction! }];
    expect(run({ program: { ...program, roots } })).toBeUndefined();
  });
});

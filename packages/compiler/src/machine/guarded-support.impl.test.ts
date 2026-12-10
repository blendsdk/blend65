import { beforeAll, expect, it } from "vitest";
import { roomSource } from "../../test-support/actor-publication-fixture.js";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { machineStorageAccesses } from "../storage/interference.js";
import { guardSupportOnFreshFire, guardedSupportShape } from "./guarded-support.js";
import { inputGuardShape } from "./input-guard-shape.js";
import { bindingLabel, machineCost, machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";

/** Match against the measured private-argument entrant, before this rewrite is applied. */
type Candidate = ReturnType<ReturnType<typeof spriteSuffixCostFixture>["frameCandidate"]>;

let incumbent: Candidate;
let player: MachineFunction;
let floor: MachineFunction;
let motion: MachineBlock;
let stepLabel: string;

beforeAll(() => {
  incumbent = spriteSuffixCostFixture(roomSource).frameCandidate(
    ":zero-page-residents:private-byte-arguments:sprite-between-bodies",
  );
  const [source] = incumbent.plan.sourceFacts.inputGuardFunctions ?? [];
  const shape = source === undefined ? undefined : inputGuardShape(source);
  const gate =
    shape === undefined ? undefined : guardedSupportShape(incumbent.pipeline.program, shape);
  if (shape === undefined || gate === undefined) throw new Error("Missing guarded support source");
  const { functions } = incumbent.pipeline.lowered.program;
  player = functions.find(({ sourceFunction }) => sourceFunction === source!.id)!;
  floor = functions.find(({ sourceFunction }) => sourceFunction === shape.call.callee)!;
  motion = player.blocks.find(({ label }) => label.endsWith(".boolean.fire.next"))!;
  stepLabel = bindingLabel("global", gate.steps);
}, 120_000);

/** Exercise admission with the actual symbolic closure or one local mutation. */
function run(
  functions = incumbent.pipeline.lowered.program.functions,
  program: WholeProgram = incumbent.pipeline.program,
) {
  const { lowered, profile } = incumbent.pipeline;
  return guardSupportOnFreshFire(
    program,
    { ...lowered.program, functions },
    incumbent.plan.sourceFacts.inputGuardFunctions!,
    lowered.inventory,
    profile.cpu,
  );
}

/** Change only the selected machine block; leave symbolic source and ownership intact. */
function edit(block: MachineBlock, replacement: Partial<MachineBlock>) {
  return incumbent.pipeline.lowered.program.functions.map((fn) =>
    fn.blocks.includes(block)
      ? {
          ...fn,
          blocks: fn.blocks.map((row) => (row === block ? { ...row, ...replacement } : row)),
        }
      : fn,
  );
}

/** Insert a direct access using the operand of the genuine jump-state store. */
function accessJump(opcode: "lda" | "sta"): MachineInstruction {
  return machineInstruction(incumbent.pipeline.profile.cpu, opcode, "zero-page", {
    kind: "label",
    label: stepLabel,
  });
}

it("reorders only the launch and replaces the dead Boolean reservation's uses", () => {
  const result = run();
  expect(result).toBeDefined();
  if (result === undefined) return;
  const next = result.functions.find(({ id }) => id === player.id)!;
  expect(next.unmaterializedHomes).toContain(result.supportHome);
  const accesses = machineStorageAccesses([
    incumbent.pipeline.lowered.program.startup,
    ...result.functions,
  ]);
  expect(accesses.has(result.supportHome)).toBe(false);
  expect(next.blocks[0]!.instructions.map(({ opcode }) => opcode)).toEqual(["ldy", "lda", "and"]);
  const beforeMovement = next.blocks.slice(0, next.blocks.indexOf(motion));
  expect(beforeMovement.flatMap(({ instructions }) => instructions)).toContainEqual(
    expect.objectContaining({
      opcode: "sta",
      operand: expect.objectContaining({ label: stepLabel }),
    }),
  );
  expect(result.functions.find(({ id }) => id === floor.id)).toBe(floor);
});

it("refuses a read that could observe the moved jump-state store", () => {
  expect(
    run(edit(motion, { instructions: [accessJump("lda"), ...motion.instructions] })),
  ).toBeUndefined();
});

it("refuses a crossed write that could change the early assignment's value", () => {
  expect(
    run(edit(motion, { instructions: [accessJump("sta"), ...motion.instructions] })),
  ).toBeUndefined();
});

it("refuses to skip a possible infinite loop", () => {
  const entry = floor.blocks[0]!;
  const cost = machineCost(incumbent.pipeline.profile.cpu, "jmp", "absolute");
  expect(
    run(
      edit(entry, {
        terminator: { kind: "jump", opcode: "jmp", target: entry.label, cost },
      }),
    ),
  ).toBeUndefined();
});

it("refuses to skip a leaf that could trap", () => {
  const entry = floor.blocks[0]!;
  const trap = machineInstruction(incumbent.pipeline.profile.cpu, "brk", "implied", null);
  expect(run(edit(entry, { instructions: [trap, ...entry.instructions] }))).toBeUndefined();
});

it("refuses another observer of the support home", () => {
  const selected = run();
  expect(selected).toBeDefined();
  const home = machineInstruction(incumbent.pipeline.profile.cpu, "lda", "storage", {
    kind: "storage",
    requestId: selected!.supportHome,
  });
  const tail = player.blocks.find(
    ({ instructions }) =>
      instructions[0]?.opcode === "sty" && instructions[0].operand?.kind === "label",
  )!;
  expect(run(edit(tail, { instructions: [...tail.instructions, home] }))).toBeUndefined();
});

it("refuses an independently callable writer", () => {
  const { program } = incumbent.pipeline;
  const roots = [...program.roots, { kind: "callable" as const, function: player.sourceFunction! }];
  expect(run(undefined, { ...program, roots })).toBeUndefined();
});

it("refuses another source edge into the old late fire test", () => {
  const [source] = incumbent.plan.sourceFacts.inputGuardFunctions!;
  const original = inputGuardShape(source!)!;
  const lateFire = original.rightGuard.next;
  const withBackEdge = {
    ...source!,
    blocks: [
      ...source!.blocks,
      {
        ...lateFire,
        id: "another-fire-entry",
        operations: [],
        terminator: { kind: "jump" as const, target: lateFire.id },
      },
    ],
  };
  const otherwiseEligible = inputGuardShape(withBackEdge);
  expect(otherwiseEligible).toBeDefined();
  expect(guardedSupportShape(incumbent.pipeline.program, otherwiseEligible!)).toBeUndefined();
});

import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import { machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "./machine-types.js";
import { selectPrivateFloorCarry } from "./private-floor-carry.js";
import { selectPrivateFrameWin } from "./private-frame-win.js";
import { privateFrameContinuationProgram } from "../services/size-private-frame-win.js";

/** Reuse the qualified predecessor to exercise the exact real symbolic control graph. */
async function setup() {
  const example = new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url);
  const candidates = spriteSuffixCostFixture(await readFile(example, "utf8"));
  const held = candidates.frameCandidate(
    ":guarded-column-updates:held-drawing-tile:later-equal-fill:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const selected = candidates.frameCandidate(
    ":private-floor-carry:frame-win-carry:enemy-reversal-branch:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const { pipeline, plan } = held;
  const [player] = plan.sourceFacts.inputGuardFunctions ?? [];
  const source = selected.plan.sourceFacts.privateFrameWinCarry;
  if (player === undefined || source === undefined) throw new Error("Missing exact proof inputs");
  const cpu = candidates.checked.profile.cpu;
  const proofFor = (draft: MachineProgram) => {
    const floor = selectPrivateFloorCarry(pipeline.program, draft, player, cpu);
    if (floor === undefined) throw new Error("Mutation did not reach the frame proof");
    return selectPrivateFrameWin(
      pipeline.program,
      { startup: draft.startup, functions: floor.functions },
      source,
      floor,
      cpu,
    );
  };
  const machine = pipeline.lowered.program;
  const proof = proofFor(machine);
  if (proof === undefined) throw new Error("No private frame win proof");
  return {
    cpu,
    machine,
    proof,
    proofFor,
    linked: selected.shared.layout.program,
    residentEnd: candidates.checked.profile.packager.residentEnd,
    results: selected.shared.certificate.inventory.results,
  };
}

/** Change only the named block of an otherwise authentic body. */
function changeBlock(
  body: MachineFunction,
  label: string,
  update: (block: MachineBlock) => MachineBlock,
): MachineFunction {
  return {
    ...body,
    blocks: body.blocks.map((block) => (block.label === label ? update(block) : block)),
  };
}

let fixture: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  fixture = await setup();
}, 120_000);

it("closes the frame carry receipt alongside the independent floor result", () => {
  const { results, proof, linked, residentEnd } = fixture;
  expect(results.find(({ function: owner }) => owner === proof.result.function)?.location).toEqual(
    proof.result.location,
  );
  expect(
    results.filter(({ location }) => location.kind === "private-floor-predicate"),
  ).toHaveLength(1);
  const linkedFrame = linked.functions.find(({ id }) => id === proof.frame);
  expect(linkedFrame?.blocks.filter(({ terminator }) => terminator.kind === "return")).toHaveLength(
    1,
  );
  expect(privateFrameContinuationProgram(linked, proof, residentEnd)).toBeDefined();
});

it("refuses a frame equality below the floor proof's reachable row maximum", () => {
  const { machine, cpu, proof, proofFor } = fixture;
  const body = machine.functions.find(({ id }) => id === proof.frame)!;
  const row = body.blocks.find(({ label }) => label === proof.row)!;
  expect(row.instructions[1]?.operand).toEqual({ kind: "immediate", value: 20 });
  const narrower = changeBlock(body, row.label, (block) => ({
    ...block,
    instructions: [
      block.instructions[0]!,
      machineInstruction(cpu, "eor", "immediate", { kind: "immediate", value: 19 }),
    ],
  }));
  expect(
    proofFor({
      ...machine,
      functions: machine.functions.map((fn) => (fn === body ? narrower : fn)),
    }),
  ).toBeUndefined();
});

it("refuses a token initializer whose nonzero value has bit zero clear", () => {
  const { machine, cpu, proof, proofFor } = fixture;
  const entry = machine.startup.blocks[0]!;
  const store = entry.instructions.findIndex(
    ({ opcode, operand }) =>
      opcode === "sta" && operand?.kind === "label" && operand.label === proof.tokenHome,
  );
  expect(store).toBeGreaterThan(0);
  const load = (value: number) =>
    machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value });
  const startup = changeBlock(machine.startup, entry.label, (block) => ({
    ...block,
    instructions: [
      ...block.instructions.slice(0, store),
      load(2),
      block.instructions[store]!,
      load(0),
      ...block.instructions.slice(store + 1),
    ],
  }));
  expect(proofFor({ ...machine, startup })).toBeUndefined();
});

it("refuses a second use of the frame return", () => {
  const { machine, proof, proofFor } = fixture;
  const main = machine.functions.find(({ id }) => id === proof.main)!;
  const producer = main.blocks.find(({ label }) => label === proof.result.location.consumer)!;
  const entry = main.blocks[0]!;
  const extra = changeBlock(main, entry.label, (block) => ({
    ...block,
    instructions: [...block.instructions, producer.instructions[0]!],
  }));
  expect(
    proofFor({ ...machine, functions: machine.functions.map((fn) => (fn === main ? extra : fn)) }),
  ).toBeUndefined();
});

it("refuses a reversal store preceded by a flag clobber", () => {
  const { machine, cpu, proof, proofFor } = fixture;
  const enemy = machine.functions.find(({ id }) => id === proof.enemy)!;
  const changed = changeBlock(enemy, proof.reversalStore, (block) => ({
    ...block,
    instructions: [
      machineInstruction(cpu, "cmp", "immediate", { kind: "immediate", value: 1 }),
      ...block.instructions,
    ],
  }));
  expect(
    proofFor({
      ...machine,
      functions: machine.functions.map((fn) => (fn === enemy ? changed : fn)),
    }),
  ).toBeUndefined();
});

it("refuses a linked false edge one byte away from its actual fetch", () => {
  const { proof, linked, residentEnd } = fixture;
  const enemy = linked.functions.find(({ id }) => id === proof.enemy)!;
  const displaced = changeBlock(enemy, proof.falseReversal, (block) => ({
    ...block,
    origin: block.origin! + 1,
  }));
  expect(
    privateFrameContinuationProgram(
      { ...linked, functions: linked.functions.map((fn) => (fn === enemy ? displaced : fn)) },
      proof,
      residentEnd,
    ),
  ).toBeUndefined();
});

it.each(["column", "row", "returned"] as const)(
  "refuses an earlier linked branch into the frame's %s block",
  (destination) => {
    const { proof, linked, residentEnd } = fixture;
    const frame = linked.functions.find(({ id }) => id === proof.frame)!;
    const entry = frame.blocks[0]!;
    const branch = entry.terminator;
    if (branch.kind !== "branch") throw new Error("Missing earlier linked frame branch");
    const bypass = changeBlock(frame, entry.label, (block) => ({
      ...block,
      terminator: { ...branch, target: proof[destination] },
    }));
    const accepted = privateFrameContinuationProgram(
      { ...linked, functions: linked.functions.map((fn) => (fn === frame ? bypass : fn)) },
      proof,
      residentEnd,
    );
    expect(accepted !== undefined).toBe(false);
  },
);

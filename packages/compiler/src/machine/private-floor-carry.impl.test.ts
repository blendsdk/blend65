import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import { guardedSupportShape } from "./guarded-support.js";
import { inputGuardShape } from "./input-guard-shape.js";
import { bindingLabel } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "./machine-types.js";
import { selectPrivateFloorCarry } from "./private-floor-carry.js";
import { residentOperation } from "./private-floor-state.js";

/** Reuse the actual selected predecessor, with the original byte return. */
async function setup() {
  const example = new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url);
  const candidates = spriteSuffixCostFixture(await readFile(example, "utf8"));
  const baseline = candidates.frameCandidate(
    ":guarded-column-updates:held-drawing-tile:later-equal-fill:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const { pipeline, plan } = baseline;
  const [player] = plan.sourceFacts.inputGuardFunctions ?? [];
  if (player === undefined) throw new Error("Missing guarded player function");
  const shape = inputGuardShape(player);
  const gate = shape === undefined ? undefined : guardedSupportShape(pipeline.program, shape);
  if (gate === undefined) throw new Error("Missing selected guarded support");
  const { program: machine } = pipeline.lowered;
  const proofFor = (draft: MachineProgram) =>
    selectPrivateFloorCarry(pipeline.program, draft, player, candidates.checked.profile.cpu);
  const proof = proofFor(machine);
  if (proof === undefined) throw new Error("Missing private floor carry proof");
  const carry = candidates.frameCandidate(
    ":guarded-column-updates:private-floor-carry:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  return {
    machine,
    proof,
    proofFor,
    previousResults: baseline.shared.certificate.inventory.results,
    carryResults: carry.shared.certificate.inventory.results,
    feet: bindingLabel("global", gate.feet),
    launch: gate.launch,
  };
}

/** Change one real symbolic block without changing any source facts. */
function changeBlock(
  body: MachineFunction,
  label: string,
  change: (block: MachineBlock) => MachineBlock,
): MachineFunction {
  return {
    ...body,
    blocks: body.blocks.map((block) => (block.label === label ? change(block) : block)),
  };
}

let fixture: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  fixture = await setup();
}, 120_000);

it("keeps both JSRs and defines carry on each private return path", () => {
  const { proof } = fixture;
  const leaf = proof.functions.find(({ id }) => id === proof.leaf);
  const returns = leaf?.blocks.filter(({ terminator }) => terminator.kind === "return");
  expect(returns).toHaveLength(2);
  for (const block of returns ?? []) expect(block.instructions.at(-1)?.opcode).toBe("cmp");
  const caller = proof.functions.find(({ id }) => id === proof.caller);
  for (const label of [proof.support, proof.gravity]) {
    const block = caller?.blocks.find((block) => block.label === label);
    expect(block?.instructions.map(({ opcode }) => opcode)).toEqual(["jsr"]);
    expect(block?.terminator).toMatchObject({ kind: "branch", opcode: "bcs" });
  }
});

it("closes only the selected leaf result as a private predicate instead of a byte in A", () => {
  const { previousResults, carryResults, proof } = fixture;
  const isFloor = ({ function: owner }: (typeof carryResults)[number]) =>
    owner === proof.result.function;
  expect(previousResults.filter(isFloor).map(({ location }) => location)).toEqual([{ kind: "a" }]);
  expect(carryResults.filter(isFloor).map(({ location }) => location)).toEqual([
    { kind: "private-floor-predicate", support: proof.support, gravity: proof.gravity },
  ]);
  expect(carryResults.filter((row) => !isFloor(row))).toEqual(
    previousResults.filter((row) => !isFloor(row)),
  );
});

it("refuses a startup row above ground, where equality and less-than are both false", () => {
  const { machine, proofFor, feet } = fixture;
  const entry = machine.startup.blocks[0]!;
  const store = entry.instructions.findIndex(
    ({ opcode, operand }) =>
      opcode === "sta" && operand?.kind === "label" && operand.label === feet,
  );
  const load = entry.instructions[store - 1];
  if (store < 1 || load?.opcode !== "lda" || load.operand?.kind !== "immediate")
    throw new Error("Missing exact row initializer");
  expect(load.operand.value).toBe(20);
  const startup = changeBlock(machine.startup, entry.label, (block) => ({
    ...block,
    instructions: block.instructions.map((op) =>
      op === load ? { ...op, operand: { kind: "immediate", value: 21 } } : op,
    ),
  }));
  expect(proofFor({ ...machine, startup })).toBeUndefined();
});

it("refuses a third call even if it is another ordinary JSR to the same entry", () => {
  const { machine, proof, proofFor } = fixture;
  const caller = machine.functions.find(({ id }) => id === proof.caller);
  const call = caller?.blocks.find(({ label }) => label === proof.support)?.instructions[0];
  if (caller === undefined || call?.opcode !== "jsr") throw new Error("Missing support call");
  const entry = caller.blocks[0]!;
  const functions = machine.functions.map((body) =>
    body === caller
      ? changeBlock(body, entry.label, (block) => ({
          ...block,
          instructions: [call, ...block.instructions],
        }))
      : body,
  );
  expect(proofFor({ ...machine, functions })).toBeUndefined();
});

it("refuses a side entry into the otherwise guarded launch", () => {
  const { machine, proof, proofFor, launch } = fixture;
  const caller = machine.functions.find(({ id }) => id === proof.caller);
  const entry = caller?.blocks[0];
  if (entry?.terminator.kind !== "branch") throw new Error("Missing guarded entrance");
  const branch = entry.terminator;
  const functions = machine.functions.map((body) =>
    body === caller
      ? changeBlock(body, entry.label, (block) => ({
          ...block,
          terminator: { ...branch, target: launch },
        }))
      : body,
  );
  expect(proofFor({ ...machine, functions })).toBeUndefined();
});

it("refuses an extra decrement that breaks the row-to-count induction", () => {
  const { machine, proof, proofFor, feet } = fixture;
  const caller = machine.functions.find(({ id }) => id === proof.caller);
  const rise = caller?.blocks.find(({ instructions }) =>
    residentOperation(instructions[0], "dec", feet),
  );
  if (rise === undefined) throw new Error("Missing rise update");
  const functions = machine.functions.map((body) =>
    body === caller
      ? changeBlock(body, rise.label, (block) => ({
          ...block,
          instructions: [block.instructions[0]!, ...block.instructions],
        }))
      : body,
  );
  expect(proofFor({ ...machine, functions })).toBeUndefined();
});

/** The selected program with the floor leaf's unmaterialized homes replaced. */
function withLeafHomes(change: (homes: readonly string[]) => readonly string[]): MachineProgram {
  const { machine, proof } = fixture;
  return {
    ...machine,
    functions: machine.functions.map((fn) =>
      fn.id === proof.leaf
        ? { ...fn, unmaterializedHomes: change(fn.unmaterializedHomes ?? []) }
        : fn,
    ),
  };
}

it("names the leaf's two parameter homes rather than counting unmaterialized homes", () => {
  const leaf = fixture.machine.functions.find(({ id }) => id === fixture.proof.leaf);
  expect(leaf?.unmaterializedHomes?.map((id) => id.split(":")[3])).toEqual([
    "parameter",
    "parameter",
  ]);
  // A third home some other rewrite emptied says nothing about the arguments.
  const unrelated = "machine:src/game.blend:1:2:retained-value:function:src/game.blend:1:2:v1";
  expect(fixture.proofFor(withLeafHomes((homes) => [...homes, unrelated]))).toBeDefined();
  // Without one of the two parameter homes, the leaf does not take both in registers.
  expect(fixture.proofFor(withLeafHomes((homes) => [homes[0]!, unrelated]))).toBeUndefined();
});

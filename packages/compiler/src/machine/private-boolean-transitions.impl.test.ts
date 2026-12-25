import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { privateFrameContinuationProgram } from "../services/size-private-frame-win.js";
import { bindingLabel, machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "./machine-types.js";
import { selectPrivateFloorCarry } from "./private-floor-carry.js";
import { selectPrivateFrameWin } from "./private-frame-win.js";

/** Reprove the literal form from the unmodified floor graph before testing each substitution. */
async function setup() {
  const example = new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url);
  const candidates = spriteSuffixCostFixture(await readFile(example, "utf8"));
  const prior = candidates.frameCandidate(
    ":drawing-bias-fill:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const selected = candidates.frameCandidate(
    ":drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const { pipeline } = candidates.frameCandidate(
    ":guarded-column-updates:held-drawing-tile:later-equal-fill:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const { cpu, packager } = candidates.checked.profile;
  const source = selected.plan.sourceFacts.privateFrameWinCarry;
  const player = selected.plan.sourceFacts.privateFloorCarry;
  if (!source || !player) throw new Error("Missing frame or floor source");
  const draft = pipeline.lowered.program;
  const floor = selectPrivateFloorCarry(pipeline.program, draft, player, cpu);
  if (!floor) throw new Error("Expected the real floor proof");
  const symbolic = { ...draft, functions: floor.functions };
  const prove = (machine: MachineProgram, use = true, program = pipeline.program) =>
    selectPrivateFrameWin(
      program,
      machine,
      source,
      { ...floor, functions: machine.functions },
      cpu,
      use,
    );
  const proof = prove(symbolic);
  const sites = proof?.transitions;
  if (!proof || !sites) throw new Error("Expected the guarded transitions on the real frame");
  const linked = selected.shared.layout.program;
  const accept = (program: MachineProgram) =>
    privateFrameContinuationProgram(program, proof, packager.residentEnd) !== undefined;
  const { checked, reference } = candidates;
  const { shared, pipeline: placement } = selected;
  const effects = (program: MachineProgram) =>
    validateResidualEffects({
      checked,
      reference,
      candidate: {
        lowered: placement.lowered,
        shared: { ...shared, layout: { ...shared.layout, program } },
      },
    });
  return {
    cpu,
    prior,
    selected,
    symbolic,
    linked,
    proof,
    sites,
    prove,
    accept,
    effects,
    program: pipeline.program,
  };
}

/** Replace a single real block. A missing or ambiguous mutation target fails the fixture. */
function mutate(
  program: MachineProgram,
  label: string,
  update: (block: MachineBlock) => MachineBlock,
): MachineProgram {
  let hits = 0;
  const change = (body: MachineFunction) => ({
    ...body,
    blocks: body.blocks.map((block) => {
      if (block.label !== label) return block;
      hits++;
      return update(block);
    }),
  });
  const changed = {
    ...program,
    startup: change(program.startup),
    functions: program.functions.map(change),
  };
  expect(hits).toBe(1);
  return changed;
}

let fixture: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  fixture = await setup();
}, 120_000);

it("should close both frame results with distinct prices and the original private ABI", () => {
  const { prior, selected, accept, linked, proof, symbolic, prove } = fixture;
  expect(prior.cost.programBytes).toBe(1187);
  expect(selected.cost.programBytes).toBe(1182);
  const literal = prove(symbolic, false);
  expect(literal).toBeDefined();
  expect(literal?.transitions).toBeUndefined();
  expect(prior.pipeline.lowered.privateFrameWin?.result).toEqual(proof.result);
  expect(selected.shared.certificate.inventory.results).toEqual(
    prior.shared.certificate.inventory.results,
  );
  expect(accept(linked)).toBe(true);
  expect(fixture.effects(linked).kind).toBe("complete");
  expect(accept(prior.shared.layout.program)).toBe(false);
});

it.each(["direction", "note"] as const)("should refuse a noncanonical %s seed", (name) => {
  const { symbolic, cpu, sites, prove, accept, linked } = fixture;
  const wrongSeed = (program: MachineProgram) =>
    mutate(program, program.startup.blocks[0]!.label, (block) => {
      const store = block.instructions.findIndex(
        ({ opcode, operand }) =>
          opcode === "sta" && operand?.kind === "label" && operand.label === sites[name],
      );
      expect(store).toBeGreaterThan(0);
      const load = (value: number) =>
        machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value });
      return {
        ...block,
        instructions: [
          ...block.instructions.slice(0, store),
          load(2),
          block.instructions[store]!,
          load(name === "direction" ? 1 : 0),
          ...block.instructions.slice(store + 1),
        ],
      };
    });
  const changed = wrongSeed(symbolic);
  expect(prove(changed, false)).toBeDefined();
  expect(prove(changed)).toBeUndefined();
  expect(accept(wrongSeed(linked))).toBe(false);
});

it.each(["direction", "note"] as const)("should reject a second unrelated %s writer", (home) => {
  const { symbolic, prove, cpu, sites } = fixture;
  const changed = mutate(symbolic, sites.join, (block) => ({
    ...block,
    instructions: [
      machineInstruction(cpu, "sty", "absolute", { kind: "label", label: sites[home], offset: 0 }),
      ...block.instructions,
    ],
  }));
  expect(prove(changed, false)).toBeDefined();
  expect(prove(changed)).toBeUndefined();
});

it.each(["turn", "release", "collect"] as const)("should reject a second entry into %s", (key) => {
  const { symbolic, proof, sites, prove, linked, accept } = fixture;
  const bypass = (machine: MachineProgram) => {
    const body = machine.functions.find(
      ({ id }) => id === (key === "turn" ? proof.enemy : proof.frame),
    )!;
    const from =
      key === "turn"
        ? proof.reversalTest
        : key === "release"
          ? sites.tests[0]!
          : body.blocks[0]!.label;
    return mutate(machine, from, (block) => {
      const edge = block.terminator;
      if (edge.kind !== "branch") throw new Error("Expected a second branch");
      const arm = edge.opcode === "beq" ? "fallthrough" : "target";
      return { ...block, terminator: { ...edge, [arm]: sites[key] } };
    });
  };
  const changed = bypass(symbolic);
  expect(prove(changed, false)).toBeDefined();
  expect(prove(changed)).toBeUndefined();
  expect(accept(bypass(linked))).toBe(false);
});

it.each([0, 1, 2])("should reject an intervening X definition at comparison %i", (index) => {
  const { symbolic, cpu, sites, prove, linked, accept } = fixture;
  const clobber = (machine: MachineProgram) =>
    mutate(machine, sites.tests[index]!, (block) => ({
      ...block,
      instructions: [
        machineInstruction(cpu, "ldx", "immediate", { kind: "immediate", value: 7 }),
        ...block.instructions.slice(1),
      ],
    }));
  const changed = clobber(symbolic);
  expect(prove(changed, false)).toBeDefined();
  expect(prove(changed)).toBeUndefined();
  expect(accept(clobber(linked))).toBe(false);
});

it.each([1, 3, 5, 6])("should reject a missing collection store at index %i", (index) => {
  const { sites, linked, accept, cpu } = fixture;
  const changed = mutate(linked, sites.collect, (block) => ({
    ...block,
    instructions: block.instructions.map((op, i) =>
      i === index ? machineInstruction(cpu, "sty", "absolute", op.operand) : op,
    ),
  }));
  expect(accept(changed)).toBe(false);
});

it.each(["left", "turn", "release", "guard", "collect"] as const)(
  "should refuse a stale physical successor for %s",
  (key) => {
    const { linked, sites, accept } = fixture;
    expect(
      accept(mutate(linked, sites[key], (block) => ({ ...block, origin: block.origin! + 1 }))),
    ).toBe(false);
  },
);

it.each(["tax", "php", "ror"])("should reject a live %s use after left reversal", (opcode) => {
  const { linked, sites, accept, cpu, proof } = fixture;
  const enemy = linked.functions.find(({ id }) => id === proof.enemy)!;
  const left = enemy.blocks.find(({ label }) => label === sites.left)!;
  const edge = left.terminator;
  if (edge.kind !== "branch" || edge.opcode !== "bne") throw new Error("Expected placed left turn");
  const read = machineInstruction(cpu, opcode, opcode === "ror" ? "accumulator" : "implied", null);
  const changed = mutate(linked, edge.target, (block) => ({
    ...block,
    instructions: [read, ...block.instructions],
  }));
  expect(accept(changed)).toBe(false);
});

it("should reject carry alone surviving the left comparison", () => {
  const { linked, sites, accept, cpu, proof } = fixture;
  const enemy = linked.functions.find(({ id }) => id === proof.enemy)!;
  const edge = enemy.blocks.find(({ label }) => label === sites.left)!.terminator;
  if (edge.kind !== "branch" || edge.opcode !== "bne") throw new Error("Expected placed left turn");
  const changed = mutate(linked, edge.target, (block) => {
    // The existing load replaces A, N and Z. Only C reaches the add.
    const [load, compare, ...rest] = block.instructions;
    expect(load?.opcode).toBe("lda");
    expect(compare).toMatchObject({ opcode: "eor", mode: "immediate" });
    const add = machineInstruction(cpu, "adc", "immediate", compare!.operand);
    return { ...block, instructions: [load!, add, ...rest] };
  });
  expect(accept(changed)).toBe(false);
});

it("should reject a live X read after a collection miss", () => {
  const { cpu, linked, sites, accept } = fixture;
  const changed = mutate(linked, sites.join, (block) => ({
    ...block,
    instructions: [machineInstruction(cpu, "txa", "implied", null), ...block.instructions],
  }));
  expect(accept(changed)).toBe(false);
});

it.each([
  ["release", 1],
  ["collect", 3],
  ["collect", 5],
] as const)("should require the raw source occurrence on %s store %i", (site, index) => {
  const { linked, sites, effects } = fixture;
  const changed = mutate(linked, sites[site], (block) => {
    expect(block.instructions[index]?.observerOrigins?.[0]?.kind).toBe("raw");
    return {
      ...block,
      instructions: block.instructions.map((op, i) =>
        i === index ? { ...op, observerOrigins: [] } : op,
      ),
    };
  });
  expect(effects(changed).kind).not.toBe("complete");
});

it.each(["direction", "note"] as const)("should refuse a public %s byte", (name) => {
  const { program, symbolic, proof, prove, sites } = fixture;
  const globals = program.semantic.globals.map((g) =>
    bindingLabel("global", g.id) === sites[name] ? { ...g, exported: true } : g,
  );
  expect(globals.filter((g, i) => g !== program.semantic.globals[i])).toHaveLength(1);
  const visible = { ...program, semantic: { ...program.semantic, globals } };
  expect(prove(symbolic, false, visible)?.result).toEqual(proof.result);
  expect(prove(symbolic, true, visible)).toBeUndefined();
});

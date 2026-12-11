import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import type { MachineBlock } from "../machine/machine-types.js";
import { selectOptimizationCandidate } from "../machine/optimization-cost.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import {
  heldRawRows,
  heldRowTilePair,
  orderedScreenFills,
  rawOrdinalRows,
} from "../semantic/ordered-raw-writes.js";
import { closeHeldDrawingTileCandidates } from "./size-held-drawing-tile.js";
import { validateHeldRawRows } from "./size-observer-screen-fill.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
  validateApplicationCandidateStartup,
} from "./size-selection.js";

/** Give each row independent source bounds and one checked screen page. */
function drawingSource(tile = 160) {
  const { checked, reference } = effectFixture(`module Game;
    function main(): void {
      let cell: word = 0;
      while (cell < 1000) { poke($0400 + cell, 32); poke($D800 + cell, 1); cell = cell + 1; }
      let column: word = 0;
      while (column < 40) { poke($0720 + column, 160); column = column + 1; }
      column = 11;
      while (column < 16) { poke($06a8 + column, ${tile}); column = column + 1; }
    }`);
  const loops = deriveFixedLoopFacts(checked.program, checked.loopNesting, true);
  const ordinalRows = rawOrdinalRows(loops);
  return { checked, reference, loops, ordinalRows, rows: heldRawRows(ordinalRows) };
}

/** Recover the real placed row proof and the blocks used by the controls. */
function placedDrawing() {
  const { checked, reference, loops, ordinalRows, rows } = drawingSource();
  const [base] = sizeSelectionPlans({ checked });
  const pair = heldRowTilePair(rows);
  if (base === undefined || pair === undefined) throw new Error("Missing consecutive held rows");
  const result = closeSizeCandidate({
    checked,
    reference,
    plan: {
      ...base,
      sourceFacts: {
        ...base.sourceFacts,
        orderedScreenFills: orderedScreenFills(checked.program, loops),
        rawOrdinalRows: ordinalRows,
        heldRawRows: rows,
        reuseHeldDrawingTile: true,
      },
    },
  });
  if (result.kind !== "complete") throw new Error(JSON.stringify(result));
  const { shared, pipeline } = result.value;
  const { layout } = shared;
  const owner = layout.program.functions.find(
    ({ sourceFunction }) => sourceFunction === pair.consumer.function.id,
  );
  if (owner === undefined) throw new Error("Missing placed drawing body");
  const blockFor = (source: typeof pair.consumer.body) => {
    const label = owner.observerBlocks?.find(([block]) => block === source)?.[1][0];
    const block = owner.blocks.find((block) => block.label === label);
    if (block === undefined) throw new Error("Missing placed drawing block");
    return block;
  };
  const producer = blockFor(pair.producer.body);
  const setup = blockFor(pair.consumer.preheader);
  const consumer = blockFor(pair.consumer.body);
  const entry = owner.blocks[0]!;
  const tile = blockFor(pair.producer.preheader).instructions[1]!;
  const exit = producer.terminator;
  if (exit.kind !== "branch" || exit.fallthrough !== setup.label)
    throw new Error("Expected direct first-row fallthrough");

  /** Run the actual final observer with only the placed bodies substituted. */
  const observe = (blocks: readonly MachineBlock[]) => {
    const functions = layout.program.functions.map((fn) => (fn === owner ? { ...fn, blocks } : fn));
    return validateHeldRawRows(
      {
        checked,
        reference,
        candidate: {
          lowered: pipeline.lowered,
          shared: { ...shared, layout: { ...layout, program: { ...layout.program, functions } } },
        },
      },
      rows,
      new Set(),
    );
  };
  return { owner, producer, setup, consumer, entry, tile, exit, observe };
}

let drawing: ReturnType<typeof placedDrawing>;
beforeAll(() => {
  drawing = placedDrawing();
});

it("keeps X setup and proves both stores when the producer alone carries the tile", () => {
  const { owner, setup, observe } = drawing;
  expect(setup.instructions.map(({ opcode }) => opcode)).toEqual(["ldx"]);
  expect(observe(owner.blocks)).toMatchObject({ writes: expect.any(Set) });
  const different = drawingSource(161).rows;
  expect(different).toHaveLength(2);
  expect(heldRowTilePair(different)).toBeUndefined();
});

it.each(["side entry", "direct entry", "clobber"] as const)(
  "refuses a %s on the route carrying A",
  (change) => {
    const { owner, setup, producer, entry, tile, exit, observe } = drawing;
    const throughClobber: MachineBlock = {
      ...setup,
      label: `${setup.label}.clobber`,
      instructions: [{ ...tile, operand: { kind: "immediate", value: 161 } }],
      terminator: { kind: "fallthrough", target: setup.label },
    };
    const blocks =
      change === "direct entry"
        ? [setup, ...owner.blocks.filter((block) => block !== setup)]
        : owner.blocks.map((block) => {
            if (change === "side entry" && block === entry)
              return { ...block, terminator: { ...exit, target: setup.label } };
            if (change === "clobber" && block === producer)
              return { ...block, terminator: { ...exit, fallthrough: throughClobber.label } };
            return block;
          });
    expect(observe(change === "clobber" ? [...blocks, throughClobber] : blocks)).toMatchObject({
      kind: "rejected",
      reason:
        change === "clobber"
          ? "Held row changes its store, step or exit"
          : "Held tile can reach the second setup without the first row's exit",
    });
  },
);

it.each(["wrong ordinal", "extra tile load", "flag step", "store address"] as const)(
  "refuses a changed %s in the placed row",
  (change) => {
    const { owner, setup, consumer, tile, observe } = drawing;
    const [ordinal] = setup.instructions;
    const [store, step, limit] = consumer.instructions;
    const blocks = owner.blocks.map((block) => {
      if (block === setup && change === "wrong ordinal")
        return {
          ...block,
          instructions: [{ ...ordinal!, operand: { kind: "immediate" as const, value: 12 } }],
        };
      if (block === setup && change === "extra tile load")
        return { ...block, instructions: [ordinal!, tile] };
      if (block === consumer && change === "flag step")
        return { ...block, instructions: [store!, { ...step!, opcode: "dex" }, limit!] };
      if (block === consumer && change === "store address")
        return {
          ...block,
          instructions: [
            { ...store!, operand: { kind: "absolute" as const, value: 0x06a9 } },
            step!,
            limit!,
          ],
        };
      return block;
    });
    expect(observe(blocks)).toMatchObject({
      kind: "rejected",
      reason:
        change === "wrong ordinal" || change === "extra tile load"
          ? "Held row has no exact X and tile setup"
          : "Held row changes its store, step or exit",
    });
  },
);

it("keeps the feasible incumbent when the first split crosses pages and no later split exists", async () => {
  const example = new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url);
  const room = await readFile(example, "utf8");
  // Change body length without changing the rows or the path between them.
  const frequency = "pokew(SID_VOICE_1_FREQUENCY, $2050);";
  expect(room).toContain(frequency);
  const fixture = spriteSuffixCostFixture(room.replace(frequency, ""));
  const { checked } = fixture;
  const incumbent = fixture.frameCandidate(
    ":guarded-column-updates:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const startup = fixture.frameCandidate(
    ":zero-page-residents:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const canonical = closeCanonicalStorage(checked, facts);
  if (canonical.kind !== "complete") throw new Error("Missing canonical storage");
  const reference = closeCanonicalReference(canonical.value);
  if (reference.kind !== "feasible") throw new Error("Missing canonical placement");
  const input = {
    checked,
    reference,
    optimizationFacts: {
      ...facts,
      deadHomes: reference.checked.deadHomes,
      unreadBytes: reference.checked.unreadBytes ?? new Set<string>(),
    },
    plan: {
      ...incumbent.plan,
      id: "held-tile-first",
      sourceFacts: { ...incumbent.plan.sourceFacts, reuseHeldDrawingTile: true as const },
    },
  };
  const trials = closeHeldDrawingTileCandidates(
    input,
    { ...input, plan: { ...input.plan, id: "held-tile-later" } },
    incumbent,
    (trial) => validateApplicationCandidateStartup(startup.shared, trial, checked.profile),
  );
  expect(trials).toMatchObject([
    {
      kind: "rejected",
      plan: { id: "held-tile-first:sprite-between-bodies" },
      reason: "Held tile placement leaves a taken branch page penalty",
    },
  ]);
  const entrants = trials.flatMap((trial) =>
    trial.kind === "complete" ? [{ id: trial.value.plan.id, cost: trial.value.cost }] : [],
  );
  expect(incumbent.cost.programBytes).toBe(1199);
  const fallback = { id: incumbent.plan.id, cost: incumbent.cost };
  expect(selectOptimizationCandidate("size", fallback, entrants)).toMatchObject({
    kind: "selected",
    candidateId: fallback.id,
  });
}, 120_000);

import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { heldRawRows, orderedScreenFills, rawOrdinalRows } from "../semantic/ordered-raw-writes.js";
import { deriveDebugRecords } from "./evidence-records.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { validateHeldRawRows } from "./size-observer-screen-fill.js";
import { closeSizeCandidate, sizeSelectionPlans } from "./size-selection.js";

/** Recover raw candidates before offering their counters a register lifetime. */
function rowFacts(between = "", after = "", base = "$0720", bound = 40) {
  const { checked } = effectFixture(`module Game;
    place(at: $3300) let observed: word;
    function draw(): void {
      let column: word = 0;
      while (column < ${bound}) {
        poke(${base} + column, 160);
        column = column + 1;
      }
      ${between}
      column = 11;
      while (column <= 15) {
        poke($06a8 + column, 160);
        column = column + 1;
      }
      ${after}
    }
    function main(): void { draw(); }`);
  return rawOrdinalRows(deriveFixedLoopFacts(checked.program, checked.loopNesting, true));
}

it("admits a reused private counter only when neither outgoing word is read", () => {
  const ordinary = rowFacts();
  expect(ordinary).toHaveLength(2);
  expect(heldRawRows(ordinary).map(({ bound }) => bound)).toEqual([40, 16]);

  for (const live of [rowFacts("observed = column;"), rowFacts("", "observed = column;")]) {
    expect(live).toHaveLength(2);
    expect(heldRawRows(live)).toEqual([]);
  }
});

it("keeps ordinary lowering for page-crossing writes or a terminal count that cannot fit in X", () => {
  for (const rows of [rowFacts("", "", "$07f0"), rowFacts("", "", "$0700", 256)]) {
    expect(rows).toHaveLength(2);
    expect(heldRawRows(rows)).toEqual([]);
  }
});

/** Close the same fill-plus-rows recipe without relying on title-specific source. */
function closedRows() {
  const { checked, reference } = effectFixture(`module Game;
    function main(): void {
      let cell: word = 0;
      while (cell < 1000) { poke($0400 + cell, 32); poke($D800 + cell, 1); cell = cell + 1; }
      let column: word = 0;
      while (column < 40) { poke($0720 + column, 160); column = column + 1; }
      column = 11;
      while (column <= 15) { poke($06a8 + column, 160); column = column + 1; }
    }`);
  const [original] = sizeSelectionPlans({ checked });
  if (original === undefined) throw new Error("Missing original recipe");
  const loops = deriveFixedLoopFacts(checked.program, checked.loopNesting, true);
  const fills = orderedScreenFills(checked.program, loops);
  const rawRows = rawOrdinalRows(loops);
  const rows = heldRawRows(rawRows);
  expect(fills).toHaveLength(1);
  expect(rows).toHaveLength(2);
  const result = closeSizeCandidate({
    checked,
    reference,
    plan: {
      ...original,
      sourceFacts: {
        ...original.sourceFacts,
        orderedScreenFills: fills,
        rawOrdinalRows: rawRows,
        heldRawRows: rows,
      },
    },
  });
  if (result.kind !== "complete") {
    const reason = result.kind === "rejected" ? result.reason.detail : result.failure.kind;
    throw new Error(`Held rows did not close: ${reason}`);
  }
  const { shared, pipeline } = result.value;
  return { checked, reference, candidate: { shared, lowered: pipeline.lowered }, rows, fills };
}

it("treats a sealed row from another checked program as a terminal evidence error", () => {
  const { checked, reference, candidate } = closedRows();
  const [foreign] = rowFacts();
  expect(foreign).toBeDefined();
  expect(
    validateHeldRawRows({ checked, reference, candidate }, [foreign!], new Set()),
  ).toMatchObject({
    kind: "error",
    reason: "Held row source evidence is stale or duplicated",
  });
});

it("rejects a wrong literal in the original word reset even at the right address", () => {
  const { checked, reference, candidate, rows } = closedRows();
  const ledge = rows.find(({ bound }) => bound === 16)!;
  const layout = reference.shared.layout;
  let replacements = 0;
  const functions = layout.program.functions.map((fn) => {
    const resetLabels = fn.observerBlocks?.find(([block]) => block === ledge.preheader)?.[1];
    if (resetLabels === undefined) return fn;
    return {
      ...fn,
      blocks: fn.blocks.map((block) =>
        !resetLabels.includes(block.label)
          ? block
          : {
              ...block,
              instructions: block.instructions.map((instruction) => {
                if (
                  instruction.opcode !== "lda" ||
                  instruction.mode !== "immediate" ||
                  instruction.operand?.kind !== "immediate" ||
                  instruction.operand.value !== 11
                )
                  return instruction;
                replacements += 1;
                return { ...instruction, operand: { ...instruction.operand, value: 12 } };
              }),
            },
      ),
    };
  });
  expect(replacements).toBe(1);
  expect(
    validateResidualEffects({
      checked,
      candidate,
      reference: {
        ...reference,
        shared: {
          ...reference.shared,
          layout: { ...layout, program: { ...layout.program, functions } },
        },
      },
    }),
  ).toMatchObject({
    kind: "rejected",
    reason: "Original counter reset does not write its checked literal",
  });
});

it("keeps the source counters visible without advertising stale memory homes", () => {
  const { checked, reference, candidate, rows, fills } = closedRows();
  for (const [shared, availability] of [
    [reference.shared, { kind: "available" }],
    [candidate.shared, { kind: "unavailable", reason: "notMaterialized" }],
  ] as const) {
    const debug = deriveDebugRecords({
      snapshot: checked.snapshot,
      program: checked.program,
      inventory: shared.certificate.inventory,
      certificate: shared.certificate.certificate,
      layout: shared.layout,
    });
    for (const loop of [rows[0]!, fills[0]!.loop]) {
      const index = debug.symbols.findIndex(
        ({ name }) => name === bindingIdentityKey(loop.counter),
      );
      expect(debug.symbols[index]).toMatchObject({ kind: "local", type: "word", byteWidth: 2 });
      expect(debug.locations.filter(({ symbolIndex }) => symbolIndex === index)).toEqual([
        expect.objectContaining({ availability: expect.objectContaining(availability) }),
      ]);
    }
  }
});

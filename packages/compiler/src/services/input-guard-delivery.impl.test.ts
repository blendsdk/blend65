import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { inputGuardShape } from "../machine/input-guard-shape.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { heldRawRows, orderedScreenFills, rawOrdinalRows } from "../semantic/ordered-raw-writes.js";
import { deriveDebugRecords } from "./evidence-records.js";
import { validateInputGuardDelivery } from "./size-observer-input-guards.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
} from "./size-selection.js";

const room = readFileSync(
  new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url),
  "utf8",
).replace(/^module Room;/mu, "module Game;");

/** Reuse the real lowering, inventory and placement before perturbing the final observer. */
function placedGuard() {
  const { checked } = effectFixture(room);
  const shape = checked.program.semantic.functions
    .map(inputGuardShape)
    .find((row) => row !== undefined);
  if (shape === undefined) throw new Error("Missing checked sample guard");
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const canonical = closeCanonicalStorage(checked, facts);
  if (canonical.kind !== "complete") throw new Error("Missing checked storage");
  const reference = closeCanonicalReference(canonical.value);
  if (reference.kind !== "feasible") throw new Error("Missing checked layout");
  const plan = sizeSelectionPlans({ checked }).find(
    (row) =>
      row.nonLoopBundle === "direct" &&
      row.loopPolicy === "original" &&
      row.startupPolicy === "full",
  );
  if (plan === undefined) throw new Error("Missing ordinary recipe");
  const loops = deriveFixedLoopFacts(checked.program, checked.loopNesting, true);
  const rows = rawOrdinalRows(loops);
  const result = closeSizeCandidate({
    checked,
    reference,
    optimizationFacts: {
      ...facts,
      deadHomes: reference.checked.deadHomes,
      unreadBytes: reference.checked.unreadBytes ?? new Set<string>(),
    },
    plan: {
      ...plan,
      sourceFacts: {
        ...plan.sourceFacts,
        omitDeadRestore: true,
        spriteCoordinates: true,
        spritePointers: true,
        orderedScreenFills: orderedScreenFills(checked.program, loops),
        orderedScreenFillUsesPointers: true,
        rawOrdinalRows: rows,
        heldRawRows: heldRawRows(rows),
        inputGuardFunctions: [shape.function],
      },
    },
  });
  if (result.kind !== "complete")
    throw new Error(
      result.kind === "rejected" ? result.reason : "Failed to close the selected input guard",
    );
  return {
    checked,
    reference,
    shape,
    candidate: { lowered: result.value.pipeline.lowered, shared: result.value.shared },
  };
}

let accepted: ReturnType<typeof placedGuard>;
beforeAll(() => {
  accepted = placedGuard();
  expect(validateInputGuardDelivery(accepted)).toBeNull();
});

it("keeps ordinary lowering when a direction Boolean also has a value consumer", () => {
  const modified = room.replace("previousFire = fire;", "previousFire = left;");
  expect(modified).not.toBe(room);
  const { checked } = effectFixture(modified);
  expect(checked.program.semantic.functions.map(inputGuardShape).filter(Boolean)).toHaveLength(0);
});

it("keeps a direction assignment that another function can observe", () => {
  const modified = room
    .replace(
      "function movePlayer(sample: byte): void",
      "let left: boolean = false;\nfunction movePlayer(sample: byte): void",
    )
    .replace(
      "  let left: boolean = c64.input.joystickLeft(sample);",
      "  left = c64.input.joystickLeft(sample);",
    )
    .replace("if (notePlaying)", "if (left)");
  expect(modified).not.toBe(room);
  const { checked } = effectFixture(modified);
  expect(checked.program.semantic.functions.map(inputGuardShape).filter(Boolean)).toHaveLength(0);
});

it("advertises the captured byte only after its physical store", () => {
  const { checked, shape, candidate } = accepted;
  const { layout, certificate } = candidate.shared;
  const request = certificate.inventory.requests.find(
    ({ value }) => value === shape.capture.result,
  );
  const fn = layout.program.functions.find(
    ({ sourceFunction }) => sourceFunction === shape.function.id,
  );
  const capture = fn?.blocks.find(({ label }) => label === shape.captureBlock.id);
  const [load, store] = capture?.instructions ?? [];
  if (
    request === undefined ||
    capture?.origin === undefined ||
    load === undefined ||
    store?.opcode !== "sta"
  )
    throw new Error("Missing the selected physical capture");
  const storeStart = capture.origin + load.cost.bytes;
  const debug = deriveDebugRecords({
    snapshot: checked.snapshot,
    program: checked.program,
    inventory: certificate.inventory,
    certificate: certificate.certificate,
    layout,
  });
  const index = debug.symbols.findIndex(({ name }) => name === request.id);
  const rangeAt = (address: number) =>
    debug.ranges.findIndex(
      ({ machine }) =>
        typeof machine === "object" &&
        machine !== null &&
        "start" in machine &&
        machine.start === address,
    );
  const uninitialized = rangeAt(storeStart);
  const initialized = rangeAt(storeStart + store.cost.bytes);
  expect(index).toBeGreaterThanOrEqual(0);
  expect(uninitialized).toBeGreaterThanOrEqual(0);
  expect(initialized).toBeGreaterThan(uninitialized);
  expect(debug.locations.filter(({ symbolIndex }) => symbolIndex === index)).toEqual([
    expect.objectContaining({
      liveRangeIndexes: expect.arrayContaining([uninitialized]),
      availability: { kind: "unavailable", reason: "notMaterialized" },
    }),
    expect.objectContaining({
      liveRangeIndexes: expect.arrayContaining([initialized]),
      availability: expect.objectContaining({ kind: "available" }),
    }),
  ]);
});

it.each([
  [
    "captureBlock",
    "cmp",
    "Saved-input support no longer preserves the exact caller capture and call",
  ],
  ["leftGuard", "and", "Saved-input guard changes its saved sample, bound, update or branch"],
] as const)("rejects an incorrect operand at the placed %s", (sourceBlock, opcode, reason) => {
  const { shape, candidate } = accepted;
  const layout = candidate.shared.layout;
  const source = sourceBlock === "captureBlock" ? shape.captureBlock : shape.leftGuard.test;
  let changed = 0;
  const functions = layout.program.functions.map((fn) => {
    const labels = fn.observerBlocks?.find(([block]) => block === source)?.[1];
    if (labels === undefined) return fn;
    return {
      ...fn,
      blocks: fn.blocks.map((block) =>
        !labels.includes(block.label)
          ? block
          : {
              ...block,
              instructions: block.instructions.map((instruction) => {
                if (
                  instruction.opcode !== opcode ||
                  (opcode === "and" &&
                    (instruction.operand?.kind !== "immediate" || instruction.operand.value !== 12))
                )
                  return instruction;
                changed += 1;
                return {
                  ...instruction,
                  operand:
                    opcode === "and"
                      ? { kind: "immediate" as const, value: 8 }
                      : { kind: "absolute" as const, value: 0x0400 },
                };
              }),
            },
      ),
    };
  });
  expect(changed).toBe(1);
  const mutated = {
    ...candidate,
    shared: {
      ...candidate.shared,
      layout: { ...layout, program: { ...layout.program, functions } },
    },
  };
  expect(validateInputGuardDelivery({ ...accepted, candidate: mutated })).toMatchObject({
    kind: "rejected",
    reason,
  });
});

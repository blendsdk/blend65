import { readFileSync } from "node:fs";
import { actorPublicationShape } from "../src/machine/actor-publication-shape.js";
import { deriveOptimizationFacts } from "../src/machine/optimization-facts.js";
import { deriveFixedLoopFacts } from "../src/semantic/fixed-loop-facts.js";
import {
  heldRawRows,
  orderedScreenFills,
  rawOrdinalRows,
} from "../src/semantic/ordered-raw-writes.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
} from "../src/services/size-selection.js";
import { effectFixture } from "./size-observer-effects-fixture.js";

/** The Room example under the module name the effect fixture expects. */
export const roomSource = readFileSync(
  new URL("../../../examples/ledge-room/src/room.blend", import.meta.url),
  "utf8",
).replace(/^module Room;/mu, "module Game;");

/**
 * Close the Room's direct sprite publication as an actual placed candidate, so
 * a test can mutate only the proof endpoint it is about.
 *
 * @example
 * const placed = placedPublication();
 * expect(validateActorPublication(placed)).toBeNull();
 */
export function placedPublication() {
  const { checked } = effectFixture(roomSource);
  const actorPublication = checked.program.semantic.functions.find(
    (fn) => actorPublicationShape(checked.program, fn) !== undefined,
  );
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const canonical = closeCanonicalStorage(checked, facts);
  if (canonical.kind !== "complete") throw new Error("Missing canonical storage");
  const reference = closeCanonicalReference(canonical.value);
  const plan = sizeSelectionPlans({ checked }).find(
    (row) =>
      row.nonLoopBundle === "direct" &&
      row.loopPolicy === "original" &&
      row.startupPolicy === "full",
  );
  if (reference.kind !== "feasible" || plan === undefined || actorPublication === undefined)
    throw new Error("Missing checked publication and layout");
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
        actorPublication,
      },
    },
  });
  if (result.kind !== "complete")
    throw new Error(result.kind === "rejected" ? result.reason : JSON.stringify(result.failure));
  const { pipeline, shared } = result.value;
  const machine = shared.layout.program.functions.find(
    ({ sourceFunction }) => sourceFunction === actorPublication.id,
  );
  if (machine === undefined) throw new Error("Missing placed publication");
  return {
    checked,
    reference,
    candidate: { lowered: pipeline.lowered, shared },
    machine,
    actorPublication,
  };
}

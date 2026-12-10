import { actorPublicationShape } from "../src/machine/actor-publication-shape.js";
import { inputGuardShape } from "../src/machine/input-guard-shape.js";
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
import { reserveZeroPageGlobals } from "../src/services/zero-page-globals.js";
import { roomSource } from "./actor-publication-fixture.js";
import { effectFixture } from "./size-observer-effects-fixture.js";

/** The Room's four hot bytes and their initial values, in declaration order. */
const HOT_BYTES = [
  ["playerColumn", "START_COLUMN"],
  ["feet", "GROUND"],
  ["enemyColumn", "ENEMY_LEFT"],
  ["jumpSteps", "0"],
] as const;

/**
 * The Room with its four hot bytes declared in one `zeropage` block. The first
 * free lent byte is `$02`, so `playerColumn` lives at `$02` through `jumpSteps`
 * at `$05`.
 */
export const zeroPageRoomSource = (() => {
  let source = roomSource;
  for (const [name, value] of HOT_BYTES) {
    const declaration = `let ${name}: byte = ${value};`;
    if (!source.includes(declaration)) throw new Error(`Missing the Room's ${name}`);
    source = source.replace(declaration, "");
  }
  const fields = HOT_BYTES.map(([name, value]) => `${name}: byte = ${value};`).join(" ");
  return source.replace("let enemyMovingRight", `zeropage { ${fields} }\nlet enemyMovingRight`);
})();

/**
 * Close one size candidate for a Room source directly, past the size chain's
 * selection gates, with either the saved-input guards or the direct sprite
 * publication selected. A test can then run or perturb one final observer.
 * @param source Complete Room source under `module Game`.
 * @param recipe The rewrite whose final observer the test is about.
 * @returns Observer input, the program lowering received, and the closed
 * candidate with the facts that closed it, for the next rewrite in the chain.
 * @throws {Error} If the source has no such rewrite or the candidate does not close.
 * @example
 * const room = closedRoom(zeroPageRoomSource, "publication");
 * expect(validateActorPublication(room)).toBeNull();
 */
export function closedRoom(source: string, recipe: "input-guards" | "publication") {
  const { checked } = effectFixture(source);
  const reserved = reserveZeroPageGlobals(checked.program, checked.profile.storage);
  if (reserved.kind !== "complete") throw new Error("The zero-page bytes do not fit");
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
  if (reference.kind !== "feasible" || plan === undefined)
    throw new Error("Missing the ordinary recipe and its reference");
  const selected =
    recipe === "input-guards"
      ? checked.program.semantic.functions.map(inputGuardShape).find((row) => row !== undefined)
          ?.function
      : checked.program.semantic.functions.find(
          (fn) => actorPublicationShape(reserved.program, fn) !== undefined,
        );
  if (selected === undefined) throw new Error(`The source has no ${recipe} rewrite`);
  const loops = deriveFixedLoopFacts(checked.program, checked.loopNesting, true);
  const rows = rawOrdinalRows(loops);
  const optimizationFacts = {
    ...facts,
    deadHomes: reference.checked.deadHomes,
    unreadBytes: reference.checked.unreadBytes ?? new Set<string>(),
  };
  const result = closeSizeCandidate({
    checked,
    reference,
    optimizationFacts,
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
        ...(recipe === "input-guards"
          ? { inputGuardFunctions: [selected] }
          : { actorPublication: selected }),
      },
    },
  });
  if (result.kind !== "complete")
    throw new Error(result.kind === "rejected" ? result.reason : JSON.stringify(result.failure));
  return {
    checked,
    reference,
    candidate: { lowered: result.value.pipeline.lowered, shared: result.value.shared },
    program: reserved.program,
    closed: result.value,
    optimizationFacts,
  };
}

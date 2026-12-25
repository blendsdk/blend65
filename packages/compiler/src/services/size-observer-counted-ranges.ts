import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { ordinalBoundsForFunction } from "../machine/lower-bounds.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import {
  literalResolver,
  ordinalBoundResolver,
  placeMayEscapeRoot,
  placeUses,
  validFixedLoopFacts,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { SemanticOperation } from "../semantic/operations.js";
import type { FinalObserverInput } from "./size-observers.js";

/**
 * Adapt existing counted-loop maxima only for direct private-counter raw addresses.
 * The caller checks initializer dominance. Source recognizers supply literal
 * starts/limits/strides: unit word loops, or nonwrapping byte/word counted loops.
 * These remain hypotheses until raw disjointness closes in both final layouts;
 * they never authorize a device, publication, storage or bus-access exemption.
 * The residual caller closes control separately: a cyclic raw-owning body
 * retains its reference code or an existing loop/control proof, including the
 * established read-only observation comparison. Every actual counter home is
 * inside its final layout coverage, so overlap checks in both layouts prevent
 * a numeric raw write from changing that counter before these bounds are accepted.
 * @param checked Checked program and profile. No candidate or layout: callers share the result
 *   between all candidates of one program.
 * @param loops Same-function source loops whose initialization dominates their cycle.
 * @returns Per-access bounds, never a function-wide assumption about a mutable binding.
 * @example const maxima = countedRawBounds(checked, initializedSourceLoops);
 */
export function countedRawBounds(
  checked: FinalObserverInput["checked"],
  loops: readonly FixedLoopFacts[],
) {
  const result = new Map<SemanticOperation, ReadonlyMap<string, bigint>>();
  const fn = loops[0]?.function;
  if (!fn || asynchronousWritersPossible(checked.program)) return result;
  const definitions = valueDefinitions(fn.blocks);
  const literal = literalResolver(definitions);
  const ordinary = ordinalBoundResolver(definitions, literal);
  const eligible = loops.filter((loop) => {
    if (
      !validFixedLoopFacts(loop) ||
      loop.program !== checked.program ||
      loop.function !== fn ||
      loop.parameter ||
      loop.initial.kind !== "constant" ||
      loop.bodyDomain === null ||
      fn.blocks[0]?.id !== fn.entry
    )
      return false;
    const counter = bindingIdentityKey(loop.counter);
    if (
      fn.blocks.some(({ operations }) =>
        operations.some(
          (operation) =>
            operation !== loop.initialization &&
            operation !== loop.updateStore &&
            operation.kind !== "load" &&
            placeUses(operation).some(({ place }) => bindingIdentityKey(place.root) === counter),
        ),
      )
    )
      return false;
    const effects = [
      ...loop.preheader.operations.slice(
        loop.preheader.operations.indexOf(loop.initialization) + 1,
      ),
      ...fn.blocks.filter(({ id }) => loop.members.has(id)).flatMap(({ operations }) => operations),
    ];
    return effects.every(
      (operation) =>
        !["call", "indirect-call", "platform", "cpu-control"].includes(operation.kind) &&
        placeUses(operation).every(
          (use) =>
            !placeMayEscapeRoot(use, (value) => loop.valueBounds.get(value) ?? ordinary(value)),
        ),
    );
  });
  if (eligible.length === 0) return result;
  const guarded = ordinalBoundsForFunction(
    fn.blocks,
    { program: checked.program, profile: checked.profile },
    [],
    eligible,
    true,
    new Set(eligible.map(({ header }) => header.id)),
  );
  for (const loop of eligible)
    for (const block of fn.blocks.filter(({ id }) => loop.members.has(id)))
      for (const operation of block.operations) {
        if (operation.kind !== "memory-read" && operation.kind !== "memory-write") continue;
        const address = definitions.get(operation.address);
        if (
          address?.kind !== "binary" ||
          address.operator !== "+" ||
          address.integer?.width !== 16 ||
          address.integer.signed
        )
          continue;
        const index = literal(address.left) === undefined ? address.left : address.right;
        const start = literal(index === address.left ? address.right : address.left);
        const definition = definitions.get(index);
        const load =
          definition?.kind === "convert" && definition.conversion === "zero-extend"
            ? definitions.get(definition.operand)
            : definition;
        const maximum = guarded.get(operation)?.get(index);
        if (
          start === undefined ||
          start < 0n ||
          maximum === undefined ||
          maximum < 0n ||
          start + maximum + BigInt(operation.width - 1) > 0xffffn ||
          load?.kind !== "load" ||
          load.place.path.length !== 0 ||
          bindingIdentityKey(load.place.root) !== bindingIdentityKey(loop.counter)
        )
          continue;
        result.set(operation, new Map([[index, maximum]]));
      }
  return result;
}

import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { placeUses } from "./aggregate-place-proof.js";
import type { SemanticBlock, ValueId } from "./operations.js";

/** A division can stop the program and has a warning of its own, so each one stays. */
const DIVISIONS: ReadonlySet<string> = new Set(["/", "%"]);

/**
 * Find values a block computes again although an equal one is still there.
 *
 * Two computations are equal when they use the same operator on equal operands. Two loads are
 * equal when they read the same variable of the function itself, without a write in between; no
 * call, interrupt or raw write can change such a variable unless its address is taken. A load is
 * never replaced: reading the variable again costs no more than reading a copy, which would need
 * its own memory.
 * @param blocks Reachable blocks of one body.
 * @param globals Module variables. Code elsewhere can change these, so every load counts as new.
 * @returns For each repeated value the earlier one from the same block.
 * @example repeatedValues(fn.blocks, new Set(program.globals.map(({ id }) => bindingIdentityKey(id))))
 */
export function repeatedValues(
  blocks: readonly SemanticBlock[],
  globals: ReadonlySet<string>,
): ReadonlyMap<ValueId, ValueId> {
  const shared = new Set(globals);
  for (const { operations } of blocks)
    for (const operation of operations)
      if (operation.kind === "place-address") shared.add(bindingIdentityKey(operation.place.root));
  const repeated = new Map<ValueId, ValueId>();
  for (const { operations } of blocks) {
    /** Values with the same number are equal. */
    const numbers = new Map<ValueId, string>();
    const numberOf = (value: ValueId) => numbers.get(value) ?? value;
    const computed = new Map<string, { readonly number: string; readonly value: ValueId }>();
    /** What each variable holds since its last load. */
    const contents = new Map<string, string>();
    for (const operation of operations) {
      if (operation.kind === "load") {
        const root = bindingIdentityKey(operation.place.root);
        if (operation.place.path.length > 0 || shared.has(root)) continue;
        numbers.set(operation.result, contents.get(root) ?? operation.result);
        contents.set(root, numberOf(operation.result));
        continue;
      }
      for (const { place } of placeUses(operation)) contents.delete(bindingIdentityKey(place.root));
      let key: readonly unknown[];
      if (operation.kind === "constant") key = [operation.value];
      else if (operation.kind === "convert")
        key = [operation.conversion, numberOf(operation.operand)];
      else if (operation.kind === "binary") {
        const operands = [numberOf(operation.left), numberOf(operation.right)];
        key = [operation.operator, operation.ordering, ...operands];
      } else continue;
      const { result, type } = operation;
      if (type.kind !== "scalar") continue;
      const name = JSON.stringify([type.name, ...key].map(String));
      const earlier = computed.get(name) ?? { number: `#${computed.size}`, value: result };
      computed.set(name, earlier);
      numbers.set(result, earlier.number);
      // A word has a home in memory anyway. A byte or a flag lives in a register, so keeping one
      // costs a store and a load, about as much as computing it again.
      if (operation.kind !== "binary" || operation.integer?.width !== 16) continue;
      if (earlier.value !== result && !DIVISIONS.has(operation.operator))
        repeated.set(result, earlier.value);
    }
  }
  return repeated;
}

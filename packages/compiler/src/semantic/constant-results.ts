import { evaluateBinaryInteger, evaluateUnaryInteger, wrapInteger } from "../frontend/constants.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { constantPlaceOffset, placeUses, valueDefinitions } from "./aggregate-place-proof.js";
import type { SemanticBlock, SemanticOperation, ValueId } from "./operations.js";
import { valueReaders } from "./value-rewrite.js";

/**
 * Work out results that are known now.
 *
 * The address of a pinned variable becomes a number only where the program calculates with it.
 * The variable keeps its place without a reader, because the source fixed it.
 * An access straight through the address costs nothing extra, and there the address still tells
 * which object it belongs to. A comparison stays, because its result is a flag.
 * @param blocks Reachable blocks of one body.
 * @param pinned Address of each variable the source places at a fixed one.
 * @param boundsChecked Whether an index is compared with the array length at run time. The check
 *   belongs to computed indexes only, so there an index must not turn into a number.
 * @returns The blocks with constants in place of what they already know.
 * @example constantResults(blocks, new Map([[bindingIdentityKey(screen), 0x0400]]), false)
 */
export function constantResults(
  blocks: readonly SemanticBlock[],
  pinned: ReadonlyMap<string, number>,
  boundsChecked: boolean,
): readonly SemanticBlock[] {
  const definitions = new Map(valueDefinitions(blocks));
  const readers = valueReaders(blocks);
  const literal = (value: ValueId): bigint | undefined => {
    const found = definitions.get(value);
    return found?.kind === "constant" && typeof found.value === "bigint"
      ? wrapInteger(found.value, found.type)
      : undefined;
  };
  const isCalculated = (value: ValueId): boolean =>
    (readers.get(value) ?? [null]).every((reader) => reader?.kind === "binary");
  /** Whether a number here, also after a conversion, takes away a check or is a zero divisor. */
  const mustStay = (result: ValueId, value: bigint): boolean =>
    (readers.get(result) ?? []).some(
      (reader) =>
        (reader?.kind === "convert" && mustStay(reader.result, wrapInteger(value, reader.type))) ||
        (value === 0n && reader?.kind === "binary" && reader.right === result) ||
        (boundsChecked && reader !== null && placeUses(reader).length > 0),
    );
  const known = (operation: SemanticOperation): bigint | null => {
    if (operation.kind === "place-address") {
      const at = pinned.get(bindingIdentityKey(operation.place.root));
      if (at === undefined || operation.captureValue || !isCalculated(operation.result))
        return null;
      const offset = constantPlaceOffset(operation.place, literal);
      return offset === null ? null : BigInt(at + offset);
    }
    if (operation.kind === "unary" && operation.integer !== null) {
      const operand = literal(operation.operand);
      return operand === undefined ? null : evaluateUnaryInteger(operation.operator, operand);
    }
    if (operation.kind !== "binary" || operation.integer === null) return null;
    const left = literal(operation.left);
    const right = literal(operation.right);
    if (left === undefined || right === undefined) return null;
    const value = evaluateBinaryInteger(operation.operator, left, right, operation.type);
    return typeof value === "bigint" ? value : null;
  };
  return blocks.map((block) => ({
    ...block,
    operations: block.operations.map((operation): SemanticOperation => {
      const found = known(operation);
      if (found === null || !("integer" in operation)) return operation;
      const { result, type, integer, span } = operation;
      const value = wrapInteger(found, type);
      if (mustStay(result, value)) return operation;
      const constant = Object.freeze({ kind: "constant", result, type, integer, span, value });
      definitions.set(result, constant);
      return constant;
    }),
  }));
}

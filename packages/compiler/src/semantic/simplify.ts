import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import { createImmutableArray, createImmutableRecord } from "../internal/sealed-data.js";
import { valueDefinitions } from "./aggregate-place-proof.js";
import { constantResults } from "./constant-results.js";
import { walkLoopAddresses } from "./loop-addresses.js";
import type { LoopAddresses } from "./loop-addresses.js";
import type {
  BlockId,
  OmittedValue,
  SemanticBlock,
  SemanticOperation,
  SemanticProgram,
} from "./operations.js";
import { repeatedValues } from "./repeated-values.js";
import { splitIndexes, splitSums } from "./split-indexes.js";
import { reachableBlocks } from "./value-lifetimes.js";
import { renameOperands, valueReaders, withoutUnread } from "./value-rewrite.js";

/** Name every value the source computes and the shorter body does not. */
function omittedValues(
  owner: BindingId,
  before: readonly SemanticBlock[],
  after: readonly SemanticBlock[],
): readonly OmittedValue[] {
  const definitions = valueDefinitions(after);
  const sums = splitSums(after);
  return before.flatMap(({ operations }) =>
    operations.flatMap((operation): readonly OmittedValue[] => {
      if (
        operation.kind !== "load" &&
        operation.kind !== "convert" &&
        operation.kind !== "unary" &&
        operation.kind !== "binary" &&
        operation.kind !== "place-address"
      )
        return [];
      const { result, type, span } = operation;
      const now = definitions.get(result);
      return now !== undefined && now.kind === operation.kind && !sums.has(result)
        ? []
        : [Object.freeze({ owner, value: result, type, source: span })];
    }),
  );
}

/**
 * Simplify the source program before any storage or code is chosen for it: work out what is known
 * already, compute an equal value once per block, and move constants from indexes into addresses.
 *
 * Volatile reads and writes, calls, stores, checks and their order stay exactly as they are. Only
 * the computation of values between them changes.
 * @param program Complete semantic program straight from the source.
 * @param loops What a loop may prepare for its accesses.
 * @returns The program with fewer and simpler operations, and a list of the values it leaves out.
 * @example simplifySemanticProgram(semantic.program)
 */
export function simplifySemanticProgram(
  program: SemanticProgram,
  loops: LoopAddresses = "pointers",
): SemanticProgram {
  const boundsChecked = program.boundsChecked !== false;
  const pinned = new Map(
    program.globals.flatMap(({ id, placement }) =>
      placement?.at == null ? [] : [[bindingIdentityKey(id), placement.at] as const],
    ),
  );
  const globals = new Set(program.globals.map(({ id }) => bindingIdentityKey(id)));
  // The final memory check refers to some operations by identity, so their functions stay as is.
  const referenced = new Set<SemanticOperation>(
    (program.terminalRamWrites ?? []).flatMap((check) => [check.write, check.selector, check.call]),
  );
  const omitted: OmittedValue[] = [];
  const body = (
    id: BindingId,
    entry: BlockId,
    original: readonly SemanticBlock[],
  ): readonly SemanticBlock[] => {
    const source = reachableBlocks(entry, original);
    // The destination of a loaded file is proved from its original address expression.
    if (
      source.some(({ operations }) =>
        operations.some((one) => one.kind === "load-unit" || referenced.has(one)),
      )
    )
      return original;
    const read = valueReaders(source);
    const known = constantResults(source, pinned, boundsChecked);
    const once = withoutUnread(renameOperands(known, repeatedValues(known, globals)), read);
    const finished = boundsChecked
      ? once
      : walkLoopAddresses(entry, splitIndexes(once), globals, loops);
    omitted.push(...omittedValues(id, source, finished));
    const byId = new Map(finished.map((block) => [block.id, block]));
    return Object.freeze(original.map((block) => byId.get(block.id) ?? block));
  };
  return createImmutableRecord({
    ...program,
    functions: createImmutableArray(
      program.functions.map((fn) =>
        Object.freeze({ ...fn, blocks: body(fn.id, fn.entry, fn.blocks) }),
      ),
    ).value,
    globals: Object.freeze(
      program.globals.map((global) =>
        global.entry === null
          ? global
          : Object.freeze({ ...global, blocks: body(global.id, global.entry, global.blocks) }),
      ),
    ),
    omittedValues: Object.freeze(omitted),
  }).value;
}

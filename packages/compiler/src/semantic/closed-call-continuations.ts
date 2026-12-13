import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { projectInterruptBlocks } from "./interrupt-context-walk.js";
import type { SemanticProgram } from "./operations.js";
import { reachableBlocks } from "./value-lifetimes.js";

/**
 * Keep the selected program's call sites consistent with its closed function set.
 *
 * A structured source construct can leave a disconnected block in a function.
 * The call graph already ignores such blocks, so a call there can name a function
 * that was correctly omitted. In affected callers, give storage and machine
 * lowering the same reachable blocks, including only real merge predecessors.
 * The caller census stays unchanged, and an unresolved call on a live path is
 * still an error.
 *
 * @param semantic The program after selecting its observable globals.
 * @param reachable Full identities of functions selected from executable roots.
 * @returns The same program unless an unreachable direct call needs projection.
 */
export function closeCallContinuations(
  semantic: SemanticProgram,
  reachable: ReadonlySet<string>,
): SemanticProgram {
  const omittedFunctions = new Set(
    semantic.functions.map(({ id }) => bindingIdentityKey(id)).filter((id) => !reachable.has(id)),
  );
  if (omittedFunctions.size === 0) return semantic;

  let changed = false;
  const functions = semantic.functions.map((fn) => {
    if (!reachable.has(bindingIdentityKey(fn.id))) return fn;
    const blocksWithOmittedCalls = fn.blocks.filter(({ operations }) =>
      operations.some(
        (operation) =>
          operation.kind === "call" && omittedFunctions.has(bindingIdentityKey(operation.callee)),
      ),
    );
    if (blocksWithOmittedCalls.length === 0) return fn;

    const blocks = reachableBlocks(fn.entry, fn.blocks);
    // Recording a block's terminator position keeps its entire body in the
    // projection while still rebuilding merges from the retained edges.
    const reached = new Map(blocks.map((block) => [block.id, new Set([block.operations.length])]));
    if (blocksWithOmittedCalls.every((block) => reached.has(block.id))) return fn;

    changed = true;
    return Object.freeze({ ...fn, blocks: projectInterruptBlocks(fn, reached) });
  });
  return changed ? Object.freeze({ ...semantic, functions: Object.freeze(functions) }) : semantic;
}

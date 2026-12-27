import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { projectInterruptBlocks } from "./interrupt-context-walk.js";
import type { SemanticFunction, SemanticProgram } from "./operations.js";
import { reachableBlocks } from "./value-lifetimes.js";

/** Whether control from the entry can meet a `return`; the calls on the way count as returning. */
function mayReturn(fn: SemanticFunction): boolean {
  return reachableBlocks(fn.entry, fn.blocks).some(
    ({ terminator }) => terminator.kind === "return",
  );
}

/**
 * Leave out the code after an endless loop when the program can never return.
 *
 * A structured `while (true)` always has an exit block, which holds whatever follows the loop:
 * in `main`, at least the jump to the start-up restoration. No path reaches that block unless
 * the loop has a `break`. The proof is the control flow alone. A `return` that some path in
 * `main` reaches keeps the whole program as it is, even when a call before it never comes back.
 *
 * Interrupt handlers run outside this control flow. A program with a handler, installed by a
 * platform call or through its address, keeps everything, as it also keeps the restoration.
 * The caller does the same for functions entered through an address.
 * @param semantic The program after its call sites are closed.
 * @param reachable Full identities of functions selected from executable roots.
 * @returns The same program when nothing may be left out.
 * @example omitCodeAfterEndlessLoops(retained, reachable)
 */
export function omitCodeAfterEndlessLoops(
  semantic: SemanticProgram,
  reachable: ReadonlySet<string>,
): SemanticProgram {
  const mainKey = bindingIdentityKey(semantic.main);
  const main = semantic.functions.find(({ id }) => bindingIdentityKey(id) === mainKey);
  const interrupted = semantic.functions.some(
    ({ id, entryKind }) => entryKind === "interrupt" && reachable.has(bindingIdentityKey(id)),
  );
  if (interrupted || main === undefined || mayReturn(main)) return semantic;
  let changed = false;
  const functions = semantic.functions.map((fn) => {
    if (!reachable.has(bindingIdentityKey(fn.id))) return fn;
    const blocks = reachableBlocks(fn.entry, fn.blocks);
    if (blocks.length === fn.blocks.length) return fn;
    changed = true;
    // Recording a block's terminator position keeps its entire body.
    const reached = new Map(blocks.map(({ id, operations }) => [id, new Set([operations.length])]));
    return Object.freeze({ ...fn, blocks: projectInterruptBlocks(fn, reached) });
  });
  return changed ? Object.freeze({ ...semantic, functions: Object.freeze(functions) }) : semantic;
}

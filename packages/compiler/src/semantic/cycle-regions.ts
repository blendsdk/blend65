import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { deriveFixedLoopFacts, type FixedLoopFacts } from "./fixed-loop-facts.js";
import type { SourceSpan } from "../project/types.js";
import type { SemanticBlock, SemanticFunction } from "./operations.js";
import { blockSuccessors } from "./value-lifetimes.js";
import type { WholeProgram } from "./whole-program.js";

/**
 * The finite regions whose cycle costs stand in for "entry to return" in a
 * program that never returns.
 *
 * Like every compared path, a region counts nominal CPU clocks of the
 * program's own foreground code. It excludes VIC-II DMA stalls and any
 * interrupt time, including the KERNAL's own IRQ handler, so a cheaper region
 * is not a proof of a shorter frame.
 *
 * A game's `main`, or a routine it enters, often ends in `while (true) { ... }`.
 * Such a program has no entry-to-return path, so comparing two builds on that path compares nothing.
 * Instead each build is measured on the same two regions: from the first
 * instruction of the program to the first entry of the endless loop's body, and
 * one iteration of that body back to its own entry. The regions come from the
 * source program alone, so every build of one source shares exactly the same
 * region names; a build that cannot be matched to them is measured as unknown,
 * never as a cheaper subset.
 */
export interface CycleRegionCatalogue {
  /** Source block that begins every iteration of the endless loop. */
  readonly anchor: string;
  /** Region from program entry to the first arrival at the anchor. */
  readonly startupPathId: string;
  /** Region from the anchor around one iteration back to the anchor. */
  readonly iterationPathId: string;
  /** Source of the function owning the anchor, reported with both region costs. */
  readonly site: SourceSpan;
  /**
   * Counted loops of the source, for builds that carry no loop facts of their
   * own. The cycle walker still proves each one against the machine code.
   */
  readonly loops: readonly FixedLoopFacts[];
}

const catalogues = new WeakMap<WholeProgram, CycleRegionCatalogue | null>();

/**
 * Region-only control flow stops at a proved never-returning call. Operations
 * after that call and the block's original terminator cannot execute. Keeping
 * this projection local leaves lowering, storage and other reachability users unchanged.
 */
function reachableBlocks(
  fn: SemanticFunction,
  neverReturning: ReadonlySet<string>,
): ReadonlyMap<string, SemanticBlock> {
  const byId = new Map(fn.blocks.map((block) => [block.id, block] as const));
  const reached = new Map<string, SemanticBlock>();
  const pending = [fn.entry];
  while (pending.length > 0) {
    const id = pending.pop()!;
    const block = byId.get(id);
    if (block === undefined || reached.has(id)) continue;
    const stop = block.operations.findIndex(
      (operation) =>
        operation.kind === "call" && neverReturning.has(bindingIdentityKey(operation.callee)),
    );
    const projected: SemanticBlock =
      stop < 0
        ? block
        : {
            ...block,
            operations: block.operations.slice(0, stop + 1),
            terminator: { kind: "unreachable" },
          };
    reached.set(id, projected);
    pending.push(...blockSuccessors(projected));
  }
  return reached;
}

/**
 * Begin with calls assumed to return, then close over newly proved terminal
 * callees. A function joins the set only when no returning exit remains
 * reachable. Each round adds identities, so function order cannot change the
 * result and the finite checked call graph bounds the fixpoint.
 */
function neverReturningFunctions(functions: readonly SemanticFunction[]): ReadonlySet<string> {
  const result = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const fn of functions) {
      const key = bindingIdentityKey(fn.id);
      if (result.has(key)) continue;
      const blocks = reachableBlocks(fn, result);
      if (
        blocks.size > 0 &&
        ![...blocks.values()].some((block) => block.terminator.kind === "return")
      ) {
        result.add(key);
        changed = true;
      }
    }
  }
  return result;
}

/**
 * Derive the region catalogue for a program whose `main` provably never returns.
 *
 * Calls stop their caller only after the callee is proved never to return.
 * The anchor is the body of the single reachable `while (true)` loop whose
 * exit is unreachable, whether it belongs to main or a called routine. Programs
 * with interrupt handlers keep the single entry-to-return path, because their
 * handler routes are not part of these regions and must not be left out of a comparison.
 * @param program Checked whole program, shared by every build of one source.
 * @returns The catalogue, or null when the program keeps its entry-to-return path.
 * @example
 * // module Game; function main(): void { setup(); while (true) { step(); } }
 * cycleRegionCatalogue(program)?.anchor; // "function:src/game.blend:…:b2:while-body"
 */
export function cycleRegionCatalogue(program: WholeProgram): CycleRegionCatalogue | null {
  if (catalogues.has(program)) return catalogues.get(program)!;
  const catalogue = deriveCatalogue(program);
  catalogues.set(program, catalogue);
  return catalogue;
}

/** Only anchors reached through live foreground calls can define the program's regions. */
function deriveCatalogue(program: WholeProgram): CycleRegionCatalogue | null {
  const semantic = program.semantic;
  // Interrupt routes and address-taken entry points run outside these regions.
  // A function whose address the program forms anywhere, including `main`, may
  // be entered from code the compiler cannot see, so it is treated the same way.
  if (
    (program.interruptRoutes?.length ?? 0) > 0 ||
    program.roots.some(({ kind }) => kind === "callable" || kind === "interrupt") ||
    [...semantic.functions, ...semantic.globals].some((body) =>
      body.blocks.some((block) =>
        block.operations.some((operation) => operation.kind === "function-address"),
      ),
    )
  )
    return null;
  const mainKey = bindingIdentityKey(semantic.main);
  const neverReturning = neverReturningFunctions(semantic.functions);
  if (!neverReturning.has(mainKey)) return null;
  const functions = new Map(semantic.functions.map((fn) => [bindingIdentityKey(fn.id), fn]));
  const visited = new Set<string>();
  const pending = [mainKey];
  const anchors: { anchor: string; site: SourceSpan }[] = [];
  while (pending.length > 0) {
    const key = pending.pop()!;
    if (visited.has(key)) continue;
    const fn = functions.get(key);
    if (fn === undefined) return null;
    visited.add(key);
    const blocks = reachableBlocks(fn, neverReturning);
    for (const block of blocks.values()) {
      for (const operation of block.operations)
        if (operation.kind === "call") pending.push(bindingIdentityKey(operation.callee));
      const end = block.terminator;
      if (!block.id.endsWith(":while-condition") || end.kind !== "jump") continue;
      if (!end.target.endsWith(":while-body")) continue;
      // The literal true condition jumps directly to its body. A reachable
      // break reaches the adjacent exit and disqualifies this as an endless loop.
      const exit = end.target.replace(
        /:b(\d+):while-body$/,
        (_, n) => `:b${Number(n) + 1}:while-end`,
      );
      if (!blocks.has(exit)) anchors.push({ anchor: end.target, site: fn.source });
    }
  }
  if (anchors.length !== 1) return null;
  const { anchor, site } = anchors[0]!;
  return Object.freeze({
    anchor,
    startupPathId: `steady-state.entry:${anchor}`,
    iterationPathId: `steady-state.iteration:${anchor}`,
    site,
    loops: deriveFixedLoopFacts(program),
  });
}

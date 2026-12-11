import { isDeepStrictEqual } from "node:util";
import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import type { Continuation } from "../machine/byte-update-continuations.js";
import { directCallSites } from "../machine/call-site-facts.js";
import { BYTE_WINDOW_CHANGED, machineSuccessors } from "../machine/lower-control.js";
import type { MachineBlock, MachineProgram } from "../machine/machine-types.js";
import type { selectPrivateFloorCarry } from "../machine/private-floor-carry.js";
import { emptyTransfer } from "../machine/private-floor-state.js";
import { branchTo } from "./size-observer-input-guards.js";

/** Layout may send a branch directly to the real destination of its old empty block. */
function resolveAlias(blocks: ReadonlyMap<string, MachineBlock>, label: string): string {
  const seen = new Set<string>();
  while (!seen.has(label)) {
    seen.add(label);
    const next = emptyTransfer(blocks.get(label));
    if (next === undefined) break;
    label = next;
  }
  return label;
}

/**
 * Check the two calls and their exact carry destinations after linking.
 * Compare the whole leaf, so every final RTS still has the intended carry
 * definition. Check the other changed registers and flags after the branches.
 */
export function placedPrivateFloorCarryCloses(
  program: MachineProgram,
  proof: NonNullable<ReturnType<typeof selectPrivateFloorCarry>>,
): boolean {
  const caller = program.functions.find(({ id }) => id === proof.caller);
  const leaf = program.functions.find(({ id }) => id === proof.leaf);
  const expected = proof.functions.find(({ id }) => id === proof.leaf);
  const expectedCaller = proof.functions.find(({ id }) => id === proof.caller);
  if (
    caller === undefined ||
    leaf === undefined ||
    expected === undefined ||
    expectedCaller === undefined
  )
    return false;
  const leafBlocks = new Map(leaf.blocks.map((block) => [block.label, block]));
  for (const before of expected.blocks) {
    const after = leafBlocks.get(before.label);
    if (after === undefined || !isDeepStrictEqual(after.instructions, before.instructions))
      return false;
    const edge = before.terminator;
    if (edge.kind === "branch") {
      if (!branchTo(leafBlocks, after, "bne", edge.target, edge.fallthrough)) return false;
    } else if (after.terminator.kind !== edge.kind) return false;
    if (
      edge.kind === "return" &&
      (after.terminator.kind !== "return" || after.terminator.opcode !== "rts")
    )
      return false;
  }
  if (
    leafBlocks.size !== expected.blocks.length ||
    leaf.blocks[0]?.label !== expected.blocks[0]?.label
  )
    return false;

  const bodies = [program.startup, ...program.functions];
  const sites = directCallSites(bodies, leaf);
  if (
    directCallSites(bodies, caller) === null ||
    sites?.length !== 2 ||
    !sites.every((site) => site.caller === caller && site.index === 0)
  )
    return false;
  const blocks = new Map(caller.blocks.map((block) => [block.label, block]));
  const symbolic = new Map(expectedCaller.blocks.map((block) => [block.label, block]));
  const { a, n, z, c, v } = BYTE_WINDOW_CHANGED;
  const continuations: Continuation[] = [];
  for (const [label, set, clear, changed] of [
    [proof.support, proof.supportSet, proof.supportClear, a | n | z | c | v],
    [proof.gravity, proof.gravitySet, proof.gravityClear, a | n | z | v],
  ] as const) {
    const site = sites.find(({ block }) => block.label === label);
    const branch = site?.block.terminator;
    const call = site?.block.instructions[0];
    if (
      site?.block.instructions.length !== 1 ||
      branch?.kind !== "branch" ||
      site.block.origin === undefined ||
      call?.cost.bytes !== 3 ||
      branch.cost.bytes !== 2 ||
      blocks.get(branch.fallthrough)?.origin !== site.block.origin + 3 + 2 ||
      !branchTo(
        blocks,
        site.block,
        "bcs",
        resolveAlias(symbolic, set),
        resolveAlias(symbolic, clear),
      )
    )
      return false;
    for (const label of machineSuccessors(site.block)) {
      const block = blocks.get(label);
      if (block === undefined) return false;
      continuations.push({ block, index: 0, changed });
    }
  }
  return continuationsIgnoreState(program, continuations);
}

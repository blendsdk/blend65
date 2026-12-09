import { directCallSites, plainEntryLabel } from "../machine/call-site-facts.js";
import {
  BYTE_WINDOW_CHANGED,
  byteWindowStateMask,
  machineSuccessors,
} from "../machine/lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";

/** Unchanged D/I/SP are outside the possible differences from the body replacement. */
const allChanges = Object.values(BYTE_WINDOW_CHANGED).reduce((mask, bit) => mask | bit, 0);

interface Continuation {
  readonly block: MachineBlock;
  readonly index: number;
  readonly changed: number;
}

/**
 * Follow the possible register and status differences until they are overwritten.
 * The body has no register result, but callers may keep their own values live
 * across its call. A direct return propagates to every counted continuation;
 * on a shared callee this may conservatively inspect an extra caller.
 */
export function actorCallersIgnoreState(
  program: MachineProgram,
  selected: MachineFunction,
): boolean {
  const bodies = [...program.functions, program.startup];
  const entries = new Map(bodies.map((body) => [body.id, body]));
  const owners = new Map<string, { block: MachineBlock; body: MachineFunction }>();
  for (const body of bodies)
    for (const block of body.blocks) {
      if (owners.has(block.label)) return false;
      owners.set(block.label, { block, body });
    }

  const callers = new Map<string, ReturnType<typeof directCallSites>>();
  const sitesOf = (entry: string) => {
    if (!callers.has(entry)) callers.set(entry, directCallSites(bodies, entry));
    return callers.get(entry);
  };
  const sites = sitesOf(selected.id);
  if (!sites) return false;
  const pending: Continuation[] = sites.map(({ block, index }) => ({
    block,
    index: index + 1,
    changed: allChanges,
  }));
  const seen = new Set<string>();
  // This is an optional recipe, with bounded proof work even for a large caller graph.
  const limit = 8192;
  while (pending.length > 0) {
    const position = pending.pop()!;
    const { block, index } = position;
    let { changed } = position;
    const key = `${block.label}\0${index}\0${changed}`;
    if (seen.has(key)) continue;
    if (seen.size >= limit) return false;
    seen.add(key);

    let called = false;
    for (let at = index; at < block.instructions.length && changed !== 0; at += 1) {
      const instruction = block.instructions[at]!;
      if ((byteWindowStateMask(instruction.uses) & changed) !== 0) return false;
      if (instruction.opcode === "jsr") {
        const label = plainEntryLabel(instruction);
        if (label === undefined) return false;
        const entry = entries.get(label)?.blocks[0];
        if (entry === undefined || !sitesOf(label)) return false;
        pending.push({ block: entry, index: 0, changed });
        called = true;
        break;
      }
      if (["jmp", "rts", "rti", "brk", "plp"].includes(instruction.opcode)) return false;
      changed &= ~byteWindowStateMask(instruction.defines);
    }
    if (called || changed === 0) continue;

    const edge = block.terminator;
    if (edge.kind === "return") {
      const body = owners.get(block.label)?.body;
      const returns = body === undefined ? undefined : sitesOf(body.id);
      if (!returns) return false;
      for (const site of returns)
        pending.push({ block: site.block, index: site.index + 1, changed });
      continue;
    }
    if (
      (edge.kind === "branch" || edge.kind === "long-branch") &&
      (byteWindowStateMask(edge.uses) & changed) !== 0
    )
      return false;
    const successors = machineSuccessors(block);
    if (successors.length === 0) return false;
    for (const label of successors) {
      const next = owners.get(label);
      // Only a counted JSR establishes the return address for another body.
      // Entering even an interior block must not borrow that body's callers.
      if (next === undefined || next.body !== owners.get(block.label)?.body) return false;
      pending.push({ block: next.block, index: 0, changed });
    }
  }
  return true;
}

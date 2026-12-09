import { directCallSites, plainEntryLabel } from "./call-site-facts.js";
import { byteWindowStateMask, machineSuccessors } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "./machine-types.js";

/** Position immediately after a replacement and the state that can differ there. */
export interface Continuation {
  /** Actual block from the machine program being checked. */
  readonly block: MachineBlock;
  /** Index of the next instruction in the transformed graph. */
  readonly index: number;
  /** Register and flag mask from the byte-window state facts. */
  readonly changed: number;
}

/**
 * Follow possible register and status differences until overwritten. An exact
 * call enters its body; a direct return propagates to every counted continuation.
 * For a shared callee this may conservatively inspect an extra caller.
 */
export function continuationsIgnoreState(
  program: Pick<MachineProgram, "functions" | "startup">,
  starts: readonly Continuation[],
): boolean {
  const bodies = [...program.functions, program.startup];
  const entries = new Map<string, MachineFunction>();
  const owners = new Map<string, { block: MachineBlock; body: MachineFunction }>();
  for (const body of bodies) {
    const first = body.blocks[0];
    if (first === undefined) return false;
    for (const alias of new Set([body.id, first.label])) {
      if (entries.has(alias)) return false;
      entries.set(alias, body);
    }
    for (const block of body.blocks) {
      if (owners.has(block.label)) return false;
      owners.set(block.label, { block, body });
    }
  }
  if (
    [...entries].some(
      ([label, owner]) => owners.has(label) && owners.get(label)?.block !== owner.blocks[0],
    )
  )
    return false;

  const callers = new Map<string, ReturnType<typeof directCallSites>>();
  const sitesOf = (owner: MachineFunction) => {
    if (!callers.has(owner.id)) callers.set(owner.id, directCallSites(bodies, owner));
    return callers.get(owner.id);
  };
  const pending = [...starts];
  const seen = new Set<string>();
  // This is an optional recipe, with bounded proof work even for a large caller graph.
  const limit = 8192;
  while (pending.length > 0) {
    const position = pending.pop()!;
    const { block, index } = position;
    if (owners.get(block.label)?.block !== block) return false;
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
        const callee = entries.get(label);
        const entry = callee?.blocks[0];
        if (callee === undefined || entry === undefined || !sitesOf(callee)) return false;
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
      const returns = body === undefined ? undefined : sitesOf(body);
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

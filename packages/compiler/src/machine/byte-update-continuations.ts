import { directCallSites, plainEntryLabel } from "./call-site-facts.js";
import { byteWindowStateMask, entersRestoration, machineSuccessors } from "./lower-control.js";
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

/** How far a continuation check follows control. */
export interface ContinuationOptions {
  /**
   * Follow a jump into the startup's restoration and accept what reaches its
   * return to the program's caller in A, X or Y. A returning program restores
   * the machine state its startup captured, and that never includes the three
   * registers, so their values at that return are not part of the program's
   * behaviour. The restoration's own instructions are still checked one by one.
   */
  readonly programExit?: true;
}

/** Registers whose values a returning program does not hand back. */
const PROGRAM_EXIT_REGISTERS = byteWindowStateMask({ registers: ["a", "x", "y"], flags: [] });

/** Whether a label is a block of the startup's restoration. */
function isRestoreLabel(label: string): boolean {
  return label === "startup.restore" || label.startsWith("startup.restore.");
}

/**
 * Follow possible register and status differences until overwritten. An exact
 * call enters its body; a direct return propagates to every counted continuation.
 * Whole-entry tails inherit the transferring body's return sites transitively.
 * For a shared callee this may conservatively inspect an extra caller.
 * @param program Final bodies, startup included.
 * @param options How far control is followed; by default it stays in counted bodies.
 * @returns A reusable query sharing immutable body tables and counted callers.
 * @example const safe = continuationStateCheck(program); safe([{ block, index: 0, changed }]);
 */
export function continuationStateCheck(
  program: Pick<MachineProgram, "functions" | "startup">,
  options: ContinuationOptions = {},
): (starts: readonly Continuation[]) => boolean {
  const bodies = [...program.functions, program.startup];
  const entries = new Map<string, MachineFunction>();
  const owners = new Map<string, { block: MachineBlock; body: MachineFunction }>();
  for (const body of bodies) {
    const first = body.blocks[0];
    if (first === undefined) return () => false;
    for (const alias of new Set([body.id, first.label])) {
      if (entries.has(alias)) return () => false;
      entries.set(alias, body);
    }
    for (const block of body.blocks) {
      if (owners.has(block.label)) return () => false;
      owners.set(block.label, { block, body });
    }
  }
  if (
    [...entries].some(
      ([label, owner]) => owners.has(label) && owners.get(label)?.block !== owner.blocks[0],
    )
  )
    return () => false;

  const callers = new Map<string, ReturnType<typeof directCallSites>>();
  /**
   * Expand counted callers through whole-entry tails, refusing cycles and large graphs.
   * Entry checks can stop at startup; returns still need an actual counted continuation.
   */
  const sitesOf = (
    owner: MachineFunction,
    path: ReadonlySet<string> = new Set(),
    entryOnly = false,
  ): ReturnType<typeof directCallSites> => {
    // Startup is a counted root, not an ordinary return position. Only an
    // actually reached restoration may discharge the program's final state.
    if (entryOnly && options.programExit === true && owner === program.startup) return [];
    if (path.has(owner.id) || path.size >= 128) return null;
    // Entry roots and return sites differ, so memoize each query mode separately.
    const key = `${owner.id}\0${entryOnly}`;
    const cached = callers.get(key);
    if (cached !== undefined) return cached;
    // The scan admits only structured transfers to these exact entry aliases.
    const sites = directCallSites(bodies, owner, () => true);
    if (sites === null) {
      callers.set(key, null);
      return null;
    }
    const returns: (typeof sites)[number][] = [];
    for (const site of sites) {
      if (site.index < site.block.instructions.length) returns.push(site);
      else {
        const inherited = sitesOf(site.caller, new Set(path).add(owner.id), entryOnly);
        if (inherited === null) return null;
        returns.push(...inherited);
      }
      if (returns.length > 8192) return null;
    }
    callers.set(key, returns);
    return returns;
  };
  return (starts) => {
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
      // Inside the restoration a program exit runs, PLP only restores the flags.
      const restoring =
        options.programExit === true &&
        owners.get(block.label)?.body === program.startup &&
        isRestoreLabel(block.label);
      for (let at = index; at < block.instructions.length && changed !== 0; at += 1) {
        const instruction = block.instructions[at]!;
        if (
          instruction.mode === "relative" ||
          (instruction.opcode === "jsr" &&
            instruction.observerOrigins?.some((origin) => origin.kind === "raw"))
        )
          return false;
        if ((byteWindowStateMask(instruction.uses) & changed) !== 0) return false;
        if (instruction.opcode === "jsr") {
          const label = plainEntryLabel(instruction);
          if (label === undefined) return false;
          const callee = entries.get(label);
          const entry = callee?.blocks[0];
          if (callee === undefined || entry === undefined || !sitesOf(callee, new Set(), true))
            return false;
          pending.push({ block: entry, index: 0, changed });
          called = true;
          break;
        }
        if (
          ["jmp", "rts", "rti", "brk", "plp"].includes(instruction.opcode) &&
          !(restoring && instruction.opcode === "plp")
        )
          return false;
        changed &= ~byteWindowStateMask(instruction.defines);
      }
      if (called || changed === 0) continue;

      const edge = block.terminator;
      if (edge.kind === "return") {
        const body = owners.get(block.label)?.body;
        if (restoring) {
          if ((changed & ~PROGRAM_EXIT_REGISTERS) !== 0) return false;
          continue;
        }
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
      const exiting =
        options.programExit === true &&
        entersRestoration(edge) &&
        owners.get(edge.target)?.body === program.startup;
      for (const label of successors) {
        const target = entries.get(label);
        const next = owners.get(target?.blocks[0]?.label ?? label);
        if (exiting && next !== undefined) {
          pending.push({ block: next.block, index: 0, changed });
          continue;
        }
        // Only whole-entry tails inherit a counted caller's return address.
        if (
          next === undefined ||
          (next.body !== owners.get(block.label)?.body &&
            ((edge.kind !== "jump" && edge.kind !== "fallthrough") ||
              target !== next.body ||
              next.body === program.startup ||
              !sitesOf(next.body, new Set(), true)))
        )
          return false;
        pending.push({ block: next.block, index: 0, changed });
      }
    }
    return true;
  };
}

/**
 * Check one set of continuations without retaining a reusable program index.
 * @param program Complete machine bodies and startup.
 * @param starts Positions and register/flag differences to follow.
 * @param options Whether a proved program restoration may discharge final registers.
 * @returns Whether every path overwrites differing state before observing it.
 * @example continuationsIgnoreState(program, [{ block, index: 1, changed }]);
 */
export function continuationsIgnoreState(
  program: Pick<MachineProgram, "functions" | "startup">,
  starts: readonly Continuation[],
  options: ContinuationOptions = {},
): boolean {
  return continuationStateCheck(program, options)(starts);
}

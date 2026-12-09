import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import { directCallSites } from "../machine/call-site-facts.js";
import { BYTE_WINDOW_CHANGED } from "../machine/lower-control.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";

/** Unchanged D/I/SP are outside the possible differences from the body replacement. */
const allChanges = Object.values(BYTE_WINDOW_CHANGED).reduce((mask, bit) => mask | bit, 0);

/**
 * The replacement actor body has no register result, but callers can retain
 * their own state across the call. Check every counted caller.
 */
export function actorCallersIgnoreState(
  program: MachineProgram,
  selected: MachineFunction,
): boolean {
  const sites = directCallSites([...program.functions, program.startup], selected);
  return (
    sites !== null &&
    continuationsIgnoreState(
      program,
      sites.map(({ block, index }) => ({ block, index: index + 1, changed: allChanges })),
    )
  );
}

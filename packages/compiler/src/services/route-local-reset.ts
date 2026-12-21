import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";

/** Reaching local facts whose lifetime ends at a fresh invocation. */
export interface RouteLocalWrites {
  /** Addresses with a dominating write in the current lifetime. */
  readonly written: bigint;
  /** Source request owning each dominating write. */
  readonly ownedWrites: ReadonlyMap<number, string>;
  /** Equal known register and memory values. */
  readonly constants: ReadonlyMap<string, number>;
}

/**
 * Forget initialization, ownership and values for a callee's declared locals.
 * Other homes and registers retain the actual caller state.
 * @param program Closed storage inventory and final homes.
 * @param fn Actual machine variant being entered.
 * @param state Reaching facts before entry; never mutated.
 * @param bit Attempt-local address-to-bit mapping.
 * @returns Fresh local-lifetime facts.
 */
export function resetRouteLocalWrites(
  program: MachineProgram,
  fn: MachineFunction,
  state: RouteLocalWrites,
  bit: (address: number) => bigint,
): RouteLocalWrites {
  let written = state.written;
  const constants = new Map(state.constants);
  const ownedWrites = new Map(state.ownedWrites);
  const owner = fn.sourceFunction === undefined ? undefined : bindingIdentityKey(fn.sourceFunction);
  for (const request of program.certifiedStorage ?? []) {
    if (request.storageClass !== "local" || bindingIdentityKey(request.owner) !== owner) continue;
    const home = program.cycleStorage?.homes.find((item) => item.requestId === request.id);
    if (home === undefined) continue;
    for (let offset = 0; offset < home.bytes; offset++) {
      const address = home.address + offset;
      written &= ~bit(address);
      constants.delete(`m:${address}`);
      ownedWrites.delete(address);
    }
  }
  return { written, constants, ownedWrites };
}

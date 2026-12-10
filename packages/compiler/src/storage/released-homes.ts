import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { inputGuardShape } from "../machine/input-guard-shape.js";
import type { MachineFunction, MachineSourceFacts } from "../machine/machine-types.js";
import { machineStorageAccesses } from "./interference.js";
import type { StorageRequest } from "./storage-types.js";

/**
 * Function homes the selected lowering has stopped using, and that a module
 * byte may therefore take over.
 *
 * Being unused is not enough. A home qualifies only when a transformation
 * that removed its value recorded the removal: the home is listed as
 * unmaterialized by a main-line body, or it belongs to a direction flag that
 * the saved-input guard rewrite tests directly. The home must also be a
 * one-byte private main-line local that nothing in the final program accesses,
 * not even through an effect. Wider homes, parameters, helper scratch and
 * interrupt storage never qualify, because other proofs still rely on them.
 * @param facts The selected recipe's source facts.
 * @param functions Every emitted body.
 * @param startup The emitted startup.
 * @param requests The complete storage inventory of this lowering.
 * @returns Request identities whose home may be released.
 * @example
 * const releasable = releasableHomes(facts, functions, startup, inventory.requests);
 * if (resident.released.every((id) => releasable.has(id))) offerPromotion(resident);
 */
export function releasableHomes(
  facts: Pick<MachineSourceFacts, "inputGuardFunctions"> | undefined,
  functions: readonly MachineFunction[],
  startup: MachineFunction,
  requests: readonly StorageRequest[],
): ReadonlySet<string> {
  const accesses = machineStorageAccesses([startup, ...functions]);
  const unmaterialized = new Set(
    functions
      .filter(({ executionContext }) => executionContext?.domain === "main")
      .flatMap(({ unmaterializedHomes }) => unmaterializedHomes ?? []),
  );
  // Direction flags the saved-input guard rewrite replaced, by owning function.
  const guardFlags = new Map<string, string>();
  for (const source of facts?.inputGuardFunctions ?? []) {
    const shape = inputGuardShape(source);
    if (shape === undefined) continue;
    for (const store of [shape.leftStore, shape.rightStore])
      guardFlags.set(bindingIdentityKey(store.place.root), bindingIdentityKey(source.id));
  }
  return new Set(
    requests
      .filter(
        (request) =>
          request.bytes === 1 &&
          request.storageClass === "local" &&
          request.binding !== null &&
          (request.domain === undefined || request.domain === "main") &&
          request.activationRoot === undefined &&
          request.persistent !== true &&
          request.pageSafeIndirect !== true &&
          !accesses.has(request.id) &&
          (unmaterialized.has(request.id) ||
            guardFlags.get(bindingIdentityKey(request.binding)) ===
              bindingIdentityKey(request.owner)),
      )
      .map(({ id }) => id),
  );
}

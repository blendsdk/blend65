import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";
import type { ExecutionDomain } from "../semantic/interrupt-domains.js";
import type { StorageRequest } from "../storage/storage-types.js";

/** Storage namespace proved for one emitted body, not inferred from a missing annotation. */
interface BodyStorageContext {
  /** Entry domain owning the selected storage namespace. */
  readonly domain: ExecutionDomain;
  /** Selected interrupt activation, when storage is specialized for one handler. */
  readonly activationRoot?: string;
}

/**
 * Resolve missing body annotations from certified requests. A body with no
 * requests has no storage namespace to select, but still needs a published
 * main-only execution-domain proof. Absence of both proofs never means mainline.
 */
export function bodyStorageContext(
  program: MachineProgram,
  fn: MachineFunction,
): BodyStorageContext | undefined {
  if (fn.executionContext) return fn.executionContext;
  const certificate = program.cycleStorage;
  if (
    !certificate?.closed ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId ||
    !fn.sourceFunction
  )
    return undefined;
  const requests = program.certifiedStorage?.filter((r) => r.owner === fn.sourceFunction) ?? [];
  const first = requests[0];
  if (!first) {
    const domains = program.cycleSource?.executionDomains?.find(
      (entry) => entry.function === fn.sourceFunction,
    )?.domains;
    return domains?.length && domains.every((domain) => domain === "main")
      ? { domain: "main" }
      : undefined;
  }
  if (
    !requests.every(
      (r) =>
        (r.domain ?? "main") === (first.domain ?? "main") &&
        r.activationRoot === first.activationRoot &&
        certificate.homes.some((h) => h.requestId === r.id && h.bytes === r.bytes),
    )
  )
    return undefined;
  return {
    domain: first.domain ?? "main",
    ...(first.activationRoot === undefined ? {} : { activationRoot: first.activationRoot }),
  };
}

/** Admit only an explicit or certified ordinary namespace without an interrupt activation. */
export function ordinaryStorageBody(program: MachineProgram, fn: MachineFunction): boolean {
  const context = bodyStorageContext(program, fn);
  return context?.domain === "main" && context.activationRoot === undefined;
}

/** Find one source binding in the body's exact certified storage namespace. */
export function bodyStorageRequest(
  program: MachineProgram,
  fn: MachineFunction,
  binding: BindingId,
): StorageRequest | undefined {
  const context = bodyStorageContext(program, fn);
  if (!context) return undefined;
  const requests =
    program.certifiedStorage?.filter(
      (r) =>
        r.owner === fn.sourceFunction &&
        r.binding !== null &&
        bindingIdentityKey(r.binding) === bindingIdentityKey(binding) &&
        (r.domain ?? "main") === context.domain &&
        r.activationRoot === context.activationRoot,
    ) ?? [];
  return requests.length === 1 ? requests[0] : undefined;
}

/**
 * A body may interrupt unless complete source entry-domain analysis proves
 * otherwise. This includes unannotated direct-build handlers and shared variants.
 */
export function possiblyAsynchronous(program: MachineProgram, fn: MachineFunction): boolean {
  if (fn === program.startup) return false;
  const domains =
    fn.sourceFunction === undefined
      ? undefined
      : program.cycleSource?.executionDomains?.find(
          (d) => bindingIdentityKey(d.function) === bindingIdentityKey(fn.sourceFunction!),
        )?.domains;
  return (
    !domains?.length ||
    domains.some((d) => d !== "main") ||
    (fn.executionContext !== undefined && fn.executionContext.domain !== "main") ||
    (fn.observerBodies?.some((b) => b.executionContext.domain !== "main") ?? false)
  );
}

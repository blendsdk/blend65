import { effectFixture } from "./size-observer-effects-fixture.js";
import { closeStorage } from "../src/storage/closure.js";
import { closeSharedStorage } from "../src/services/shared-storage.js";
import type { MachineProgram } from "../src/machine/machine-types.js";
import type { FinalObserverInput } from "../src/services/size-observers.js";

/**
 * Reclose storage and placement for a producer-fault image. Source-producer
 * authentication remains mandatory and may reject the fault before the residual
 * checks; tests isolate those checks as well when testing their own obligation.
 * @param source Source whose independently lowered normal recipe is tested.
 * @param side Which real construction receives the fault.
 * @param change Instruction-only mutation; no new storage may be introduced.
 * @param optimize Run machine optimization on the independently lowered candidate.
 * @returns The original checked source with one fault-bearing side reclosed.
 * @example const input = sidMutation(source, "candidate", duplicateStore);
 */
export function sidMutation(
  source: string,
  side: "reference" | "candidate",
  change: (program: MachineProgram) => MachineProgram,
  optimize = false,
): FinalObserverInput {
  const input = effectFixture(
    source,
    "size",
    false,
    "original",
    "c64-pal-prg-kernal-6581",
    optimize,
  );
  if (input.reference.kind !== "feasible") throw new Error("Missing actual reference");
  const old = side === "candidate" ? input.candidate.lowered : input.reference.checked.lowered;
  const lowered = { ...old, program: change(old.program) };
  const storage = old.program.storageProfile;
  if (storage === undefined) throw new Error("Missing actual allocation profile");
  const certificate = closeStorage(lowered.inventory, storage, lowered.binder);
  if (certificate.kind !== "complete") throw new Error(JSON.stringify(certificate));
  const shared = closeSharedStorage(
    lowered.program,
    lowered.binder,
    certificate,
    input.checked.profile,
  );
  if (shared.kind !== "complete") throw new Error(JSON.stringify(shared));
  if (side === "candidate") return { ...input, candidate: { lowered, shared } };
  return {
    ...input,
    reference: {
      ...input.reference,
      checked: { ...input.reference.checked, lowered },
      shared,
    },
  };
}

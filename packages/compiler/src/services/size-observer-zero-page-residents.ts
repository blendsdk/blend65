import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { bindingLabel } from "../machine/lower-control.js";
import { plainModuleBytes } from "../machine/plain-module-bytes.js";
import { releasableHomes } from "../storage/released-homes.js";
import { failure, lentZeroPage, placedGlobals } from "./size-observer-raw-layout.js";
import type { ResidualFailure } from "./size-observer-raw-layout.js";
import type { FinalObserverInput } from "./size-observers.js";

/**
 * Authenticate module bytes that moved into released borrowed zero-page bytes.
 *
 * Each resident must own exactly its byte in the final layout. Every home it
 * released must have been removed by a recorded transformation, be absent
 * from the final certificate, and no other home may cover the byte. At its
 * placed address the resident must still be a plain module byte. The program
 * must never restore BASIC's zero page and must have no asynchronous writer,
 * so nothing can read the byte as BASIC state or change it behind the code.
 * @param input The closed candidate and its reference.
 * @returns A refusal or internal error, or null when every resident closes.
 * @example
 * const issue = validateZeroPageResidents({ checked, reference, candidate });
 * if (issue !== null) return refuse(issue.reason);
 */
export function validateZeroPageResidents(input: FinalObserverInput): ResidualFailure | null {
  const { checked, candidate } = input;
  const selection = candidate.lowered.program.storageSelection;
  const residents = selection?.sourceFacts.zeroPageResidents;
  if (selection === undefined || residents === undefined) return null;
  const { program, profile } = checked;
  if (selection.sourceFacts.program !== program)
    return failure("error", "Zero-page resident evidence is stale");
  const span = program.semantic.main.span;
  const { layout, certificate } = candidate.shared;
  if (
    selection.sourceFacts.omitDeadRestore !== true ||
    layout.program.c64Startup?.restoreRequired !== false ||
    asynchronousWritersPossible(program)
  )
    return failure(
      "rejected",
      "Zero-page residents need a program that never restores BASIC zero page and has no asynchronous writer",
      span,
    );
  // Accesses are read from the symbolic lowering: binding turns storage
  // operands into addresses that no longer name their request.
  const symbolic = candidate.lowered.program;
  const releasable = releasableHomes(
    selection.sourceFacts,
    symbolic.functions,
    symbolic.startup,
    selection.originalInventory.requests,
  );
  const omitted = new Set(selection.omitted.map(({ id }) => id));
  const homes = certificate.certificate.homes;
  const plain = plainModuleBytes(program, placedGlobals(layout));
  const owned = new Set<number>();
  for (const { global, address, released } of residents) {
    const label = bindingLabel("global", global);
    const interval = layout.intervals.find(({ id }) => id === label);
    const data = layout.program.data.find(({ id }) => id === label);
    const ownsByte =
      !owned.has(address) &&
      interval !== undefined &&
      interval.start === address &&
      interval.end === address &&
      data?.zeropage === true &&
      lentZeroPage(profile.storage.zeroPage, interval) &&
      plain.has(bindingIdentityKey(global)) &&
      !homes.some(
        (home) =>
          home.region === "zero-page" &&
          home.address <= address &&
          address < home.address + home.bytes,
      );
    const releasedAll =
      released.length > 0 &&
      released.every(
        (id) =>
          releasable.has(id) && omitted.has(id) && !homes.some(({ requestId }) => requestId === id),
      );
    if (!ownsByte || !releasedAll)
      return failure(
        "rejected",
        "A zero-page resident does not own a released borrowed byte",
        span,
        label,
      );
    owned.add(address);
  }
  return null;
}

/**
 * Whether the plan released this function home to a zero-page resident. An
 * observer that requires such a home accepts its absence only then; the
 * resident observer authenticates the release itself.
 * @param input The closed candidate.
 * @param requestId The home's request identity.
 * @returns True when a resident took the home over.
 * @example
 * if (home === undefined && !releasedToResident(input, id)) return refuse();
 */
export function releasedToResident(input: FinalObserverInput, requestId: string): boolean {
  const selection = input.candidate.lowered.program.storageSelection;
  return (
    selection?.sourceFacts.zeroPageResidents?.some(({ released }) =>
      released.includes(requestId),
    ) === true && selection.omitted.some(({ id }) => id === requestId)
  );
}

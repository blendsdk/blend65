import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { ZeroPageResident } from "../machine/machine-types.js";
import { plainModuleBytes } from "../machine/plain-module-bytes.js";
import { pairResidents } from "../machine/zero-page-residents.js";
import type { ReleasedByte } from "../machine/zero-page-residents.js";
import { releasableHomes } from "../storage/released-homes.js";
import { lentZeroPage, placedGlobals } from "./size-observer-raw-layout.js";
import type { ClosedSizeCandidate, SizeCandidateInput } from "./size-selection.js";

/**
 * Choose module bytes to move into the borrowed zero-page bytes that a closed
 * candidate no longer uses.
 *
 * A borrowed byte is free when every function home covering it is releasable
 * (see `releasableHomes`) and it lies in the zero-page window the profile
 * lends. Only programs that never restore BASIC zero page and have no
 * asynchronous writer take part, so the byte is never read as BASIC state
 * while the program runs.
 * @param closed The candidate whose lowering the residents will reuse.
 * @param checked The checked source.
 * @returns The residents to offer, or none.
 * @example
 * const residents = chooseZeroPageResidents(winner, checked);
 * if (residents.length > 0) offerResidents(residents);
 */
export function chooseZeroPageResidents(
  closed: ClosedSizeCandidate,
  checked: SizeCandidateInput["checked"],
): readonly ZeroPageResident[] {
  const { program, profile } = checked;
  const { layout, certificate } = closed.shared;
  if (
    closed.plan.sourceFacts.omitDeadRestore !== true ||
    layout.program.c64Startup?.restoreRequired !== false ||
    asynchronousWritersPossible(program)
  )
    return [];
  // Accesses are read from the symbolic lowering: binding turns storage
  // operands into addresses that no longer name their request.
  const symbolic = closed.pipeline.lowered.program;
  const releasable = releasableHomes(
    closed.plan.sourceFacts,
    symbolic.functions,
    symbolic.startup,
    certificate.inventory.requests,
  );
  const released = new Map<number, string[]>();
  const kept = new Set<number>();
  for (const home of certificate.certificate.homes) {
    if (home.region !== "zero-page") continue;
    for (let address = home.address; address < home.address + home.bytes; address += 1)
      if (home.bytes === 1 && releasable.has(home.requestId))
        released.set(address, [...(released.get(address) ?? []), home.requestId]);
      else kept.add(address);
  }
  const bytes: ReleasedByte[] = [...released]
    .filter(
      ([address]) =>
        !kept.has(address) &&
        lentZeroPage(profile.storage.zeroPage, { start: address, end: address }),
    )
    .map(([address, ids]) => ({ address, released: ids }));
  if (bytes.length === 0) return [];

  const accesses = new Map<string, number>();
  for (const { blocks } of layout.program.functions)
    for (const { instructions } of blocks)
      for (const { operand } of instructions)
        if (operand?.kind === "label")
          accesses.set(operand.label, (accesses.get(operand.label) ?? 0) + 1);
  // The byte must start as zero-filled data that startup initializes, because
  // nothing loads a byte image into zero page.
  const data = new Map(layout.program.data.map((object) => [object.id, object]));
  const plain = plainModuleBytes(program, placedGlobals(layout));
  const candidates = program.semantic.globals.flatMap((global) => {
    const label = bindingLabel("global", global.id);
    const object = data.get(label);
    return global.zeropage !== true &&
      plain.has(bindingIdentityKey(global.id)) &&
      object?.kind === "bss" &&
      object.bytes.every((byte) => byte === 0)
      ? [{ global: global.id, accesses: accesses.get(label) ?? 0 }]
      : [];
  });
  return pairResidents(candidates, bytes);
}

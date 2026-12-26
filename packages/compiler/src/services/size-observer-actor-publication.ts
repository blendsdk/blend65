import { isDeepStrictEqual } from "node:util";
import { actorEnemyCapture, actorPublicationShape } from "../machine/actor-publication-shape.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { actorPublicationBlocks } from "../machine/lower-actor-publication.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { vicFieldValue } from "../machine/vic-fields.js";
import { actorCallersIgnoreState } from "./size-observer-actor-callers.js";
import { narrowResidentAccesses, residentLabels } from "../machine/zero-page-residents.js";
import { plainModuleBytes } from "../machine/plain-module-bytes.js";
import {
  admittedRawRam,
  failure,
  lentZeroPage,
  placedGlobals,
} from "./size-observer-raw-layout.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { isPalKernalPrg } from "../target/profile.js";
import type { ResidualFailure } from "./size-observer-raw-layout.js";
import type { FinalObserverInput } from "./size-observers.js";

/**
 * Close ordinary inputs and exact output arithmetic on the placed body.
 * The caller walk may use the frame graph with its one proved impossible edge removed.
 */
export function validateActorPublication(
  input: FinalObserverInput,
  frameContinuations?: MachineProgram,
): ResidualFailure | null {
  const { checked, candidate, reference } = input;
  const facts = candidate.lowered.program.storageSelection?.sourceFacts;
  const source = facts?.actorPublication;
  if (facts === undefined || source === undefined) return null;
  const { program, profile } = checked;
  if (facts.program !== program || !program.semantic.functions.includes(source))
    return failure("error", "Sprite publication source evidence is stale");

  const refuse = (reason: string) => failure("rejected", reason, source.source);
  const shape = actorPublicationShape(program, source, placedGlobals(candidate.shared.layout));
  if (
    shape === undefined ||
    reference.kind !== "feasible" ||
    facts.loopPolicy !== "original" ||
    facts.startupPolicy !== "full" ||
    !isPalKernalPrg(profile) ||
    asynchronousWritersPossible(program)
  )
    return refuse("Direct sprite publication needs a closed ordinary PAL mainline body");

  const { layout, certificate } = candidate.shared;
  const capture = actorEnemyCapture(shape, certificate.inventory);
  const captureHome = certificate.certificate.homes.find(
    ({ requestId }) => requestId === capture?.id,
  );
  // Only the source-order form parks the enemy column in its private home.
  const directReads = facts.actorPublicationReads === true;
  if (
    !directReads &&
    (capture === undefined || captureHome === undefined || captureHome.bytes !== 2)
  )
    return refuse("Direct sprite publication lacks the original private coordinate home");
  const label = bindingLabel("global", shape.address.place.root);
  const art = layout.intervals.find(
    (interval) => interval.id === label && interval.kind === "immutable",
  );
  if (art === undefined) return refuse("Direct sprite publication lacks a placed art sheet");
  const blockValue = vicFieldValue(
    "vic-sprite-block",
    art.start,
    profile.machine.vicBankStart,
    profile.machine.characterRomStart,
    profile.machine.characterRomEnd,
  );
  if (blockValue === null || blockValue > 252)
    return refuse("Direct sprite publication lacks a visible non-wrapping four-frame base");

  // The standard observer proves the fixed screen and the device transactions.
  // The replacement never depends on which retained NMI handler was present at
  // entry. Its plain inputs are ordinary RAM outside the pointer table, or
  // lent zero-page bytes the program reaches only by name, so no store of this
  // body can change one of them before it is read.
  for (const { layout: placed } of [reference.shared, candidate.shared]) {
    const plain = plainModuleBytes(program, placedGlobals(placed));
    for (const { place } of shape.inputs) {
      const id = bindingLabel("global", place.root);
      const home = placed.intervals.find(
        (interval) => interval.id === id && interval.kind === "bss",
      );
      const ordinary =
        home !== undefined &&
        plain.has(bindingIdentityKey(place.root)) &&
        (lentZeroPage(profile.storage.zeroPage, home) ||
          (admittedRawRam(home) && home.start >= profile.machine.spritePointerBase + 8));
      if (home === undefined || home.end !== home.start || !ordinary)
        return refuse(
          "Direct sprite publication inputs are not ordinary RAM outside the stock screen",
        );
    }
  }

  const functions = layout.program.functions.filter(
    ({ sourceFunction }) => sourceFunction === source.id,
  );
  if (functions.length !== 1) return refuse("Direct sprite publication has no unique final body");
  const [fn] = functions;
  // Inputs that moved into zero page are read there, as lowering's last link does.
  const [{ blocks: expected }] = narrowResidentAccesses(
    [
      {
        blocks: actorPublicationBlocks(
          shape,
          profile,
          directReads || capture === undefined
            ? { kind: "direct-reads" }
            : { kind: "source-order", capture: capture.id },
        ),
      },
    ],
    residentLabels(facts.zeroPageResidents),
    profile.cpu,
  );
  const matches = (actual: MachineInstruction, model: MachineInstruction): boolean => {
    const operand = model.operand;
    const relocated = operand?.kind === "label" && operand.transform === "vic-sprite-block";
    if (operand?.kind === "storage")
      return (
        actual.opcode === model.opcode &&
        (actual.mode === "absolute" || actual.mode === "zero-page") &&
        actual.operand?.kind === "absolute" &&
        actual.operand.value === captureHome?.address &&
        actual.source === model.source
      );
    return (
      actual.opcode === model.opcode &&
      actual.mode === model.mode &&
      (relocated
        ? actual.foldedVicField === true &&
          actual.operand?.kind === "immediate" &&
          actual.operand.value === blockValue
        : isDeepStrictEqual(actual.operand, operand)) &&
      actual.source === model.source
    );
  };
  if (
    fn!.executionContext?.domain !== "main" ||
    fn!.executionContext.activationRoot !== undefined ||
    fn!.observerBodies !== undefined ||
    fn!.blocks.length !== expected.length ||
    fn!.blocks.some((actual, index) => {
      const model = expected[index]!;
      return (
        actual.label !== model.label ||
        actual.instructions.length !== model.instructions.length ||
        actual.instructions.some(
          (instruction, at) => !matches(instruction, model.instructions[at]!),
        )
      );
    })
  )
    return refuse("Direct sprite publication no longer has the proved final instructions");
  const [entry, set, commit] = fn!.blocks;
  const edge = entry!.terminator;
  const next = set!.terminator;
  if (
    edge.kind !== "branch" ||
    edge.opcode !== "bcc" ||
    edge.target !== commit!.label ||
    edge.fallthrough !== set!.label ||
    next.kind !== "fallthrough" ||
    next.target !== commit!.label ||
    commit!.terminator.kind !== "return"
  )
    return refuse("Direct sprite publication no longer has its proved carry paths");
  if (!actorCallersIgnoreState(frameContinuations ?? layout.program, fn!))
    return refuse("A caller can observe the machine state changed by direct sprite publication");
  return null;
}

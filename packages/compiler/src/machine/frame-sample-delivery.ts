import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { placeUses } from "../semantic/aggregate-place-proof.js";
import type { StorageInventory } from "../storage/storage-types.js";
import { isPalKernalPrg } from "../target/profile.js";
import type { TargetProfile } from "../target/profile.js";
import { continuationsIgnoreState } from "./byte-update-continuations.js";
import { plainEntryLabel } from "./call-site-facts.js";
import { asynchronousWritersPossible } from "./fixed-loop-selection.js";
import { BYTE_WINDOW_CHANGED, bindingLabel, machineInstruction } from "./lower-control.js";
import type {
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineSourceFacts,
} from "./machine-types.js";

/** Match a direct, untransformed symbolic home access to one byte. */
function home(instruction: MachineInstruction | undefined, opcode: string): string | undefined {
  const operand = instruction?.operand;
  return instruction?.opcode === opcode &&
    instruction.mode === "storage" &&
    operand?.kind === "storage" &&
    operand.addressByte === undefined &&
    (operand.offset ?? 0) === 0 &&
    instruction.memory.length === 0
    ? operand.requestId
    : undefined;
}

/**
 * Keep the addressed joystick read in Y across the original feet capture.
 * The argument write stays at the call's original position and uses the
 * existing parameter home. All callers and the source identity are already
 * closed, and no new storage is introduced.
 */
export function selectFrameSampleDelivery(
  program: Pick<MachineProgram, "functions" | "startup">,
  facts: MachineSourceFacts,
  inventory: StorageInventory,
  profile: TargetProfile,
) {
  if (asynchronousWritersPossible(facts.program) || !isPalKernalPrg(profile)) return undefined;
  const sources = facts.program.semantic.functions;
  const options = program.functions.filter(
    (fn) =>
      sources.some(({ id }) => id === fn.sourceFunction) &&
      fn.executionContext?.domain === "main" &&
      fn.executionContext.activationRoot === undefined &&
      fn.observerBodies === undefined &&
      fn.blocks[0]?.instructions[0]?.observerOrigins?.some(
        ({ operation }) =>
          operation.kind === "platform" && operation.capability === "c64.input.readJoystick2",
      ),
  );
  const frame = options.length === 1 ? options[0] : undefined;
  const entry = frame?.blocks[0];
  if (frame === undefined || entry === undefined) return undefined;
  const [sample, save, feet, capture, reload, deliver, call] = entry.instructions;
  const origins = sample?.observerOrigins;
  const stageId = home(save, "sta");
  const snapshotId = home(capture, "sta");
  const parameterId = home(deliver, "sta");
  const source = sources.find(({ id }) => id === frame.sourceFunction);
  const player = facts.inputGuardFunctions?.find(
    ({ id }) => call !== undefined && plainEntryLabel(call) === bindingLabel("fn", id),
  );
  const stage = inventory.requests.find(({ id }) => id === stageId);
  const snapshot = inventory.requests.find(({ id }) => id === snapshotId);
  const parameter = player?.parameters[0];
  if (
    origins === undefined ||
    sample.opcode !== "lda" ||
    sample.mode !== "absolute" ||
    sample.operand?.kind !== "absolute" ||
    sample.operand.value !== profile.machine.joystick2 ||
    stageId === undefined ||
    stageId !== home(reload, "lda") ||
    source === undefined ||
    stage?.owner !== source.id ||
    stage.binding === null ||
    stage.bytes !== 1 ||
    stage.persistent === true ||
    stage.storageClass !== "local" ||
    save === undefined ||
    reload === undefined ||
    capture === undefined ||
    feet?.opcode !== "lda" ||
    feet.mode !== "absolute" ||
    feet.operand?.kind !== "label" ||
    feet.memory.length !== 0 ||
    snapshot?.owner !== source.id ||
    snapshot.bytes !== 1 ||
    snapshotId === stageId ||
    player === undefined ||
    parameter === undefined ||
    parameterId === undefined ||
    !inventory.requests.some(
      ({ id, binding, owner, bytes }) =>
        id === parameterId && binding === parameter.id && owner === player.id && bytes === 1,
    ) ||
    deliver === undefined
  )
    return undefined;

  const key = bindingIdentityKey(stage.binding);
  const places = source.blocks.flatMap(({ operations }) =>
    operations.flatMap((operation) =>
      placeUses(operation)
        .filter(({ place }) => bindingIdentityKey(place.root) === key)
        .map(({ place }) => ({ kind: operation.kind, place })),
    ),
  );
  const references = [...program.functions, program.startup].flatMap(({ blocks }) =>
    blocks.flatMap(({ instructions }) =>
      instructions.filter(
        ({ operand, memory }) =>
          ((operand?.kind === "storage" || operand?.kind === "indirect-y") &&
            operand.requestId === stageId) ||
          memory.some(
            ({ address }) =>
              (address.kind === "storage" || address.kind === "indirect-y") &&
              address.requestId === stageId,
          ),
      ),
    ),
  );
  if (
    places.length !== 2 ||
    !places.some(({ kind }) => kind === "load") ||
    !places.some(({ kind }) => kind === "store") ||
    places.some(({ place }) => place.path.length !== 0) ||
    references.length !== 2 ||
    !references.includes(save) ||
    !references.includes(reload)
  )
    return undefined;

  const fromJoystick = Object.freeze({
    ...machineInstruction(
      profile.cpu,
      "ldy",
      sample.mode,
      sample.operand,
      sample.memory,
      sample.source,
    ),
    observerOrigins: origins,
  });
  const toParameter = machineInstruction(
    profile.cpu,
    "sty",
    deliver.mode,
    deliver.operand,
    deliver.memory,
    deliver.source,
  );
  const replacement = Object.freeze([
    fromJoystick,
    feet,
    capture,
    toParameter,
    ...entry.instructions.slice(6),
  ]);
  const block = Object.freeze({ ...entry, instructions: replacement });
  const updated: MachineFunction = Object.freeze({
    ...frame,
    blocks: Object.freeze([block, ...frame.blocks.slice(1)]),
    unmaterializedHomes: Object.freeze([...(frame.unmaterializedHomes ?? []), stageId]),
  });
  const functions = Object.freeze(program.functions.map((fn) => (fn === frame ? updated : fn)));
  const { a, y, n, z } = BYTE_WINDOW_CHANGED;
  const continuation = { block, index: 4, changed: a | y | n | z };
  if (!continuationsIgnoreState({ ...program, functions }, [continuation])) return undefined;
  return {
    functions,
    frame: frame.id,
    stageId,
    snapshotId: snapshot.id,
    parameterId,
    continuation,
  };
}

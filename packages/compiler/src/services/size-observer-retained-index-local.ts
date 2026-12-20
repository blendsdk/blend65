import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { registerRetentionWindowQuery } from "../machine/call-register-retention.js";
import { provedProducer } from "../machine/optimization-cleanup.js";
import { plainEntryLabel } from "../machine/call-site-facts.js";
import { bindingLabel } from "../machine/lower-control.js";
import { instructionAccessEnvelope, operandAddress } from "../machine/nmos6510-access.js";
import { retainedIndexSource } from "../machine/retained-index-local.js";
import type { RetainedIndexLocal } from "../machine/retained-index-local.js";
import type { StorageRequest } from "../storage/storage-types.js";
import { retainedIndexDebugStarts } from "./debug-storage-locations.js";
import {
  boundObserverBlock,
  direct,
  immediate,
  request,
  side,
  storage,
} from "./size-observer-complement-field-layout.js";
import type { Item } from "./size-observer-complement-field-layout.js";
import type { FinalObserverInput } from "./size-observers.js";

type SourceShape = NonNullable<ReturnType<typeof retainedIndexSource>>;
type Window = NonNullable<ReturnType<typeof boundObserverBlock>>;

/** The physical accumulator definition is a direct private byte load and the exact shifts. */
function inputShift(
  input: FinalObserverInput,
  fn: Window,
  items: readonly Item[],
  shape: SourceShape,
): Item | null {
  const [load, ...shifts] = items;
  const operand = load?.source.operand;
  const owner = fn.actual.sourceFunction;
  if (operand?.kind !== "storage" || owner === undefined) return null;
  const origin = request(fn.view, operand.requestId, 1, owner);
  if (
    origin?.declared.binding !== shape.input.place.root ||
    !storage(load, "lda", operand.requestId) ||
    !direct(fn, load, "lda", origin.home.address, input) ||
    load?.source.source !== shape.shift.span ||
    shifts.length !== shape.shiftCount ||
    shifts.some(
      ({ source }) =>
        source.opcode !== "lsr" ||
        source.mode !== "accumulator" ||
        source.operand !== null ||
        source.source !== shape.shift.span,
    )
  )
    return null;
  return shifts.at(-1) ?? null;
}

/** The retained direct call and literal-byte store must land at the original source targets. */
function callAndStore(
  input: FinalObserverInput,
  fn: Window,
  shape: SourceShape,
  [call, literal, store]: readonly (Item | undefined)[],
): boolean {
  const calleeLabel = bindingLabel("fn", shape.call.callee);
  const dataLabel = bindingLabel("global", shape.consumer.place.root);
  const actual = fn.view.shared.layout.program.functions.find(({ id }) => id === calleeLabel);
  const data = fn.view.shared.layout.intervals.find(({ id }) => id === dataLabel);
  return (
    call !== undefined &&
    call.source.source === shape.call.span &&
    call.instruction.opcode === "jsr" &&
    plainEntryLabel(call.instruction) === calleeLabel &&
    actual?.sourceFunction === shape.call.callee &&
    actual.executionContext?.domain === "main" &&
    actual.executionContext.activationRoot === undefined &&
    immediate(literal, "lda", shape.value) &&
    store?.instruction.opcode === "sta" &&
    store.instruction.mode === "absolute-y" &&
    store.source.source === shape.consumer.span &&
    store.source.operand?.kind === "label" &&
    store.source.operand.label === dataLabel &&
    (store.source.operand.offset ?? 0) === 0 &&
    data !== undefined &&
    operandAddress({
      cpu: input.checked.profile.cpu,
      instruction: store.instruction,
      pc: 0,
      labels: fn.view.labels,
    }) === data.start
  );
}

/** Check the real reference spill and the new register-only delivery independently. */
function exactWindows(
  input: FinalObserverInput,
  before: Window,
  after: Window,
  witness: RetainedIndexLocal,
  declared: StorageRequest,
  shape: SourceShape,
): boolean {
  const oldBlock = before.items;
  const newBlock = after.items;
  const original = request(before.view, declared.id, 1, declared.owner);
  if (original === null || original.declared.binding !== declared.binding) return false;
  const prefixLength = 1 + shape.shiftCount;
  if (oldBlock.length !== prefixLength + 5 || newBlock.length !== prefixLength + 4) return false;
  const oldShift = inputShift(input, before, oldBlock.slice(0, prefixLength), shape);
  const newShift = inputShift(input, after, newBlock.slice(0, prefixLength), shape);
  const [spill, oldCall, reload, oldLiteral, oldStore] = oldBlock.slice(prefixLength);
  const [transfer, newCall, newLiteral, newStore] = newBlock.slice(prefixLength);
  if (
    oldShift === null ||
    newShift === null ||
    spill?.source.source !== shape.store.span ||
    !storage(spill, "sta", declared.id) ||
    !direct(before, spill, "sta", original.home.address, input) ||
    !storage(reload, "ldy", declared.id) ||
    !direct(before, reload, "ldy", original.home.address, input) ||
    transfer?.block.label !== witness.block ||
    transfer.source !== witness.transfer ||
    transfer.source.source !== shape.store.span ||
    transfer.instruction.opcode !== "tay" ||
    transfer.instruction.mode !== "implied" ||
    oldCall === undefined ||
    newCall === undefined ||
    !callAndStore(input, before, shape, [oldCall, oldLiteral, oldStore]) ||
    !callAndStore(input, after, shape, [newCall, newLiteral, newStore])
  )
    return false;

  const cpu = input.checked.profile.cpu;
  const oldProgram = before.view.shared.layout.program;
  const oldWindow = registerRetentionWindowQuery(
    [oldProgram.startup, ...oldProgram.functions],
    (instruction) => {
      // A normal JSR writes its link to the stack, disjoint from the checked spill.
      if (instruction.opcode === "jsr") return false;
      const accesses = instructionAccessEnvelope({
        cpu,
        instruction,
        pc: 0,
        labels: before.view.labels,
      });
      return (
        accesses === null ||
        accesses.some(
          (access) =>
            access.kind === "write" &&
            access.ranges.some(
              ({ start, end }) => start <= original.home.address && end >= original.home.address,
            ),
        )
      );
    },
  );
  const newProgram = after.view.shared.layout.program;
  const newWindow = registerRetentionWindowQuery([newProgram.startup, ...newProgram.functions]);
  return (
    oldWindow(
      provedProducer(oldShift.instruction, "a"),
      [oldCall.instruction],
      oldLiteral?.instruction,
      "y",
      declared.id,
    ) === true &&
    newWindow(
      provedProducer(newShift.instruction, "a"),
      [newCall.instruction],
      newLiteral?.instruction,
      "y",
      declared.id,
    ) === true
  );
}

/**
 * Require one exact omitted local, physical delivery and representable debugger range before
 * cost comparison may select a home-free local. A miss leaves the reference available.
 * @param input Closed reference and candidate from the same source and CPU profile.
 * @returns Whether every register-backed local is valid for this final candidate.
 * @example if (!retainedIndexLocalsAdmitted(input)) return keepReference();
 */
export function retainedIndexLocalsAdmitted(input: FinalObserverInput): boolean {
  const program = input.candidate.lowered.program;
  const witnesses = program.functions.filter(
    ({ retainedIndexLocal }) => retainedIndexLocal !== undefined,
  );
  const evidence = program.storageSelection;
  const checked = input.checked.program;
  const main = checked.semantic.functions.find(({ id }) => id === checked.semantic.main);
  const omitted =
    evidence?.omitted.filter(
      (declared) => main !== undefined && retainedIndexSource(main, declared) !== null,
    ) ?? [];
  const finalWitnesses = input.candidate.shared.layout.program.functions.filter(
    ({ retainedIndexLocal }) => retainedIndexLocal !== undefined,
  );
  if (witnesses.length === 0) return omitted.length === 0 && finalWitnesses.length === 0;
  const [fn] = witnesses;
  const witness = fn?.retainedIndexLocal;
  const declared = evidence?.originalInventory.requests.find(({ id }) => id === witness?.requestId);
  if (
    witnesses.length !== 1 ||
    finalWitnesses.length !== 1 ||
    witness === undefined ||
    main === undefined ||
    fn.sourceFunction !== main.id ||
    declared === undefined ||
    omitted.length !== 1 ||
    omitted[0] !== declared ||
    (checked.interruptRoutes?.length ?? 0) !== 0 ||
    checked.roots.some(({ kind }) => kind === "interrupt" || kind === "callable") ||
    input.reference.kind !== "feasible"
  )
    return false;
  const selected = input.candidate.shared;
  const shape = retainedIndexSource(main, declared);
  if (
    shape === null ||
    checked.interruptOwnership?.returningBodies?.get(bindingIdentityKey(shape.call.callee)) !==
      true ||
    selected.certificate.inventory.requests.some(({ id }) => id === declared.id) ||
    selected.certificate.certificate.homes.some(({ requestId }) => requestId === declared.id)
  )
    return false;
  if (witness.block !== shape.block.id) return false;
  const before = boundObserverBlock(
    side(input.reference.shared, input.reference.checked.lowered.program.functions),
    main.id,
    witness.block,
  );
  const after = boundObserverBlock(side(selected, program.functions), main.id, witness.block);
  return (
    before !== null &&
    after !== null &&
    after.actual.retainedIndexLocal === witness &&
    exactWindows(input, before, after, witness, declared, shape) &&
    retainedIndexDebugStarts(after.actual, main) !== null
  );
}

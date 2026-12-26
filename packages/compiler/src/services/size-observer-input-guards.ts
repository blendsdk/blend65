import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { callLeavesGlobal } from "../machine/call-first-comparisons.js";
import { guardedSupportShape } from "../machine/guarded-support.js";
import { inputGuardShape } from "../machine/input-guard-shape.js";
import {
  BYTE_WINDOW_CHANGED,
  byteContinuationQuery,
  machineSuccessors,
} from "../machine/lower-control.js";
import { supportTrueLabel } from "../machine/lower-input-guard-delivery.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { SourceSpan } from "../project/types.js";
import type { SemanticBlock } from "../semantic/operations.js";
import { plainModuleBytes } from "../machine/plain-module-bytes.js";
import { isPalKernalPrg } from "../target/profile.js";
import {
  admittedRawRam,
  failure,
  lentZeroPage,
  placedGlobals,
} from "./size-observer-raw-layout.js";
import type { ResidualFailure } from "./size-observer-raw-layout.js";
import { releasedToResident } from "./size-observer-zero-page-residents.js";
import type { FinalObserverInput } from "./size-observers.js";

/** Match timestamps in the certified lifetime without depending on span object reuse. */
function sameSpan(left: SourceSpan, right: SourceSpan): boolean {
  return left.sourceId === right.sourceId && left.start === right.start && left.end === right.end;
}

/**
 * Recheck saved-guard state through the actual calls and returns in a frame recipe.
 * The memory form also leaves V alone where the arithmetic form may change it.
 */
export function frameGuardContinuationCloses(
  program: Pick<MachineProgram, "functions" | "startup">,
  next: MachineBlock,
  columnInPlace = false,
): boolean {
  const { a, n, z, c, v } = BYTE_WINDOW_CHANGED;
  const changed = a | n | z | c | (columnInPlace ? v : 0);
  return continuationsIgnoreState(program, [{ block: next, index: 0, changed }]);
}

/** After physical placement an empty control label may have been bypassed. */
function reaches(blocks: ReadonlyMap<string, MachineBlock>, from: string, target: string): boolean {
  const seen = new Set<string>();
  while (from !== target && !seen.has(from)) {
    seen.add(from);
    const block = blocks.get(from);
    const edge = block?.terminator;
    if (block?.instructions.length !== 0 || (edge?.kind !== "jump" && edge?.kind !== "fallthrough"))
      return false;
    from = edge.target;
  }
  return from === target;
}

/** The placed branch may be inverted to make its taken path fall through. */
export function branchTo(
  blocks: ReadonlyMap<string, MachineBlock>,
  block: MachineBlock,
  opcode: "bne" | "bcc" | "bcs",
  yes: string,
  no: string,
): boolean {
  const inverse = { bne: "beq", bcc: "bcs", bcs: "bcc" };
  const edge = block.terminator;
  if (edge.kind !== "branch") return false;
  if (edge.opcode === inverse[opcode]) [yes, no] = [no, yes];
  else if (edge.opcode !== opcode) return false;
  return reaches(blocks, edge.target, yes) && reaches(blocks, edge.fallthrough, no);
}

/** Check one transfer, allowing only instruction-free aliases on the route. */
function transfersTo(
  blocks: ReadonlyMap<string, MachineBlock>,
  block: MachineBlock,
  target: string,
): boolean {
  const edge = block.terminator;
  return (
    (edge.kind === "jump" || edge.kind === "fallthrough") && reaches(blocks, edge.target, target)
  );
}

/** Compute actual executable incoming edges; unused empty source labels do not enter the window. */
function livePredecessors(entry: string, blocks: ReadonlyMap<string, MachineBlock>) {
  const pending = [entry];
  const seen = new Set<string>();
  const parents = new Map<string, Set<string>>();
  while (pending.length > 0) {
    const label = pending.pop()!;
    if (seen.has(label)) continue;
    seen.add(label);
    const block = blocks.get(label);
    if (block === undefined) return;
    for (const target of machineSuccessors(block)) {
      const predecessors = parents.get(target) ?? new Set<string>();
      predecessors.add(label);
      parents.set(target, predecessors);
      pending.push(target);
    }
  }
  return parents;
}

/**
 * Authenticate the captured comparison and both saved-sample guards in the final placement.
 * A qualified frame may supply its continuation graph after proving the enemy branch's
 * false edge impossible. All instruction and edge matching still uses the placed program.
 */
export function validateInputGuardDelivery(
  input: FinalObserverInput,
  frameContinuations?: MachineProgram,
): ResidualFailure | null {
  const { checked, candidate } = input;
  const facts = candidate.lowered.program.storageSelection?.sourceFacts;
  const sources = facts?.inputGuardFunctions ?? [];
  if (sources.length === 0) return null;
  const { program } = checked;
  if (
    facts?.program !== program ||
    new Set(sources).size !== sources.length ||
    sources.some((fn) => !program.semantic.functions.includes(fn))
  )
    return failure("error", "Saved-input guard source evidence is stale or duplicated");
  if (
    input.reference.kind !== "feasible" ||
    facts.loopPolicy !== "original" ||
    !isPalKernalPrg(checked.profile) ||
    asynchronousWritersPossible(program)
  )
    return failure("rejected", "Saved-input guards require the ordinary C64 mainline construction");

  const { layout, certificate } = candidate.shared;
  const requests = certificate.inventory.requests;
  const plain = plainModuleBytes(program, placedGlobals(layout));
  const homes = new Map(
    certificate.certificate.homes.map(({ address, requestId }) => [requestId, address]),
  );
  const labels = new Map(layout.intervals.map(({ id, start }) => [id, start]));
  for (const fn of layout.program.functions)
    if (fn.origin !== undefined) labels.set(fn.id, fn.origin);
  const physical = (instruction: MachineInstruction | undefined) => {
    const operand = instruction?.operand;
    if (operand?.kind === "absolute") return operand.value;
    if (
      operand?.kind === "label" &&
      operand.transform === undefined &&
      operand.addressByte === undefined &&
      (operand.offset ?? 0) === 0
    )
      return labels.get(operand.label);
  };
  const absolute = (
    instruction: MachineInstruction | undefined,
    opcode: string,
    address: number | undefined,
  ) =>
    address !== undefined &&
    instruction?.opcode === opcode &&
    (instruction.mode === "absolute" || instruction.mode === "zero-page") &&
    physical(instruction) === address;
  const immediate = (instruction: MachineInstruction | undefined, opcode: string, value: number) =>
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value;
  const bindingRequest = (binding: BindingId, owner: BindingId) => {
    const key = bindingIdentityKey(binding);
    return requests.find(
      (row) =>
        row.owner === owner &&
        row.binding !== null &&
        bindingIdentityKey(row.binding) === key &&
        row.bytes === 1 &&
        (row.domain === undefined || row.domain === "main") &&
        row.activationRoot === undefined,
    );
  };
  const bindingHome = (binding: BindingId, owner: BindingId, local = false) => {
    const request = bindingRequest(binding, owner);
    return request === undefined
      ? local
        ? undefined
        : labels.get(`global.${bindingIdentityKey(binding)}`)
      : homes.get(request.id);
  };

  // A direction flag the rewrite tests directly keeps its home, or released it
  // to a zero-page resident that the resident observer authenticates.
  const original = candidate.lowered.program.storageSelection?.originalInventory.requests ?? [];
  const homeOrRelease = (binding: BindingId, owner: BindingId) => {
    if (bindingHome(binding, owner, true) !== undefined) return true;
    const key = bindingIdentityKey(binding);
    const request = original.find(
      (row) =>
        row.owner === owner && row.binding !== null && bindingIdentityKey(row.binding) === key,
    );
    return request !== undefined && releasedToResident(input, request.id);
  };

  for (const source of sources) {
    const refuse = (reason: string) => failure("rejected", reason, source.source);
    const shape = inputGuardShape(source);
    const [fn, ...others] = layout.program.functions.filter(
      (row) => row.sourceFunction === source.id,
    );
    if (
      shape === undefined ||
      fn?.executionContext?.domain !== "main" ||
      fn.executionContext.activationRoot !== undefined ||
      others.length !== 0
    )
      return refuse("Saved-input guards have no exact final source instance");
    const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
    const sourceBlocks = new Map(fn.observerBlocks ?? []);
    const at = (block: SemanticBlock) => sourceBlocks.get(block)?.[0];
    const placed = (block: SemanticBlock) => blocks.get(at(block) ?? "");
    const entry = placed(shape.entry);
    const callBlock = placed(shape.captureBlock);
    const bypass = placed(shape.bypass);
    const yes = blocks.get(supportTrueLabel(shape));
    const join = placed(shape.leftGuard.test);
    if (
      entry === undefined ||
      callBlock === undefined ||
      bypass === undefined ||
      yes === undefined ||
      join === undefined
    )
      return refuse("Saved-input guard placement lost a source edge");

    const gate = shape.entry.operations[0];
    const [, firstArgument, secondArgument] = shape.captureBlock.operations;
    const [callee, ...extraCallees] = layout.program.functions.filter(
      ({ sourceFunction }) => sourceFunction === shape.call.callee,
    );
    const called = program.semantic.functions.find(({ id }) => id === shape.call.callee);
    const [first, second] = called?.parameters ?? [];
    const snapshot = requests.find(
      (request) =>
        request.owner === source.id &&
        request.value === shape.capture.result &&
        request.bytes === 1 &&
        request.lifetime.callsCrossed.some((span) => sameSpan(span, shape.call.span)),
    );
    const captured = snapshot === undefined ? undefined : homes.get(snapshot.id);
    const capturedByte = bindingHome(shape.capture.place.root, source.id);
    // The comparison may read the module byte itself after the call, but only
    // when the source proves the arguments and the callee leave it unchanged;
    // no interrupt route exists (checked above).
    // The private call recipe proves the exact replacement of every caller
    // and both parameter homes on the symbolic resident program. Here the
    // placed support window must still call that same body and compare its
    // result with the same stable byte.
    const privateCall =
      facts.privateByteArguments === true &&
      callBlock.instructions.length === (facts.privateFloorCarry === source ? 1 : 2) &&
      [first, second].every((parameter) => {
        const request =
          parameter === undefined || called === undefined
            ? undefined
            : bindingRequest(parameter.id, called.id);
        return request !== undefined && callee?.unmaterializedHomes?.includes(request.id) === true;
      });
    const callFirst = privateCall || callBlock.instructions.length === 6;
    const skip = callFirst ? 0 : 2;
    const callIndex = privateCall ? 0 : skip + 4;
    const readAfterCall =
      program.semantic.globals.some(
        ({ id }) => bindingIdentityKey(id) === bindingIdentityKey(shape.capture.place.root),
      ) &&
      [firstArgument, secondArgument].every((argument) => argument?.kind === "load") &&
      callLeavesGlobal(program, shape.call.callee, shape.capture.place.root);
    const support = bindingHome(shape.supportStore.place.root, source.id, true);
    const sample = bindingHome(source.parameters[0]!.id, source.id, true);
    // The register form builds support in Y across the call and fire in Y
    // until its source assignment; both still use the original sample bytes.
    const registers = facts?.frameDelivery === "register-state";
    const fireTrue = blocks.get(`${join.label}.boolean.fire.true`);
    const leftTest = registers ? blocks.get(`${join.label}.boolean.fire.next`) : join;
    const guarded = facts.guardedSupport === true ? guardedSupportShape(program, shape) : undefined;
    const previous = guarded === undefined ? undefined : blocks.get(guarded.previous);
    const launch = guarded === undefined ? undefined : blocks.get(guarded.launch);
    const remember = guarded === undefined ? undefined : blocks.get(guarded.remember);
    const priorHome =
      guarded === undefined ? undefined : bindingHome(guarded.previousId, source.id);
    const supportRequest = bindingRequest(shape.supportStore.place.root, source.id);
    const freshFire =
      guarded !== undefined &&
      privateCall &&
      fireTrue !== undefined &&
      leftTest !== undefined &&
      previous !== undefined &&
      launch !== undefined &&
      remember !== undefined &&
      supportRequest !== undefined &&
      support !== undefined &&
      fn.unmaterializedHomes?.includes(supportRequest.id) === true &&
      entry.instructions.length === 3 &&
      immediate(entry.instructions[0], "ldy", 0) &&
      absolute(entry.instructions[1], "lda", sample) &&
      immediate(entry.instructions[2], "and", 16) &&
      branchTo(blocks, entry, "bne", leftTest.label, fireTrue.label) &&
      fireTrue.instructions.length === 1 &&
      fireTrue.instructions[0]?.opcode === "iny" &&
      transfersTo(blocks, fireTrue, previous.label) &&
      previous.instructions.length === 1 &&
      absolute(previous.instructions[0], "lda", priorHome) &&
      branchTo(blocks, previous, "bne", leftTest.label, join.label) &&
      join.instructions.length === 1 &&
      absolute(join.instructions[0], "lda", bindingHome(guarded.steps, source.id)) &&
      branchTo(blocks, join, "bne", leftTest.label, callBlock.label) &&
      branchTo(
        blocks,
        callBlock,
        facts.privateFloorCarry === source ? "bcs" : "bne",
        leftTest.label,
        launch.label,
      ) &&
      launch.instructions.length === 2 &&
      immediate(launch.instructions[0], "lda", guarded.count) &&
      absolute(launch.instructions[1], "sta", bindingHome(guarded.steps, source.id)) &&
      transfersTo(blocks, launch, leftTest.label) &&
      absolute(remember.instructions[0], "sty", priorHome);
    const gateLoad = entry.instructions[registers ? 1 : 0];
    if (
      gate?.kind !== "load" ||
      firstArgument?.kind !== "load" ||
      secondArgument?.kind !== "load" ||
      first === undefined ||
      second === undefined ||
      callee === undefined ||
      extraCallees.length !== 0 ||
      leftTest === undefined ||
      !(facts.guardedSupport === true
        ? freshFire
        : entry.instructions.length === (registers ? 2 : 1) &&
          (!registers || immediate(entry.instructions[0], "ldy", 0)) &&
          absolute(gateLoad, "lda", bindingHome(gate.place.root, source.id)) &&
          branchTo(blocks, entry, "bne", registers ? join.label : bypass.label, callBlock.label)) ||
      !(callFirst
        ? readAfterCall
        : callBlock.instructions.length === 8 &&
          absolute(callBlock.instructions[0], "lda", capturedByte) &&
          absolute(callBlock.instructions[1], "sta", captured)) ||
      (!privateCall &&
        (!absolute(
          callBlock.instructions[skip],
          "lda",
          bindingHome(firstArgument.place.root, source.id),
        ) ||
          !absolute(
            callBlock.instructions[skip + 1],
            "sta",
            bindingHome(first.id, called!.id, true),
          ) ||
          !absolute(
            callBlock.instructions[skip + 2],
            "lda",
            bindingHome(secondArgument.place.root, source.id),
          ) ||
          !absolute(
            callBlock.instructions[skip + 3],
            "sta",
            bindingHome(second.id, called!.id, true),
          ))) ||
      !absolute(callBlock.instructions[callIndex], "jsr", callee.origin) ||
      !(facts.privateFloorCarry === source
        ? privateCall && freshFire
        : absolute(
            callBlock.instructions[callIndex + 1],
            "cmp",
            callFirst ? capturedByte : captured,
          )) ||
      !(
        freshFire ||
        (registers
          ? branchTo(blocks, callBlock, "bne", join.label, yes.label) &&
            yes.instructions.length === 1 &&
            yes.instructions[0]?.opcode === "iny" &&
            transfersTo(blocks, yes, join.label) &&
            absolute(join.instructions[0], "sty", support)
          : branchTo(blocks, callBlock, "bne", bypass.label, yes.label) &&
            bypass.instructions.length === 1 &&
            immediate(bypass.instructions[0], "lda", 0) &&
            transfersTo(blocks, bypass, join.label) &&
            yes.instructions.length === 1 &&
            immediate(yes.instructions[0], "lda", 1) &&
            (transfersTo(blocks, yes, join.label) ||
              branchTo(blocks, yes, "bne", join.label, bypass.label)) &&
            absolute(join.instructions[0], "sta", support))
      )
    )
      return refuse("Saved-input support no longer preserves the exact caller capture and call");

    const right = placed(shape.rightGuard.test);
    const leftBound = placed(shape.leftGuard.bound);
    const rightBound = placed(shape.rightGuard.bound);
    const leftUpdate = placed(shape.leftGuard.update);
    const rightUpdate = placed(shape.rightGuard.update);
    const next = placed(shape.rightGuard.next);
    if (
      right === undefined ||
      leftBound === undefined ||
      rightBound === undefined ||
      leftUpdate === undefined ||
      rightUpdate === undefined ||
      next === undefined
    )
      return refuse("Saved-input guards lack a final bound, update or continuation");
    if (freshFire && (remember === undefined || !transfersTo(blocks, next, remember.label)))
      return refuse("Guarded support must remember the saved fire after movement");
    // The guarded form emptied the old fire-test block. Placing the body
    // may retarget its incoming edges directly to the remembered-fire store.
    const afterMotion = freshFire && remember !== undefined ? remember : next;
    const column = bindingHome(shape.leftGuard.column, source.id);
    const [sampleLoad, mask, leftCompare] = leftTest.instructions.slice(-3);
    const fire = bindingHome(shape.fireStore.place.root, source.id, true);
    const columnInPlace = facts.guardedColumnUpdates === true;
    // The column is ordinary RAM, or a plain module byte in the lent zero page.
    const ordinaryColumn =
      column !== undefined &&
      (admittedRawRam({ start: column, end: column }) ||
        (plain.has(bindingIdentityKey(shape.leftGuard.column)) &&
          lentZeroPage(checked.profile.storage.zeroPage, { start: column, end: column })));
    const residentColumn =
      plain.has(bindingIdentityKey(shape.leftGuard.column)) &&
      facts.zeroPageResidents?.some(
        ({ global, address }) =>
          address === column &&
          bindingIdentityKey(global) === bindingIdentityKey(shape.leftGuard.column),
      ) === true;
    const exactUpdate = (block: MachineBlock, subtract: boolean) => {
      const [step, store] = block.instructions;
      return columnInPlace
        ? freshFire &&
            residentColumn &&
            block.instructions.length === 1 &&
            step?.mode === "zero-page" &&
            absolute(step, subtract ? "dec" : "inc", column)
        : block.instructions.length === 2 &&
            immediate(step, subtract ? "sbc" : "adc", 1) &&
            absolute(store, "sta", column);
    };
    if (
      column === undefined ||
      !ordinaryColumn ||
      !homeOrRelease(shape.leftStore.place.root, source.id) ||
      !homeOrRelease(shape.rightStore.place.root, source.id) ||
      !(freshFire
        ? leftTest.instructions.length === 3
        : registers
          ? join.instructions.length === 4 &&
            immediate(join.instructions[1], "ldy", 0) &&
            absolute(join.instructions[2], "lda", sample) &&
            immediate(join.instructions[3], "and", 16) &&
            fireTrue !== undefined &&
            branchTo(blocks, join, "bne", leftTest.label, fireTrue.label) &&
            fireTrue.instructions.length === 1 &&
            fireTrue.instructions[0]?.opcode === "iny" &&
            transfersTo(blocks, fireTrue, leftTest.label) &&
            leftTest.instructions.length === 3
          : join.instructions.length === 11 &&
            absolute(join.instructions[1], "lda", sample) &&
            immediate(join.instructions[2], "and", 16) &&
            immediate(join.instructions[3], "cmp", 1) &&
            immediate(join.instructions[4], "lda", 0) &&
            immediate(join.instructions[5], "adc", 0) &&
            immediate(join.instructions[6], "eor", 1) &&
            absolute(join.instructions[7], "sta", fire)) ||
      !absolute(sampleLoad, "lda", sample) ||
      !immediate(mask, "and", 12) ||
      !immediate(leftCompare, "cmp", 8) ||
      !branchTo(blocks, leftTest, "bne", right.label, leftBound.label) ||
      right.instructions.length !== 1 ||
      !immediate(right.instructions[0], "cmp", 4) ||
      !branchTo(blocks, right, "bne", afterMotion.label, rightBound.label) ||
      leftBound.instructions.length !== 2 ||
      !absolute(leftBound.instructions[0], "lda", column) ||
      !immediate(leftBound.instructions[1], "cmp", shape.leftGuard.limit + 1) ||
      !branchTo(blocks, leftBound, "bcc", afterMotion.label, leftUpdate.label) ||
      rightBound.instructions.length !== 2 ||
      !absolute(rightBound.instructions[0], "lda", column) ||
      !immediate(rightBound.instructions[1], "cmp", shape.rightGuard.limit) ||
      !branchTo(blocks, rightBound, "bcs", afterMotion.label, rightUpdate.label) ||
      !exactUpdate(leftUpdate, true) ||
      !transfersTo(blocks, leftUpdate, afterMotion.label) ||
      !exactUpdate(rightUpdate, false) ||
      !transfersTo(blocks, rightUpdate, afterMotion.label)
    )
      return refuse("Saved-input guard changes its saved sample, bound, update or branch");
    const incoming = livePredecessors(entry.label, blocks);
    const internalEdges: readonly (readonly [MachineBlock, readonly MachineBlock[]])[] = [
      ...(freshFire && fireTrue !== undefined && previous !== undefined && launch !== undefined
        ? ([
            [callBlock, [join]],
            [join, [previous]],
            [fireTrue, [entry]],
            [previous, [fireTrue]],
            [launch, [callBlock]],
            [leftTest, [entry, previous, join, callBlock, launch]],
          ] as const)
        : registers && fireTrue !== undefined
          ? ([
              [callBlock, [entry]],
              [yes, [callBlock]],
              [join, [entry, callBlock, yes]],
              [fireTrue, [join]],
              [leftTest, [join, fireTrue]],
            ] as const)
          : ([
              [callBlock, [entry]],
              [bypass, [entry, callBlock, yes]],
              [yes, [callBlock]],
              [join, [bypass, yes]],
            ] as const)),
      [right, [leftTest]],
      [leftBound, [leftTest]],
      [rightBound, [right]],
      [leftUpdate, [leftBound]],
      [rightUpdate, [rightBound]],
    ];
    if (
      incoming === undefined ||
      internalEdges.some(([to, from]) =>
        [...(incoming.get(to.label) ?? [])].some(
          (actual) => !from.some((expected) => expected.label === actual),
        ),
      )
    )
      return refuse("Saved-input guard can be reached without its original producer");
    const { a, n, z, c } = BYTE_WINDOW_CHANGED;
    const changed = a | n | z | c;
    // The compact unsigned nonzero test no longer defines carry. Count the
    // actual callees and returns if carry survives to a call or return edge.
    const settled =
      facts?.frameDelivery === undefined
        ? byteContinuationQuery(blocks, { registers: [], flags: [] })(afterMotion.label, 0, changed)
        : frameGuardContinuationCloses(
            frameContinuations ?? layout.program,
            afterMotion,
            columnInPlace,
          );
    if (!settled) return refuse("Saved-input guard leaves an observable register or status change");
  }
  return null;
}

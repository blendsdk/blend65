import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { SemanticBlock, SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import { placeUses } from "../semantic/aggregate-place-proof.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { machineStorageAccesses } from "../storage/interference.js";
import type { StorageInventory } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { plainImmediate } from "./block-tightening.js";
import { plainEntryLabel } from "./call-site-facts.js";
import type { FrameRegisterResult } from "./frame-registers.js";
import { asynchronousWritersPossible } from "./fixed-loop-selection.js";
import type { InputGuardShape } from "./input-guard-shape.js";
import { inputGuardShape } from "./input-guard-shape.js";
import {
  bindingLabel,
  BYTE_WINDOW_CHANGED,
  machineCost,
  machineInstruction,
  machineState,
  machineSuccessors,
  semanticSuccessors,
} from "./lower-control.js";
import { supportTrueLabel } from "./lower-input-guard-delivery.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "./machine-types.js";
import { plainModuleBytes } from "./plain-module-bytes.js";

/** Source associated straight-line fire gate, launch and remembered-fire blocks. */
export function guardedSupportShape(program: WholeProgram, shape: InputGuardShape) {
  const { function: fn, fireStore, supportStore, rightGuard } = shape;
  const block = new Map(fn.blocks.map((row) => [row.id, row]));
  const loadGuard = (row: SemanticBlock | undefined, negate = false) => {
    const [load, not] = row?.operations ?? [];
    if (
      row?.terminator.kind !== "branch" ||
      row.operations.length !== (negate ? 2 : 1) ||
      load?.kind !== "load" ||
      load.place.path.length !== 0 ||
      (negate && (not?.kind !== "unary" || not.operator !== "!" || not.operand !== load.result)) ||
      row.terminator.condition !== (negate && not?.kind === "unary" ? not.result : load.result)
    )
      return;
    return { row, load, yes: row.terminator.whenTrue, no: row.terminator.whenFalse };
  };
  const same = (left: BindingId, right: BindingId) =>
    bindingIdentityKey(left) === bindingIdentityKey(right);
  const fire = loadGuard(rightGuard.next);
  const previous = fire === undefined ? undefined : loadGuard(block.get(fire.yes), true);
  const support = previous === undefined ? undefined : loadGuard(block.get(previous.yes));
  const launch = support === undefined ? undefined : block.get(support.yes);
  const skip = fire === undefined ? undefined : block.get(fire.no);
  const remember =
    launch?.terminator.kind === "jump" ? block.get(launch.terminator.target) : undefined;
  const [count, write] = launch?.operations ?? [];
  const [readFire, writePrevious] = remember?.operations ?? [];
  const [zeroGate, columnArgument, feetArgument] = [
    shape.entry.operations[0],
    shape.captureBlock.operations[1],
    shape.captureBlock.operations[2],
  ];
  if (
    fire === undefined ||
    previous === undefined ||
    support === undefined ||
    launch === undefined ||
    remember === undefined ||
    skip?.terminator.kind !== "jump" ||
    skip.terminator.target !== remember.id ||
    skip.operations.length !== 0 ||
    previous.no !== skip.id ||
    support.no !== skip.id ||
    !same(fire.load.place.root, fireStore.place.root) ||
    !same(support.load.place.root, supportStore.place.root) ||
    launch.operations.length !== 2 ||
    count?.kind !== "constant" ||
    typeof count.value !== "bigint" ||
    count.value <= 0n ||
    count.value > 255n ||
    write?.kind !== "store" ||
    write.value !== count.result ||
    write.place.path.length !== 0 ||
    zeroGate?.kind !== "load" ||
    !same(zeroGate.place.root, write.place.root) ||
    columnArgument?.kind !== "load" ||
    feetArgument?.kind !== "load" ||
    !same(columnArgument.place.root, rightGuard.column) ||
    !same(feetArgument.place.root, shape.capture.place.root) ||
    readFire?.kind !== "load" ||
    readFire.place.path.length !== 0 ||
    !same(readFire.place.root, fireStore.place.root) ||
    writePrevious?.kind !== "store" ||
    writePrevious.place.path.length !== 0 ||
    writePrevious.value !== readFire.result ||
    !same(writePrevious.place.root, previous.load.place.root)
  )
    return;

  const previousId = previous.load.place.root;
  const bytes = [rightGuard.column, feetArgument.place.root, write.place.root];
  const plain = plainModuleBytes(program);
  if (
    new Set([...bytes, previousId].map(bindingIdentityKey)).size !== 4 ||
    !bytes.every((id) => plain.has(bindingIdentityKey(id))) ||
    !program.semantic.globals.some(
      (global) =>
        same(global.id, previousId) &&
        global.exported === false &&
        global.storage === "module" &&
        global.placement == null &&
        global.vicFetch == null &&
        global.type.kind === "scalar" &&
        global.type.name === "boolean",
    )
  )
    return;

  const allOperations = [
    ...program.semantic.functions.map(({ blocks }) => blocks),
    ...program.semantic.globals.map(({ blocks }) => blocks),
  ].flatMap((blocks) => blocks.flatMap(({ operations }) => operations));
  const supports = new Set<SemanticOperation>([supportStore, support.load]);
  // A local value can disappear only when its one test is its only use. No
  // address of a crossed scalar may escape into another memory expression.
  for (const operation of allOperations) {
    if (
      operation.kind === "place-address" &&
      [...bytes, previousId].some((id) => same(id, operation.place.root))
    )
      return;
    for (const use of placeUses(operation)) {
      if (same(use.place.root, supportStore.place.root) && !supports.has(operation)) return;
    }
  }
  const entries = [
    [fire.row, [rightGuard.update, rightGuard.bypass]],
    [previous.row, [fire.row]],
    [support.row, [previous.row]],
    [launch, [support.row]],
    [skip, [fire.row, previous.row, support.row]],
    [remember, [skip, launch]],
  ] as const;
  if (
    entries.some(([to, from]) => {
      const actual = fn.blocks.filter(({ terminator }) =>
        semanticSuccessors(terminator).includes(to.id),
      );
      return (
        actual.length !== from.length ||
        actual.some((row) => !from.some((parent) => parent === row))
      );
    })
  )
    return;

  return {
    fire: fire.row.id,
    previous: previous.row.id,
    support: support.row.id,
    launch: launch.id,
    skip: skip.id,
    remember: remember.id,
    previousId,
    steps: write.place.root,
    column: columnArgument.place.root,
    feet: feetArgument.place.root,
    count: Number(count.value),
  };
}

/** Exact observer-free access to a complete symbolic byte. */
function access(instruction: MachineInstruction | undefined, opcode: string, label: string) {
  const operand = instruction?.operand;
  return (
    instruction?.opcode === opcode &&
    (instruction.mode === "absolute" || instruction.mode === "zero-page") &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined &&
    operand?.kind === "label" &&
    operand.label === label &&
    (operand.offset ?? 0) === 0 &&
    operand.transform === undefined &&
    operand.addressTransform === undefined &&
    operand.addressByte === undefined
  );
}

/** Check each admitted path reaches its known end, with no cycle or hidden transfer. */
function finitePaths(
  blocks: ReadonlyMap<string, MachineBlock>,
  start: string,
  end: string | null,
  allows: (instruction: MachineInstruction) => boolean,
) {
  const active = new Set<string>();
  const done = new Set<string>();
  const visit = (label: string): boolean => {
    if (label === end || done.has(label)) return true;
    const block = blocks.get(label);
    if (!block || active.has(label) || !block.instructions.every(allows)) return false;
    const edge = block.terminator;
    if (edge.kind === "return") return end === null && edge.opcode === "rts";
    if (edge.kind !== "branch" && edge.kind !== "jump" && edge.kind !== "fallthrough") return false;
    active.add(label);
    if (!machineSuccessors(block).every(visit)) return false;
    active.delete(label);
    done.add(label);
    return true;
  };
  return visit(start);
}

/**
 * Replace a bounded unit store after its exact compare-and-branch. The
 * compare fixes incoming carry and rules out byte wrap; the RMW sees the
 * same private byte because this edge has no intervening writer.
 */
function updateColumnInPlace(
  blocks: ReadonlyMap<string, MachineBlock>,
  guard: InputGuardShape["leftGuard"],
  column: string,
  next: string,
  subtract: boolean,
  cpu: CpuFacts,
): MachineBlock | undefined {
  const bound = blocks.get(guard.bound.id);
  const update = blocks.get(guard.update.id);
  const [load, compare] = bound?.instructions ?? [];
  const [step, store] = update?.instructions ?? [];
  const edge = bound?.terminator;
  if (
    bound?.instructions.length !== 2 ||
    !access(load, "lda", column) ||
    load?.mode !== "zero-page" ||
    !plainImmediate(compare, "cmp", guard.limit + Number(subtract)) ||
    edge?.kind !== "branch" ||
    edge.opcode !== (subtract ? "bcc" : "bcs") ||
    edge.target !== next ||
    edge.fallthrough !== update?.label ||
    update?.instructions.length !== 2 ||
    !plainImmediate(step, subtract ? "sbc" : "adc", 1) ||
    !access(store, "sta", column) ||
    store?.mode !== "zero-page" ||
    update.terminator.kind !== "jump" ||
    update.terminator.target !== next
  )
    return undefined;
  const memoryUpdate = machineInstruction(
    cpu,
    subtract ? "dec" : "inc",
    store.mode,
    store.operand,
    store.memory,
    store.source,
  );
  return Object.freeze({ ...update, instructions: Object.freeze([memoryUpdate]) });
}

/**
 * Guard a single already-selected support call on fresh fire, applying the
 * launch before the proved ordinary horizontal update. The two sides of the
 * crossed window touch different destinations: motion reads only the saved
 * sample and column, and the launch writes only the jump count. The support
 * call is still before motion and is safe to skip.
 * @param program Checked source and its effects, after resident selection.
 * @param machine Exact symbolic private-argument entrant.
 * @param sources Source bodies selected for saved-input delivery.
 * @param inventory Static requests, including the support and sample homes.
 * @param cpu CPU facts for rebuilt branches.
 * @param columnInPlace Select both guarded memory updates after the original motion proof.
 */
export function guardSupportOnFreshFire(
  program: WholeProgram,
  machine: Pick<MachineProgram, "functions" | "startup">,
  sources: readonly SemanticFunction[],
  inventory: Pick<StorageInventory, "requests">,
  cpu: CpuFacts,
  columnInPlace = false,
) {
  if (asynchronousWritersPossible(program)) return;
  const bodies = [...machine.functions, machine.startup];
  for (const source of sources) {
    const shape = inputGuardShape(source);
    if (shape === undefined) continue;
    const gate = guardedSupportShape(program, shape);
    const [fn, ...others] = machine.functions.filter(
      ({ sourceFunction }) => sourceFunction === source.id,
    );
    const [callee, ...variants] = machine.functions.filter(
      ({ sourceFunction }) => sourceFunction === shape.call.callee,
    );
    if (
      gate === undefined ||
      fn?.executionContext?.domain !== "main" ||
      fn.executionContext.activationRoot !== undefined ||
      others.length !== 0 ||
      callee?.executionContext?.domain !== "main" ||
      variants.length !== 0 ||
      callee.blocks[0] === undefined
    )
      continue;
    const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
    const entry = blocks.get(shape.entry.id);
    const captured = blocks.get(shape.captureBlock.id);
    const join = blocks.get(shape.leftGuard.test.id);
    const fireTrue = blocks.get(`${shape.leftGuard.test.id}.boolean.fire.true`);
    const motion = blocks.get(`${shape.leftGuard.test.id}.boolean.fire.next`);
    const previous = blocks.get(gate.previous);
    const launch = blocks.get(gate.launch);
    const endMotion = blocks.get(gate.fire);
    const remember = blocks.get(gate.remember);
    const support = blocks.get(gate.support);
    const oldYes = blocks.get(supportTrueLabel(shape));
    const supportId = join?.instructions[0]?.operand;
    const sample = join?.instructions[2]?.operand;
    const steps = bindingLabel("global", gate.steps);
    const column = bindingLabel("global", gate.column);
    const feet = bindingLabel("global", gate.feet);
    const priorFire = bindingLabel("global", gate.previousId);
    const branch = (b: MachineBlock | undefined, opcode: string, yes: string, no: string) =>
      b?.terminator.kind === "branch" &&
      b.terminator.opcode === opcode &&
      b.terminator.target === yes &&
      b.terminator.fallthrough === no;
    const transfer = (b: MachineBlock | undefined, target: string) =>
      b?.terminator.kind === "jump" && b.terminator.target === target;
    if (
      entry === undefined ||
      entry !== fn.blocks[0] ||
      captured === undefined ||
      join === undefined ||
      fireTrue === undefined ||
      motion === undefined ||
      previous === undefined ||
      launch === undefined ||
      endMotion === undefined ||
      remember === undefined ||
      support === undefined ||
      oldYes === undefined ||
      entry.instructions.length !== 2 ||
      !plainImmediate(entry.instructions[0], "ldy", 0) ||
      !access(entry.instructions[1], "lda", steps) ||
      !branch(entry, "bne", join.label, captured.label) ||
      captured.instructions.length !== 2 ||
      plainEntryLabel(captured.instructions[0]!) !== callee.id ||
      !access(captured.instructions[1], "cmp", feet) ||
      !branch(captured, "bne", join.label, oldYes.label) ||
      oldYes.instructions.length !== 1 ||
      oldYes.instructions[0]?.opcode !== "iny" ||
      !transfer(oldYes, join.label) ||
      join.instructions.length !== 4 ||
      join.instructions[0]?.opcode !== "sty" ||
      supportId?.kind !== "storage" ||
      !plainImmediate(join.instructions[1], "ldy", 0) ||
      join.instructions[2]?.opcode !== "lda" ||
      sample?.kind !== "storage" ||
      join.instructions[3]?.opcode !== "and" ||
      join.instructions[3].mode !== "immediate" ||
      join.instructions[3].operand?.kind !== "immediate" ||
      join.instructions[3].operand.value !== 16 ||
      join.instructions[3].memory.length !== 0 ||
      !branch(join, "bne", motion.label, fireTrue.label) ||
      fireTrue.instructions.length !== 1 ||
      fireTrue.instructions[0]?.opcode !== "iny" ||
      !transfer(fireTrue, motion.label) ||
      endMotion.instructions.length !== 1 ||
      endMotion.instructions[0]?.opcode !== "tya" ||
      !branch(endMotion, "bne", previous.label, gate.skip) ||
      previous.instructions.length !== 1 ||
      !access(previous.instructions[0], "lda", priorFire) ||
      !branch(previous, "beq", support.label, gate.skip) ||
      support.instructions.length !== 1 ||
      support.instructions[0]?.opcode !== "lda" ||
      !branch(support, "bne", launch.label, gate.skip) ||
      launch.instructions.length !== 2 ||
      !plainImmediate(launch.instructions[0], "lda", gate.count) ||
      !access(launch.instructions[1], "sta", steps) ||
      !transfer(launch, remember.label) ||
      !access(remember.instructions[0], "sty", priorFire)
    )
      continue;
    const request = inventory.requests.find(({ id }) => id === supportId.requestId);
    const references = machineStorageAccesses(bodies).get(supportId.requestId);
    if (
      request?.storageClass !== "local" ||
      request.owner !== source.id ||
      request.binding !== shape.supportStore.place.root ||
      request.persistent ||
      request.bytes !== 1 ||
      references?.length !== 2 ||
      ![join.instructions[0], support.instructions[0]].every((instruction) =>
        references.some((site) => site.instruction === instruction),
      )
    )
      continue;
    const safeMotion = (instruction: MachineInstruction) => {
      const { operand, opcode, memory } = instruction;
      if (memory.length !== 0) return false;
      if (["and", "cmp", "adc", "sbc"].includes(opcode)) return plainImmediate(instruction, opcode);
      if (access(instruction, "lda", column) || access(instruction, "sta", column)) return true;
      return (
        opcode === "lda" &&
        instruction.mode === "storage" &&
        operand?.kind === "storage" &&
        operand.requestId === sample.requestId &&
        (operand.offset ?? 0) === 0 &&
        operand.addressByte === undefined
      );
    };
    const safeFloor = (instruction: MachineInstruction) =>
      ["lda", "cmp"].includes(instruction.opcode) &&
      (plainImmediate(instruction, instruction.opcode) ||
        [column, feet].some((label) => access(instruction, instruction.opcode, label)));
    if (
      !finitePaths(blocks, motion.label, endMotion.label, safeMotion) ||
      !finitePaths(
        new Map(callee.blocks.map((block) => [block.label, block])),
        callee.blocks[0].label,
        null,
        safeFloor,
      )
    )
      continue;

    const afterMotion = shape.rightGuard.next.id;
    const left = columnInPlace
      ? updateColumnInPlace(blocks, shape.leftGuard, column, afterMotion, true, cpu)
      : undefined;
    const right = columnInPlace
      ? updateColumnInPlace(blocks, shape.rightGuard, column, afterMotion, false, cpu)
      : undefined;
    if (columnInPlace && (left === undefined || right === undefined)) continue;

    const test = (base: MachineBlock, instructions: readonly MachineInstruction[], no: string) =>
      Object.freeze({
        ...base,
        instructions,
        terminator: Object.freeze({
          kind: "branch" as const,
          opcode: "bne",
          target: motion.label,
          fallthrough: no,
          uses: machineState([], ["z"]),
          cost: machineCost(cpu, "bne", "relative"),
        }),
      });
    const jump = (base: MachineBlock, target: string, instructions = base.instructions) =>
      Object.freeze({
        ...base,
        instructions,
        terminator: Object.freeze({
          kind: "jump" as const,
          opcode: "jmp",
          target,
          cost: machineCost(cpu, "jmp", "absolute"),
        }),
      });
    const prefix = [
      test(entry, Object.freeze(join.instructions.slice(1)), fireTrue.label),
      jump(fireTrue, previous.label),
      test(previous, previous.instructions, join.label),
      test(join, Object.freeze([entry.instructions[1]!]), captured.label),
      test(captured, captured.instructions, launch.label),
      jump(launch, motion.label),
    ];
    const retired = new Set([oldYes.label, shape.bypass.id, support.label, gate.skip]);
    const moved = new Set(prefix.map(({ label }) => label));
    const tail = fn.blocks
      .filter(({ label }) => !moved.has(label))
      .map((block) => {
        if (block === endMotion) return jump(block, remember.label, Object.freeze([]));
        if (block.label === left?.label) return left;
        if (block.label === right?.label) return right;
        if (!retired.has(block.label)) return block;
        return Object.freeze({
          ...block,
          instructions: Object.freeze([]),
          terminator: Object.freeze({ kind: "unreachable" as const }),
        });
      });
    const replacement = Object.freeze({
      ...fn,
      blocks: Object.freeze([...prefix, ...tail]),
      unmaterializedHomes: Object.freeze([...(fn.unmaterializedHomes ?? []), request.id]),
    });
    const { a, n, z, c, v } = BYTE_WINDOW_CHANGED;
    return {
      functions: Object.freeze(machine.functions.map((body) => (body === fn ? replacement : body))),
      supportHome: request.id,
      /** Replace only the old support/fire lifetimes; all other frame proofs still apply. */
      obligations: (old: Pick<FrameRegisterResult, "starts" | "carries">) => ({
        starts: [
          ...old.starts.filter(({ label }) => label !== join.label),
          { label: remember.label, index: 0, changed: a | n | z | c | (columnInPlace ? v : 0) },
        ],
        carries: [
          ...old.carries.filter(
            ({ from }) => from.label !== entry.label && from.label !== join.label,
          ),
          {
            from: { label: entry.label, index: 1 },
            uses: [
              { label: fireTrue.label, index: 0 },
              { label: remember.label, index: 0 },
            ],
            ends: [{ label: remember.label, index: 1 }],
            calls: [{ label: captured.label, index: 0 }],
          },
        ],
      }),
    };
  }
}

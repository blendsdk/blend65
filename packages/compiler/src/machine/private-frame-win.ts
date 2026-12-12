import type { SemanticFunction } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { plainImmediate } from "./block-tightening.js";
import { directCallSites, plainEntryLabel } from "./call-site-facts.js";
import { comparisonTailReturnSchedule } from "./comparison-tail-return.js";
import { asynchronousWritersPossible } from "./fixed-loop-selection.js";
import { bindingLabel, machineCost, machineInstruction, machineState } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineTerminator,
} from "./machine-types.js";
import type { selectPrivateFloorCarry } from "./private-floor-carry.js";
import { emptyTransfer, residentOperation } from "./private-floor-state.js";
import { reachablePredecessors } from "./register-carries.js";

type Bodies = Pick<MachineProgram, "functions" | "startup">;

/** Match an unsigned immediate byte produced without a memory access. */
function immediate(operation: MachineInstruction | undefined, opcode: string) {
  if (!plainImmediate(operation, opcode) || operation?.operand?.kind !== "immediate") return;
  const { value } = operation.operand;
  if (Number.isInteger(value) && value >= 0 && value <= 255) return value;
}

/** Match one whole symbolic byte in a direct address mode. */
function directByte(operation: MachineInstruction | undefined, opcode: string) {
  const operand = operation?.operand;
  if (
    operation?.opcode === opcode &&
    (operation.mode === "absolute" || operation.mode === "zero-page") &&
    operation.observerOrigins === undefined &&
    operand?.kind === "label" &&
    (operand.offset ?? 0) === 0 &&
    operand.addressByte === undefined &&
    operand.addressTransform === undefined &&
    operand.transform === undefined
  )
    return operand.label;
}

/** Count all writes to the named byte, including startup and unexpected addressing modes. */
function writesTo(machine: Bodies, label: string) {
  const writers = new Set(["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"]);
  return [machine.startup, ...machine.functions].flatMap((body) =>
    body.blocks.flatMap((block) =>
      block.instructions.flatMap((operation, index) =>
        operation.operand?.kind === "label" &&
        operation.operand.label === label &&
        writers.has(operation.opcode)
          ? [{ body, block, operation, index }]
          : [],
      ),
    ),
  );
}

/** Read the literal producer of a direct store without following a call or other block. */
function storedLiteral(write: ReturnType<typeof writesTo>[number], opcode: "sta" | "stx") {
  if (directByte(write.operation, opcode) === undefined) return;
  const register = opcode === "sta" ? "a" : "x";
  const producer = write.block.instructions
    .slice(0, write.index)
    .findLast((op) => op.defines.registers.includes(register) || op.opcode === "jsr");
  return immediate(producer, opcode === "sta" ? "lda" : "ldx");
}

/** Close the ordinary module writers. The final observer separately excludes raw overlap. */
function winStateCloses(
  machine: Bodies,
  player: MachineFunction,
  enemy: MachineFunction,
  frame: MachineFunction,
  token: string,
  floor: NonNullable<ReturnType<typeof selectPrivateFloorCarry>>,
  gate: number,
): boolean {
  const { column, motion } = floor.bounds;
  const low = motion.leftGuard.limit;
  if (low >= gate || motion.rightGuard.limit > gate) return false;
  const blocks = new Map(player.blocks.map((block) => [block.label, block]));
  const parents = reachablePredecessors(player);
  const guardedUpdates = [motion.leftGuard, motion.rightGuard].map((guard, index) => {
    const left = index === 0;
    const bound = blocks.get(guard.bound.id);
    const update = blocks.get(guard.update.id);
    const edge = bound?.terminator;
    const operation = update?.instructions[0];
    if (
      bound?.instructions.length === 2 &&
      residentOperation(bound.instructions[0], "lda", column) &&
      plainImmediate(bound.instructions[1], "cmp", guard.limit + Number(left)) &&
      edge?.kind === "branch" &&
      edge.opcode === (left ? "bcc" : "bcs") &&
      edge.fallthrough === update?.label &&
      update !== player.blocks[0] &&
      parents.get(update.label)?.length === 1 &&
      parents.get(update.label)?.[0] === bound.label &&
      update.instructions.length === 1 &&
      residentOperation(operation, left ? "dec" : "inc", column)
    )
      return operation;
  });
  if (guardedUpdates.some((operation) => operation === undefined)) return false;
  const columns = writesTo(machine, column);
  const [seed] = columns.filter(({ body }) => body === machine.startup);
  const [reset] = columns.filter(({ body }) => body === enemy);
  if (
    columns.length !== 4 ||
    seed === undefined ||
    seed.block !== machine.startup.blocks[0] ||
    reset === undefined ||
    !guardedUpdates.every((op) => columns.some(({ operation }) => operation === op))
  )
    return false;
  const start = storedLiteral(seed, "sta");
  const restart = storedLiteral(reset, "stx");
  if (start === undefined || start < low || start > gate || restart !== start) return false;

  const tokens = writesTo(machine, token);
  const [init] = tokens.filter(({ body }) => body === machine.startup);
  const [collect] = tokens.filter(({ body }) => body === frame);
  return (
    tokens.length === 2 &&
    init !== undefined &&
    init.block === machine.startup.blocks[0] &&
    storedLiteral(init, "sta") === 0 &&
    collect !== undefined &&
    storedLiteral(collect, "stx") === 1
  );
}

/** Identify the single flag-preserving store on the enemy's taken right-reversal edge. */
function enemyReversal(enemy: MachineFunction) {
  const blocks = new Map(enemy.blocks.map((block) => [block.label, block]));
  const entry = enemy.blocks[0];
  const direction = directByte(entry?.instructions[0], "lda");
  if (
    direction === undefined ||
    entry?.instructions.length !== 1 ||
    entry.terminator.kind !== "branch" ||
    entry.terminator.opcode !== "bne"
  )
    return;
  const test = blocks.get(entry.terminator.target);
  const [step, load, compare] = test?.instructions ?? [];
  const column = directByte(step, "inc");
  const edge = test?.terminator;
  if (
    test?.instructions.length !== 3 ||
    column === undefined ||
    directByte(load, "lda") !== column ||
    immediate(compare, "eor") === undefined ||
    edge?.kind !== "branch" ||
    edge.opcode !== "beq" ||
    edge.target === edge.fallthrough
  )
    return;
  const store = blocks.get(edge.target);
  const parents = reachablePredecessors(enemy);
  if (
    store?.instructions.length !== 1 ||
    directByte(store.instructions[0], "sta") !== direction ||
    store.terminator.kind !== "jump" ||
    store.label === entry.label ||
    parents.get(store.label)?.length !== 1 ||
    parents.get(store.label)?.[0] !== test.label
  )
    return;
  return { test, store, resume: store.terminator.target };
}

/** Resolve the pre-existing source association instead of matching a display name. */
function sourceBlock(frame: MachineFunction, id: string | undefined) {
  if (id === undefined) return;
  const group = frame.observerBlocks?.find(([block]) => block.id === id);
  if (group?.[1].length === 1) return frame.blocks.find(({ label }) => label === group[1][0]);
}

/** A plain function with one mainline activation and no extra linked variants. */
function privateBody(machine: Bodies, source: SemanticFunction) {
  if (source.exported !== false || source.entryKind !== "ordinary" || source.placement != null)
    return;
  const [body, ...others] = machine.functions.filter(
    ({ sourceFunction }) => sourceFunction === source.id,
  );
  if (
    others.length === 0 &&
    body?.executionContext?.domain === "main" &&
    body.executionContext.activationRoot === undefined &&
    body.observerBodies === undefined
  )
    return body;
}

/** A branch arm must have no other way to enter with a different value. */
function exclusiveArm(body: MachineFunction) {
  const parents = reachablePredecessors(body);
  const blocks = new Map(body.blocks.map((block) => [block.label, block]));
  return (from: MachineBlock | undefined, opcode: string, taken = true) => {
    const edge = from?.terminator;
    if (from === undefined || edge?.kind !== "branch" || edge.opcode !== opcode) return;
    const label = taken ? edge.target : edge.fallthrough;
    const inputs = parents.get(label);
    if (label !== body.blocks[0]?.label && inputs?.length === 1 && inputs[0] === from.label)
      return blocks.get(label);
  };
}

/** Match only private absolute RAM operations with no independent observable effect. */
function privateAccess(op: MachineInstruction | undefined, opcode: string) {
  if (op?.mode === "absolute" && op.memory.length === 0) return directByte(op, opcode);
}

/** A constant raw store neither reads nor overwrites the X value carried across it. */
function constantWrite(block: MachineBlock, index: number) {
  const load = block.instructions[index];
  const store = block.instructions[index + 1];
  const effect = store?.memory[0];
  return (
    load?.opcode === "lda" &&
    load.mode === "immediate" &&
    load.operand?.kind === "immediate" &&
    load.memory.length === 0 &&
    store?.opcode === "sta" &&
    store.mode === "absolute" &&
    store.operand?.kind === "absolute" &&
    store.memory.length === 1 &&
    effect?.kind === "write" &&
    effect.address.kind === "absolute" &&
    effect.address.value === store.operand.value &&
    effect.width === 1 &&
    effect.volatile
  );
}

/** Check all direct writers, including startup. Raw and typed overlap closes at final layout. */
function initializedWriters(
  machine: Bodies,
  home: string,
  seed: number,
  ...stores: (MachineInstruction | undefined)[]
): boolean {
  const writes = writesTo(machine, home);
  const initial = writes.find(({ body }) => body === machine.startup);
  return (
    writes.length === stores.length + 1 &&
    initial !== undefined &&
    initial.block === machine.startup.blocks[0] &&
    initial.operation.mode === "absolute" &&
    storedLiteral(initial, "sta") === seed &&
    stores.every((op) => writes.some(({ operation }) => operation === op))
  );
}

/**
 * Keep the original frame proof independent: it still sees the literal one.
 * The replacement instead derives that byte from the zero arm of a load.
 * Only the three intervening, X-independent comparisons may reach collection.
 */
function booleanTransitions(
  program: WholeProgram,
  machine: Bodies,
  enemy: MachineFunction,
  frame: MachineFunction,
  token: string,
  cpu: CpuFacts,
  changed: Map<MachineBlock, MachineBlock>,
) {
  const arm = exclusiveArm(enemy);
  const dispatch = enemy.blocks[0];
  const direction = privateAccess(dispatch?.instructions[0], "lda");
  const left = arm(dispatch, "bne", false);
  const turn = arm(left, "beq");
  const right = arm(dispatch, "bne");
  const clear = arm(right, "beq");
  const [step, read, compare] = left?.instructions ?? [];
  const limit = immediate(compare, "eor");
  const column = directByte(step, "dec");
  const turnStore = turn?.instructions[1];
  if (
    direction === undefined ||
    left?.instructions.length !== 3 ||
    limit === undefined ||
    column === undefined ||
    column === direction ||
    directByte(read, "lda") !== column ||
    step?.memory.length !== 0 ||
    read?.memory.length !== 0 ||
    turn?.instructions.length !== 2 ||
    turn.terminator.kind !== "jump" ||
    immediate(turn.instructions[0], "lda") !== 1 ||
    privateAccess(turnStore, "sta") !== direction ||
    turnStore === undefined ||
    privateAccess(clear?.instructions[0], "sta") !== direction ||
    !initializedWriters(machine, direction, 1, turnStore, clear?.instructions[0])
  )
    return;

  const select = exclusiveArm(frame);
  const entry = frame.blocks[0];
  const note = privateAccess(entry?.instructions.at(-1), "lda");
  const release = select(entry, "bne");
  const off = release?.instructions[3];
  if (
    note === undefined ||
    release?.instructions.length !== 4 ||
    !constantWrite(release, 0) ||
    immediate(release.instructions[2], "lda") !== 0 ||
    privateAccess(off, "sta") !== note ||
    off === undefined ||
    release.terminator.kind !== "jump"
  )
    return;

  const guardLabel = release.terminator.target;
  const guard = frame.blocks.find(({ label }) => label === guardLabel);
  if (guard?.terminator.kind !== "branch") return;
  const skip = guard.terminator.fallthrough;
  const load = guard.instructions[0];
  const atColumn = select(guard, "beq");
  const previous = select(atColumn, "beq");
  const atRow = select(previous, "bcc");
  const collect = select(atRow, "beq");
  const tests = [atColumn, previous, atRow];
  if (
    guard.instructions.length !== 1 ||
    privateAccess(load, "lda") !== token ||
    load === undefined ||
    atColumn === undefined ||
    atRow === undefined ||
    tests.some(
      (test, i) =>
        test?.instructions.length !== 2 ||
        test.instructions[0]?.opcode !== "lda" ||
        test.instructions[0].mode !== (i === 1 ? "storage" : "zero-page") ||
        test.instructions[0].memory.length !== 0 ||
        test.instructions[0].observerOrigins !== undefined ||
        immediate(test.instructions[1], i === 1 ? "cmp" : "eor") === undefined ||
        test.terminator.kind !== "branch" ||
        test.terminator.fallthrough !== skip,
    ) ||
    previous?.instructions[0]?.operand?.kind !== "storage" ||
    previous.instructions[0].operand.offset !== 0 ||
    collect?.instructions.length !== 7 ||
    immediate(collect.instructions[0], "ldx") !== 1 ||
    privateAccess(collect.instructions[1], "stx") !== token ||
    !constantWrite(collect, 2) ||
    !constantWrite(collect, 4) ||
    privateAccess(collect.instructions[6], "stx") !== note ||
    !initializedWriters(machine, note, 0, off, collect.instructions[6]) ||
    collect.terminator.kind !== "jump"
  )
    return;
  const missed = frame.blocks.find(({ label }) => label === skip);
  if (emptyTransfer(missed) !== collect.terminator.target) return;
  const homes = new Set([direction, note, token]);
  if (
    homes.size !== 3 ||
    program.semantic.globals.filter(
      (g) =>
        homes.has(bindingLabel("global", g.id)) &&
        g.storage === "module" &&
        g.exported === false &&
        g.placement == null &&
        g.zeropage !== true &&
        g.vicFetch == null &&
        g.type.kind === "scalar" &&
        g.type.name === "boolean",
    ).length !== homes.size ||
    [...program.semantic.functions, ...program.semantic.globals].some(({ blocks }) =>
      blocks.some(({ operations }) =>
        operations.some(
          (op) => op.kind === "place-address" && homes.has(bindingLabel("global", op.place.root)),
        ),
      ),
    )
  )
    return;
  const replace = (block: MachineBlock, ...instructions: MachineInstruction[]) => {
    changed.set(block, Object.freeze({ ...block, instructions: Object.freeze(instructions) }));
  };
  // INC reads a proven zero; DEC reads a proven one. The NMOS old-value
  // write is private. Leave each observable write exactly where it was.
  replace(
    left,
    step,
    read,
    machineInstruction(
      cpu,
      "cmp",
      "immediate",
      { kind: "immediate", value: limit },
      [],
      compare?.source,
    ),
  );
  replace(
    turn,
    machineInstruction(cpu, "inc", "absolute", turnStore.operand, [], turnStore.source),
  );
  replace(
    release,
    ...release.instructions.slice(0, 2),
    machineInstruction(cpu, "dec", "absolute", off.operand, [], off.source),
  );
  replace(guard, machineInstruction(cpu, "ldx", "absolute", load.operand, [], load.source));
  replace(
    collect,
    machineInstruction(cpu, "inx", "implied", null, [], collect.instructions[0]?.source),
    ...collect.instructions.slice(1),
  );
  return Object.freeze({
    direction,
    note,
    left: left.label,
    turn: turn.label,
    release: release.label,
    guard: guard.label,
    tests: Object.freeze([atColumn.label, previous.label, atRow.label]),
    previous: previous.label,
    snapshot: previous.instructions[0].operand.requestId,
    collect: collect.label,
    join: collect.terminator.target,
  });
}

/** Make the two conditions used in this single composite recipe. */
function branch(cpu: CpuFacts, opcode: "beq" | "bcc" | "bcs", target: string, fallthrough: string) {
  return Object.freeze({
    kind: "branch" as const,
    opcode,
    target,
    fallthrough,
    uses: machineState([], [opcode === "beq" ? "z" : "c"]),
    cost: machineCost(cpu, opcode, "relative"),
  });
}

/**
 * Replace only the proved frame decision and the same-frame enemy reversal.
 * The floor proof describes this exact symbolic graph and supplies the row
 * bound established before the earlier private floor calls changed shape.
 */
export function selectPrivateFrameWin(
  program: WholeProgram,
  machine: Bodies,
  source: SemanticFunction,
  floor: NonNullable<ReturnType<typeof selectPrivateFloorCarry>>,
  cpu: CpuFacts,
  useTransitions = false,
) {
  if (
    machine.functions !== floor.functions ||
    !program.semantic.functions.includes(source) ||
    asynchronousWritersPossible(program)
  )
    return;
  const frame = privateBody(machine, source);
  const player = machine.functions.find(({ id }) => id === floor.caller);
  if (frame === undefined || player === undefined) return;
  const bodies = [machine.startup, ...machine.functions];
  const sites = directCallSites(bodies, frame);
  const use = sites?.[0];
  const choose = use?.block.terminator;
  if (
    sites?.length !== 1 ||
    use === undefined ||
    use.caller.sourceFunction !== program.semantic.main ||
    use.index !== 0 ||
    use.block.instructions.length !== 1 ||
    choose?.kind !== "branch" ||
    choose.opcode !== "bne"
  )
    return;
  const prefix = frame.blocks[0]?.instructions ?? [];
  const playerCall = prefix.findIndex((op) => plainEntryLabel(op) === player.id);
  const enemyCall = prefix[playerCall + 1];
  const enemyId = enemyCall === undefined ? undefined : plainEntryLabel(enemyCall);
  const enemy = machine.functions.find(({ id }) => id === enemyId);
  if (playerCall < 0 || enemy === undefined) return;
  const enemySites = directCallSites(bodies, enemy);
  if (enemySites?.length !== 1 || enemySites[0]?.caller !== frame) return;
  const reversal = enemyReversal(enemy);
  if (reversal === undefined) return;
  // The zero-byte continuation belongs to the source edge that owned the
  // original jump, just like a layout-created branch continuation.
  const impossible = `${reversal.store.label}.fallthrough.unreachable-reversal`;
  const enemyOwners = enemy.observerBlocks;
  const reversalOwner = enemyOwners?.find(([, labels]) => labels.includes(reversal.store.label));
  if (
    enemyOwners === undefined ||
    reversalOwner === undefined ||
    enemy.blocks.some(({ label }) => label === impossible)
  )
    return;

  const schedule = comparisonTailReturnSchedule(source);
  const [atColumn, atRow, ...rest] = schedule?.comparisons ?? [];
  if (
    schedule === undefined ||
    atColumn?.operator !== "==" ||
    atRow?.operator !== "==" ||
    rest.length !== 0
  )
    return;
  const comparison = (value: string) =>
    sourceBlock(
      frame,
      schedule.blocks.find(
        ({ terminator }) => terminator.kind === "branch" && terminator.condition === value,
      )?.id,
    );
  const guard = sourceBlock(frame, schedule.guard.id);
  const column = comparison(atColumn.result);
  const row = comparison(atRow.result);
  const zero = sourceBlock(frame, schedule.zero);
  const one = sourceBlock(frame, schedule.one);
  const token = directByte(guard?.instructions.at(-1), "lda");
  const gate = immediate(column?.instructions[1], "eor");
  const ground = immediate(row?.instructions[1], "eor");
  if (
    guard === undefined ||
    column === undefined ||
    row === undefined ||
    zero === undefined ||
    one === undefined ||
    token === undefined ||
    gate === undefined ||
    ground === undefined ||
    ground < floor.bounds.ground ||
    !residentOperation(column.instructions[0], "lda", floor.bounds.column) ||
    !residentOperation(row.instructions[0], "lda", floor.bounds.feet) ||
    column.instructions.length !== 2 ||
    row.instructions.length !== 2 ||
    ![zero, one].every(
      (block, byte) =>
        block.instructions.length === 1 &&
        plainImmediate(block.instructions[0], "lda", byte) &&
        block.terminator.kind === "return" &&
        block.terminator.opcode === "rts",
    ) ||
    !program.semantic.globals.some(
      (global) =>
        bindingLabel("global", global.id) === token &&
        global.exported === false &&
        global.storage === "module" &&
        global.placement == null &&
        global.vicFetch == null &&
        global.type.kind === "scalar" &&
        global.type.name === "boolean",
    )
  )
    return;
  const parents = reachablePredecessors(frame);
  for (const [test, opcode, yes, no] of [
    [guard, "bne", column, zero],
    [column, "beq", row, zero],
    [row, "beq", one, zero],
  ] as const) {
    const edge = test.terminator;
    if (
      edge.kind !== "branch" ||
      edge.opcode !== opcode ||
      edge.target !== yes.label ||
      edge.fallthrough !== no.label ||
      yes === frame.blocks[0] ||
      parents.get(yes.label)?.length !== 1 ||
      parents.get(yes.label)?.[0] !== test.label
    )
      return;
  }
  // The old false block defined A on entry. The shared return will instead
  // rely on carry from its three known incoming edges.
  const falseInputs = parents.get(zero.label);
  if (
    falseInputs?.length !== 3 ||
    ![guard.label, column.label, row.label].every((label) => falseInputs.includes(label))
  )
    return;
  const protectedHomes = new Set([token, floor.bounds.column, floor.bounds.feet]);
  if (
    protectedHomes.size !== 3 ||
    [...program.semantic.functions, ...program.semantic.globals].some(({ blocks }) =>
      blocks.some(({ operations }) =>
        operations.some(
          (op) =>
            op.kind === "place-address" &&
            protectedHomes.has(bindingLabel("global", op.place.root)),
        ),
      ),
    )
  )
    return;
  if (!winStateCloses(machine, player, enemy, frame, token, floor, gate)) return;

  const changed = new Map<MachineBlock, MachineBlock>();
  const transitions = useTransitions
    ? booleanTransitions(program, machine, enemy, frame, token, cpu, changed)
    : undefined;
  if (useTransitions && transitions === undefined) return;
  const replace = (
    block: MachineBlock,
    instructions: readonly MachineInstruction[],
    terminator: MachineTerminator,
  ) =>
    changed.set(
      block,
      Object.freeze({ ...block, instructions: Object.freeze(instructions), terminator }),
    );
  const cmp = (value: number, prior: MachineInstruction) =>
    machineInstruction(cpu, "cmp", "immediate", { kind: "immediate", value }, [], prior.source);
  replace(
    guard,
    [
      ...guard.instructions,
      machineInstruction(cpu, "lsr", "accumulator", null, [], guard.instructions.at(-1)?.source),
    ],
    branch(cpu, "bcc", zero.label, column.label),
  );
  replace(
    column,
    [column.instructions[0]!, cmp(gate, column.instructions[1]!)],
    branch(cpu, "bcc", zero.label, row.label),
  );
  replace(
    row,
    [row.instructions[0]!, cmp(ground, row.instructions[1]!)],
    Object.freeze({ kind: "fallthrough", target: zero.label }),
  );
  replace(zero, [], zero.terminator);
  replace(one, [], Object.freeze({ kind: "unreachable" }));
  replace(use.block, use.block.instructions, branch(cpu, "bcs", choose.target, choose.fallthrough));
  replace(
    reversal.store,
    reversal.store.instructions,
    branch(cpu, "beq", reversal.resume, impossible),
  );
  const falseReversal: MachineBlock = Object.freeze({
    label: impossible,
    instructions: Object.freeze([]),
    terminator: Object.freeze({ kind: "unreachable" }),
  });
  const functions = machine.functions.map((body) => {
    if (body !== frame && body !== use.caller && body !== enemy) return body;
    const blocks = body.blocks.map((block) => changed.get(block) ?? block);
    if (body !== enemy) return Object.freeze({ ...body, blocks: Object.freeze(blocks) });
    blocks.push(falseReversal);
    const observerBlocks = enemyOwners.map((group) =>
      group === reversalOwner
        ? Object.freeze([group[0], Object.freeze([...group[1], impossible])] as const)
        : group,
    );
    return Object.freeze({ ...body, blocks: Object.freeze(blocks), observerBlocks });
  });
  return Object.freeze({
    functions: Object.freeze(functions),
    result: Object.freeze({
      function: source.id,
      location: Object.freeze({
        kind: "private-frame-predicate" as const,
        consumer: use.block.label,
      }),
    }),
    frame: frame.id,
    main: use.caller.id,
    enemy: enemy.id,
    guard: guard.label,
    column: column.label,
    row: row.label,
    returned: zero.label,
    removed: one.label,
    reversalTest: reversal.test.label,
    reversalStore: reversal.store.label,
    falseReversal: impossible,
    feetHome: floor.bounds.feet,
    columnHome: floor.bounds.column,
    tokenHome: token,
    ...(transitions === undefined ? {} : { transitions }),
  });
}

/** Exact machine proof retained until both the private result and the placed branch close. */
export type PrivateFrameWinProof = NonNullable<ReturnType<typeof selectPrivateFrameWin>>;

/** Recheck the complete writer inventory after placement, including the actual startup literals. */
export function privateBooleanWritersClose(machine: Bodies, proof: PrivateFrameWinProof): boolean {
  const sites = proof.transitions;
  if (sites === undefined) return false;
  const enemy = machine.functions.find(({ id }) => id === proof.enemy);
  const frame = machine.functions.find(({ id }) => id === proof.frame);
  const turn = enemy?.blocks.find(({ label }) => label === sites.turn);
  const clear = enemy?.blocks.find(({ label }) => label === proof.reversalStore);
  const release = frame?.blocks.find(({ label }) => label === sites.release);
  const collect = frame?.blocks.find(({ label }) => label === sites.collect);
  return (
    initializedWriters(
      machine,
      sites.direction,
      1,
      turn?.instructions[0],
      clear?.instructions[0],
    ) &&
    initializedWriters(
      machine,
      sites.note,
      0,
      release?.instructions[2],
      collect?.instructions[6],
    ) &&
    initializedWriters(machine, proof.tokenHome, 0, collect?.instructions[1])
  );
}

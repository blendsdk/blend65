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
import { residentOperation } from "./private-floor-state.js";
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
  });
}

/** Exact machine proof retained until both the private result and the placed branch close. */
export type PrivateFrameWinProof = NonNullable<ReturnType<typeof selectPrivateFrameWin>>;

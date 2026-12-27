import type { SourceSpan } from "../project/types.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { placeMachineBlockOrder, repairMachineBranches } from "./block-layout.js";
import { machineCost, machineInstruction, machineSuccessors } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { READ_OPCODES, instructionAccessEnvelope } from "./nmos6510-access.js";

interface EdgeCost {
  readonly label: string;
  readonly cycles: number;
}

const PAL_RASTER_LINE_CLOCKS = 63;

/** Empty unconditional edges can be compared as part of the path that enters them. */
function transparent(block: MachineBlock): boolean {
  return (
    block.instructions.length === 0 &&
    (block.terminator.kind === "jump" || block.terminator.kind === "fallthrough")
  );
}

/** Follow a chain of actual fallthroughs and JMPs until the next block that does work. */
function resolveEdge(
  label: string,
  blocks: ReadonlyMap<string, MachineBlock>,
  cycles: number,
): EdgeCost | null {
  const seen = new Set<string>();
  while (!seen.has(label)) {
    const block = blocks.get(label);
    if (block?.origin === undefined) return null;
    if (!transparent(block)) return { label, cycles };
    const end = block.terminator;
    if (end.kind !== "jump" && end.kind !== "fallthrough") return null;
    if (end.kind === "jump") cycles += 3;
    else if (blocks.get(end.target)?.origin !== block.origin) return null;
    seen.add(label);
    label = end.target;
  }
  return null;
}

/** Price one actual relative branch, including its ordinary-RAM discarded reads. */
function takenCycles(pc: number, target: number, ramEnd: number): number | null {
  const from = pc + 2;
  const displacement = target - from;
  const partial = (from & 0xff00) | (target & 0xff);
  if (
    displacement < -128 ||
    displacement > 127 ||
    from < 0x0800 ||
    from > ramEnd ||
    partial < 0x0800 ||
    partial > ramEnd
  )
    return null;
  return (from & 0xff00) === (target & 0xff00) ? 3 : 4;
}

/** Price each condition outcome in flag-set/flag-clear order at the final positions. */
function placedEdges(
  block: MachineBlock,
  blocks: ReadonlyMap<string, MachineBlock>,
  ramEnd: number,
): { readonly flag: string; readonly edges: readonly EdgeCost[] } | null {
  if (block.origin === undefined) return null;
  const pc = block.instructions.reduce((sum, { cost }) => sum + cost.bytes, block.origin);
  const term = block.terminator;
  if (term.kind === "fallthrough" || term.kind === "jump") {
    if (term.kind === "fallthrough" && blocks.get(term.target)?.origin !== pc) return null;
    const edge = resolveEdge(term.target, blocks, term.kind === "fallthrough" ? 0 : 3);
    return edge === null ? null : { flag: "", edges: [edge] };
  }
  if (term.kind !== "branch" && term.kind !== "long-branch")
    return term.kind === "unreachable" ? { flag: "unreachable", edges: [] } : null;
  const short = term.kind === "branch";
  const taken = short ? term.target : term.fallthrough;
  const notTaken = short ? term.fallthrough : term.jump.target;
  const fallthrough = blocks.get(term.fallthrough)?.origin;
  const destination = blocks.get(taken)?.origin;
  if (fallthrough !== pc + (short ? 2 : 5) || destination === undefined) return null;
  const cycles = takenCycles(pc, destination, ramEnd);
  if (cycles === null || term.uses.flags.length !== 1) return null;
  const setOnTaken =
    term.opcode === "bcs" ||
    term.opcode === "beq" ||
    term.opcode === "bmi" ||
    term.opcode === "bvs";
  const yes = resolveEdge(taken, blocks, cycles);
  const no = resolveEdge(notTaken, blocks, short ? 2 : 5);
  if (yes === null || no === null) return null;
  return {
    flag: term.uses.flags[0]!,
    edges: setOnTaken ? [yes, no] : [no, yes],
  };
}

/** One control transfer that both orders make, with the clocks the new order adds to it. */
interface EdgeChange {
  readonly from: string;
  readonly to: string;
  readonly added: number;
}

/**
 * Whether no route from `start` reaches one of `goals` later than before.
 * Both orders run the same blocks along the same edges, so the added clocks are
 * exact even when a total is unknown. This finds the largest sum on any route to
 * each block. A loop that adds clocks keeps raising that sum, so the search only
 * settles when every loop on the way is at least as fast as before.
 * @param start Boundary at which the relative clock count starts at zero.
 * @param goals Boundaries whose relative arrival must not be positive.
 * @param changes Paired old/new route edges with signed clock differences.
 * @returns False when a deadline can be late or a positive cycle prevents proof.
 * @example arrivesInTime("entry", ["write"], changes)
 */
export function arrivesInTime(
  start: string,
  goals: readonly string[],
  changes: readonly EdgeChange[],
): boolean {
  const added = new Map([[start, 0]]);
  for (let round = 0; round <= changes.length; round += 1) {
    let settled = true;
    for (const change of changes) {
      const before = added.get(change.from);
      if (before === undefined) continue;
      if (before + change.added <= (added.get(change.to) ?? -Infinity)) continue;
      added.set(change.to, before + change.added);
      settled = false;
    }
    if (settled) return goals.every((goal) => (added.get(goal) ?? 0) <= 0);
  }
  return false;
}

/** Whether a write may leave the ordinary zero page: other memory, or the processor port at $00 and $01. */
function leavesZeroPage(start: number, end: number): boolean {
  return start <= 0x01 || end > 0xff;
}

/**
 * Whether an instruction may do something the video chip, another device or an interrupt sees. A
 * variable placed in screen memory carries no hardware mark, so every write counts that may leave
 * the ordinary zero page. What the access model cannot answer counts as well: a call, the stack,
 * an interrupt or a pointer whose target is not known here.
 * @param instruction Actual instruction whose bus or control effects are compared.
 * @returns Whether this instruction ends a timing-sensitive prefix.
 * @example const visible = block.instructions.some(mayShow);
 */
export function mayShow(instruction: MachineInstruction): boolean {
  const { opcode, memory } = instruction;
  if (
    opcode === "sei" ||
    opcode === "cli" ||
    memory.some(
      ({ kind, address, width, volatile }) =>
        volatile ||
        (kind === "write" &&
          (address.kind !== "absolute" ||
            leavesZeroPage(address.value, address.value + width - 1))),
    )
  )
    return true;
  if (READ_OPCODES.has(opcode)) return false;
  // Only the fetch depends on the instruction's own address, and a fetch is not judged.
  const accesses = instructionAccessEnvelope({ cpu: NMOS_6510, instruction, pc: 0 });
  return (
    accesses === null ||
    accesses.some(
      ({ kind, ranges }) =>
        kind === "write" && ranges.some(({ start, end }) => leavesZeroPage(start, end)),
    )
  );
}

/**
 * Whether code timed to the screen keeps its deadlines, although a single branch may be slower.
 *
 * The raster wait restarts the clock, so each stretch between two waits is judged by itself, and
 * so is the way to the first one. On every route no visible access may come later than before, and
 * neither may the next wait: clocks saved after an access cannot pay for a delay in front of it.
 * The wait itself must keep its exact rhythm.
 */
function keepsDeadlines(
  entry: string,
  wait: string,
  blocks: readonly MachineBlock[],
  changes: readonly EdgeChange[],
): boolean {
  const between = changes.filter(({ from }) => from !== wait);
  const success = changes.find(({ from, to }) => from === wait && to !== wait);
  const visible = blocks.flatMap(({ label, instructions }) =>
    instructions.some(mayShow) ? [label] : [],
  );
  return (
    success !== undefined &&
    changes.every(({ from, added }) => from !== wait || added === 0) &&
    [entry, success.to].every((start) => arrivesInTime(start, [wait, ...visible], between))
  );
}

/**
 * Check equality of incoming work, instructions and effective edges, and that the
 * new order keeps every deadline. Replaced blocks leave a gap in the routes, so
 * then each single edge has to be no slower.
 */
function isTighterOrder(
  before: MachineFunction,
  after: MachineFunction,
  ramEnd: number,
  replaced?: ReadonlySet<string>,
): boolean {
  const originals = new Map(before.blocks.map((block) => [block.label, block]));
  const selected = new Map(after.blocks.map((block) => [block.label, block]));
  if (
    originals.size !== before.blocks.length ||
    selected.size !== after.blocks.length ||
    before.origin !== after.origin
  )
    return false;
  const first = (fn: MachineFunction, blocks: ReadonlyMap<string, MachineBlock>) => {
    const block = fn.blocks[0];
    if (block === undefined || block.origin !== fn.origin) return null;
    return resolveEdge(block.label, blocks, 0);
  };
  const a = first(before, originals);
  const b = first(after, selected);
  if (a === null || b === null || a.label !== b.label || b.cycles > a.cycles) return false;
  const active = (block: MachineBlock) => !transparent(block) && !replaced?.has(block.label);
  const activeBefore = before.blocks.filter(active);
  const activeAfter = after.blocks.filter(active);
  const changes: EdgeChange[] = [];
  const sameWork =
    activeBefore.length === activeAfter.length &&
    activeBefore.every((block) => {
      const next = selected.get(block.label);
      if (
        next === undefined ||
        transparent(next) ||
        next.instructions.length !== block.instructions.length ||
        next.instructions.some((instruction, index) => instruction !== block.instructions[index])
      )
        return false;
      const oldEdges = placedEdges(block, originals, ramEnd);
      const newEdges = placedEdges(next, selected, ramEnd);
      if (
        oldEdges === null ||
        newEdges === null ||
        oldEdges.flag !== newEdges.flag ||
        oldEdges.edges.length !== newEdges.edges.length
      )
        return false;
      return oldEdges.edges.every(({ label, cycles }, index) => {
        const edge = newEdges.edges[index]!;
        changes.push({ from: block.label, to: label, added: edge.cycles - cycles });
        return edge.label === label;
      });
    });
  if (!sameWork) return false;
  const wait = rasterPoll(before)?.label;
  return replaced === undefined && wait !== undefined
    ? keepsDeadlines(a.label, wait, before.blocks, changes)
    : changes.every(({ added }) => added <= 0);
}

/**
 * Identify the single exact PAL line-251 poll, independent of its assigned address.
 * Callers that need a wait also confirm that the conditional edge returns to this block.
 * @param fn Actual machine body, including all its blocks.
 * @returns The unique matching poll, or undefined for every unsupported shape.
 * @example const wait = rasterPoll(placedMain);
 */
export function rasterPoll(fn: MachineFunction): MachineBlock | undefined {
  const polls = fn.blocks.filter((block) => {
    const [read, compare] = block.instructions;
    return (
      block.instructions.length === 2 &&
      read?.opcode === "lda" &&
      read.mode === "absolute" &&
      read.operand?.kind === "absolute" &&
      read.operand.value === 0xd012 &&
      (compare?.opcode === "eor" || compare?.opcode === "cmp") &&
      compare.mode === "immediate" &&
      compare.operand?.kind === "immediate" &&
      compare.operand.value === 251 &&
      block.terminator.kind === "branch" &&
      block.terminator.opcode === "bne"
    );
  });
  return polls.length === 1 ? polls[0] : undefined;
}

/**
 * Prove a second success cannot occur on the same PAL raster line.
 * From the successful exit, explore only paths that could return to the
 * poll in fewer than one line's clocks. CPU minima are conservative: DMA
 * and interrupt service can only extend a same-execution interval.
 */
function completesAfterRasterLine(fn: MachineFunction, ramEnd: number): boolean {
  const poll = rasterPoll(fn);
  if (poll === undefined) return false;
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  const gate = placedEdges(poll, blocks, ramEnd);
  if (
    gate?.flag !== "z" ||
    gate.edges[1]?.label !== poll.label ||
    gate.edges[1].cycles !== 3 ||
    gate.edges[0]?.cycles !== 2
  )
    return false;
  const least = new Map<string, number>();
  const pending = [gate.edges[0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.cycles >= PAL_RASTER_LINE_CLOCKS || next.cycles >= (least.get(next.label) ?? Infinity))
      continue;
    if (next.label === poll.label) return false;
    least.set(next.label, next.cycles);
    const block = blocks.get(next.label);
    if (block === undefined || block.terminator.kind === "unreachable") return false;
    const code = block.instructions.reduce(
      (cycles, { cost }) => cycles + cost.minCycles,
      next.cycles,
    );
    if (code >= PAL_RASTER_LINE_CLOCKS) continue;
    const outgoing = placedEdges(block, blocks, ramEnd);
    if (outgoing === null) return false;
    for (const { label, cycles } of outgoing.edges) pending.push({ label, cycles: code + cycles });
  }
  return true;
}

/**
 * Check even unreferenced empty labels: a physical continuation cannot be
 * separated from its next instruction just because the edge proof skips it.
 */
function physicalContinuationsMatch(fn: MachineFunction): boolean {
  const origins = new Map(fn.blocks.map(({ label, origin }) => [label, origin]));
  return fn.blocks.every(({ terminator }, index) => {
    const target =
      terminator.kind === "fallthrough"
        ? terminator.target
        : terminator.kind === "branch" || terminator.kind === "long-branch"
          ? terminator.fallthrough
          : undefined;
    if (target === undefined) return true;
    const next = fn.blocks[index + 1]?.origin;
    return next !== undefined && origins.get(target) === next;
  });
}

/**
 * Try a single fallthrough for the long branch immediately after raster success.
 * The out-of-line two-block arm and both exits retain their existing code;
 * every edge is repriced after placement before the optional order can win.
 * @param baseline Current, validated main in its actual placed order.
 * @param baselineBytes Executable size of that exact body.
 * @param ramEnd Last ordinary-RAM address for discarded branch reads.
 * @returns The smaller body, or the exact original on any refusal.
 */
export function tryRasterDispatchFallthrough(
  baseline: MachineFunction,
  baselineBytes: number,
  ramEnd: number,
): MachineFunction {
  const poll = rasterPoll(baseline);
  if (poll?.terminator.kind !== "branch") return baseline;
  const { fallthrough } = poll.terminator;
  const { blocks } = baseline;
  const dispatchIndex = blocks.findIndex(({ label }) => label === fallthrough);
  const dispatch = blocks[dispatchIndex];
  const branch = dispatch?.terminator;
  if (dispatch === undefined || branch?.kind !== "long-branch") return baseline;

  const traceIndex = blocks.findIndex(({ label }) => label === branch.jump.target);
  const head = blocks[traceIndex];
  const tail = blocks[traceIndex + 1];
  if (
    traceIndex <= dispatchIndex + 1 ||
    blocks[traceIndex - 1]?.terminator.kind !== "jump" ||
    head?.terminator.kind !== "long-branch" ||
    tail?.terminator.kind !== "jump" ||
    head.instructions.length === 0 ||
    tail.instructions.length === 0 ||
    head.terminator.fallthrough !== tail.label ||
    head.terminator.jump.target !== tail.terminator.target ||
    blocks.some(
      (block) =>
        block !== dispatch &&
        block !== head &&
        machineSuccessors(block).some((label) => label === head.label || label === tail.label),
    )
  )
    return baseline;

  const shortDispatch: MachineBlock = Object.freeze({
    ...dispatch,
    terminator: Object.freeze({
      kind: "branch",
      opcode: branch.opcode,
      target: branch.fallthrough,
      fallthrough: head.label,
      uses: branch.uses,
      cost: machineCost(NMOS_6510, branch.opcode, "relative"),
    }),
  });
  const candidate = placeMachineBlockOrder({
    ...baseline,
    blocks: [
      ...blocks.slice(0, dispatchIndex),
      shortDispatch,
      head,
      tail,
      ...blocks.slice(dispatchIndex + 1, traceIndex),
      ...blocks.slice(traceIndex + 2),
    ],
  });
  return candidate.kind === "complete" &&
    candidate.byteLength === baselineBytes - 3 &&
    rasterPoll(candidate.function)?.origin === poll.origin &&
    physicalContinuationsMatch(candidate.function) &&
    isTighterOrder(baseline, candidate.function, ramEnd) &&
    completesAfterRasterLine(baseline, ramEnd) &&
    completesAfterRasterLine(candidate.function, ramEnd)
    ? candidate.function
    : baseline;
}

/**
 * Try one more order for an already proved main within its final, unchanged placement envelope.
 * The original structured terminators are needed because a formerly long branch may now be short.
 * @param original Bound function from before branch placement.
 * @param baseline Placed function after all instruction and operand folding.
 * @param baselineBytes Exact byte size of the unchanged baseline body.
 * @param ramEnd Latest address admitted for the resident branch reads.
 * @returns The smaller order, or the exact baseline if any path or occurrence differs.
 * @example const main = tryDeferredTargetOrder(original, placed, bodyBytes, residentEnd);
 */
export function tryDeferredTargetOrder(
  original: MachineFunction,
  baseline: MachineFunction,
  baselineBytes: number,
  ramEnd: number,
): MachineFunction {
  if (baseline.origin === undefined || original.blocks[0]?.label === undefined) return baseline;
  const blocks = new Map(baseline.blocks.map((block) => [block.label, block]));
  const labels = new Set(original.blocks.map(({ label }) => label));
  if (
    blocks.size !== baseline.blocks.length ||
    labels.size !== original.blocks.length ||
    baseline.blocks.some((block) => !labels.has(block.label) && !transparent(block))
  )
    return baseline;
  const joined = original.blocks.map((block) => {
    const final = blocks.get(block.label);
    return final === undefined ? null : { ...block, instructions: final.instructions };
  });
  if (joined.some((block) => block === null)) return baseline;
  const repaired = repairMachineBranches(
    { ...original, blocks: joined.filter((block) => block !== null) },
    baseline.origin,
    "newest",
  );
  return repaired.kind === "complete" &&
    repaired.byteLength < baselineBytes &&
    isTighterOrder(baseline, repaired.function, ramEnd) &&
    completesAfterRasterLine(baseline, ramEnd) &&
    completesAfterRasterLine(repaired.function, ramEnd)
    ? repaired.function
    : baseline;
}

/** VIC-II shared sprite color followed by the four individual sprite colors. */
const SPRITE_PALETTE = [0xd025, 0xd027, 0xd028, 0xd029, 0xd02a] as const;

/** Match a direct, single volatile write to the specified palette register. */
function isPaletteStore(instruction: MachineInstruction, address: number): boolean {
  const [effect] = instruction.memory;
  return (
    instruction.opcode === "sta" &&
    instruction.mode === "absolute" &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === address &&
    instruction.cost.bytes === 3 &&
    instruction.cost.minCycles === 4 &&
    instruction.cost.maxCycles === 4 &&
    instruction.memory.length === 1 &&
    effect?.kind === "write" &&
    effect.address.kind === "absolute" &&
    effect.address.value === address &&
    effect.volatile &&
    effect.width === 1 &&
    effect.order === 0
  );
}

/** Bind one whole incumbent arm to its exact, ordered source writes. */
function paletteArm(fn: MachineFunction, block: MachineBlock, color: number) {
  const [first, shared, second, ...individual] = block.instructions;
  const isLoad = (instruction: MachineInstruction | undefined, value: number) =>
    instruction?.opcode === "lda" &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value &&
    instruction.memory.length === 0 &&
    instruction.cost.bytes === 2 &&
    instruction.cost.minCycles === 2 &&
    instruction.cost.maxCycles === 2;
  if (!first || !shared || !second || !isLoad(first, color) || !isLoad(second, color ^ 3)) return;
  const stores = [shared, ...individual];
  if (
    stores.length !== SPRITE_PALETTE.length ||
    !stores.every((store, index) => isPaletteStore(store, SPRITE_PALETTE[index]!))
  )
    return;

  const owners = fn.observerBlocks?.filter(([, labels]) => labels.includes(block.label));
  const source = owners?.length === 1 ? owners[0]?.[0] : undefined;
  if (
    source?.id !== block.label ||
    source.terminator.kind !== "jump" ||
    source.operations.some(
      ({ kind }) => kind !== "constant" && kind !== "convert" && kind !== "memory-write",
    )
  )
    return;
  const writes = source.operations.filter((operation) => operation.kind === "memory-write");
  const literal = literalResolver(valueDefinitions([source]));
  if (
    writes.length !== stores.length ||
    !writes.every(
      (write, index) =>
        write.width === 1 &&
        write.volatile &&
        literal(write.address) === BigInt(SPRITE_PALETTE[index]!) &&
        literal(write.value) === BigInt(index === 0 ? color : color ^ 3),
    )
  )
    return;
  const origins = stores.map((store, index) => {
    const [origin] = store.observerOrigins ?? [];
    const load = index === 0 ? first : index === 1 ? second : undefined;
    const setup = load?.observerOrigins?.[0];
    return store.observerOrigins?.length === 1 &&
      origin?.kind === "raw" &&
      origin.recipe === "raw-fixed" &&
      origin.operation === writes[index] &&
      origin.position === Number(load !== undefined) &&
      origin.length === (load === undefined ? 1 : 2) &&
      origin.byte === 0 &&
      (load === undefined ||
        (load.observerOrigins?.length === 1 &&
          setup?.kind === "raw" &&
          setup.recipe === "raw-fixed" &&
          setup.position === 0 &&
          setup.length === 2 &&
          setup.byte === null &&
          setup.operation === origin.operation))
      ? origin
      : null;
  });
  if (origins.some((origin) => origin === null)) return;
  return {
    first,
    second,
    stores,
    origins: origins.filter((origin) => origin !== null),
    join: source.terminator.target,
  };
}

/**
 * Read the two source locations retained on one shared palette store.
 * @param instruction Selected placed instruction with original source associations.
 * @returns Exactly two source spans on an admitted shared store, or undefined.
 */
export function sharedPaletteSourceSpans(
  instruction: MachineInstruction,
): readonly [SourceSpan, SourceSpan] | undefined {
  const [left, right] = instruction.observerOrigins ?? [];
  if (
    instruction.observerOrigins?.length !== 2 ||
    left?.kind !== "raw" ||
    right?.kind !== "raw" ||
    left.recipe !== "raw-fixed" ||
    right.recipe !== "raw-fixed" ||
    left.operation.kind !== "memory-write" ||
    right.operation.kind !== "memory-write" ||
    left.operation === right.operation ||
    !SPRITE_PALETTE.some((address) => isPaletteStore(instruction, address))
  )
    return;
  return [left.operation.span, right.operation.span];
}

/**
 * Share the two complementary palette arms of the admitted PAL sprite loop.
 * Other instructions retain their identities. Reprice every other edge after
 * re-placement, and compare the changed paths to the actual incumbent arms.
 * @param baseline The accepted raster-dispatch layout, with original source associations.
 * @param baselineBytes Exact incumbent executable bytes for this function.
 * @param ramEnd Last ordinary-RAM address for discarded branch reads.
 * @returns The proved smaller layout, or the exact incumbent on refusal.
 */
export function trySharedPaletteJoin(
  baseline: MachineFunction,
  baselineBytes: number,
  ramEnd: number,
): MachineFunction {
  const { blocks } = baseline;
  const byLabel = new Map(blocks.map((block) => [block.label, block] as const));
  for (const [index, condition] of blocks.entries()) {
    const term = condition.terminator;
    if (term.kind !== "branch" || term.opcode !== "bne") continue;
    const defaultArm = blocks[index + 1];
    const join = blocks[index + 2];
    const swappedArm = byLabel.get(term.target);
    if (
      !defaultArm ||
      !join ||
      !swappedArm ||
      term.fallthrough !== defaultArm.label ||
      swappedArm === defaultArm ||
      defaultArm.terminator.kind !== "fallthrough" ||
      defaultArm.terminator.target !== join.label ||
      swappedArm.terminator.kind !== "jump" ||
      swappedArm.terminator.target !== join.label ||
      blocks.some(
        (block) =>
          block !== condition &&
          machineSuccessors(block).some(
            (label) => label === defaultArm.label || label === swappedArm.label,
          ),
      )
    )
      continue;

    const normal = paletteArm(baseline, defaultArm, 1);
    const swapped = paletteArm(baseline, swappedArm, 2);
    if (!normal || !swapped || normal.join !== join.label || swapped.join !== join.label) continue;
    const sourceCondition = baseline.observerBlocks?.find(
      ([source]) => source.id === condition.label,
    )?.[0].terminator;
    if (
      sourceCondition?.kind !== "branch" ||
      sourceCondition.whenFalse !== defaultArm.label ||
      sourceCondition.whenTrue !== swappedArm.label
    )
      continue;
    const swappedNext = blocks[blocks.indexOf(swappedArm) + 1];
    const sharedLabel = `${defaultArm.label}.fallthrough.palette`;
    if (!swappedNext || byLabel.has(sharedLabel)) return baseline;
    const sharedStores = normal.stores.map((store, ordinal) =>
      Object.freeze({
        ...store,
        observerOrigins: Object.freeze([normal.origins[ordinal]!, swapped.origins[ordinal]!]),
      }),
    );
    if (!sharedStores.every(sharedPaletteSourceSpans)) return baseline;

    // Both arms start with their original immediate. On the deferred arm the
    // nonzero load makes BNE unconditional, with the old JMP's three clocks.
    // EOR replaces the second two-cycle load and yields the same A, N and Z.
    const shared: MachineBlock = Object.freeze({
      label: sharedLabel,
      instructions: Object.freeze([
        sharedStores[0]!,
        machineInstruction(
          NMOS_6510,
          "eor",
          "immediate",
          Object.freeze({ kind: "immediate", value: 3 }),
          [],
          normal.second.source,
        ),
        ...sharedStores.slice(1),
      ]),
      terminator: defaultArm.terminator,
    });
    const placed = placeMachineBlockOrder({
      ...baseline,
      blocks: blocks.flatMap((block): readonly MachineBlock[] => {
        if (block === defaultArm)
          return [
            Object.freeze({
              ...defaultArm,
              instructions: Object.freeze([normal.first]),
              terminator: Object.freeze({ kind: "fallthrough", target: sharedLabel }),
            }),
            shared,
          ];
        if (block !== swappedArm) return [block];
        return [
          Object.freeze({
            ...swappedArm,
            instructions: Object.freeze([swapped.first]),
            terminator: Object.freeze({
              kind: "branch",
              opcode: "bne",
              target: sharedLabel,
              fallthrough: swappedNext.label,
              uses: term.uses,
              cost: machineCost(NMOS_6510, "bne", "relative"),
            }),
          }),
        ];
      }),
    });
    if (placed.kind !== "complete" || placed.byteLength !== baselineBytes - 18) return baseline;
    const origins = new Map(placed.function.blocks.map(({ label, origin }) => [label, origin]));
    const swappedAt = origins.get(swappedArm.label);
    const sharedAt = origins.get(sharedLabel);
    const replaced = new Set([defaultArm.label, swappedArm.label, sharedLabel]);
    return swappedAt !== undefined &&
      sharedAt !== undefined &&
      takenCycles(swappedAt + swapped.first.cost.bytes, sharedAt, ramEnd) === 3 &&
      rasterPoll(placed.function)?.origin === rasterPoll(baseline)?.origin &&
      physicalContinuationsMatch(baseline) &&
      physicalContinuationsMatch(placed.function) &&
      isTighterOrder(baseline, placed.function, ramEnd, replaced) &&
      completesAfterRasterLine(baseline, ramEnd) &&
      completesAfterRasterLine(placed.function, ramEnd)
      ? placed.function
      : baseline;
  }
  return baseline;
}

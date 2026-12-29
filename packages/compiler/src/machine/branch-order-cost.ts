import { NMOS_6510 } from "../target/nmos6510.js";
import { INVERSE_BRANCH, placeInOrder, repairMachineBranches } from "./block-layout.js";
import { machineCost } from "./lower-control.js";
import type {
  BranchRepairResult,
  MachineBlock,
  MachineFunction,
  MachineInstruction,
} from "./machine-types.js";
import { READ_OPCODES, instructionAccessEnvelope } from "./nmos6510-access.js";

interface EdgeCost {
  readonly label: string;
  readonly cycles: number;
}

/** A body after placement, with its exact size. */
type PlacedBody = Extract<BranchRepairResult, { readonly kind: "complete" }>;

const PAL_RASTER_LINE_CLOCKS = 63;

/** Whether control can leave a block at its end into the block placed behind it. */
function continues({ terminator }: MachineBlock): boolean {
  return ["branch", "long-branch", "fallthrough"].includes(terminator.kind);
}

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

/** One control transfer that both orders make. */
export interface EdgeChange {
  readonly from: string;
  readonly to: string;
  /** Clocks in the old order. */
  readonly clocks: number;
  /** Clocks the new order adds to them. */
  readonly added: number;
}

/**
 * Add up clocks along the slowest route to each boundary.
 * @returns The largest sum on any route, or undefined when a loop on the way keeps raising it.
 */
function latestArrivals(
  start: string,
  changes: readonly EdgeChange[],
  clocksOf: (change: EdgeChange) => number,
): ReadonlyMap<string, number> | undefined {
  const latest = new Map([[start, 0]]);
  for (let round = 0; round <= changes.length; round += 1) {
    let settled = true;
    for (const change of changes) {
      const arrival = (latest.get(change.from) ?? -Infinity) + clocksOf(change);
      if (arrival <= (latest.get(change.to) ?? -Infinity)) continue;
      latest.set(change.to, arrival);
      settled = false;
    }
    if (settled) return latest;
  }
  return undefined;
}

/**
 * Whether no route from `start` reaches one of `goals` later than before.
 * Both orders run the same blocks along the same edges, so the added clocks are
 * exact even when a total is unknown. A loop on the way must be at least as fast as before.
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
  const added = latestArrivals(start, changes, (change) => change.added);
  return added !== undefined && goals.every((goal) => (added.get(goal) ?? 0) <= 0);
}

/**
 * Whether the longest route from `start` to each of `goals` is no longer than before.
 * A single route may take longer, as long as another one was at least that long already. Code with
 * a loop on the way has no longest route here, so then the answer is no.
 * @param start Boundary at which the clock count starts at zero.
 * @param goals Boundaries whose latest arrival must not move.
 * @param changes Paired old/new route edges.
 * @returns False when an arrival can be later than the latest one before, or is not bounded.
 * @example longestInTime("wait", ["write"], changes)
 */
export function longestInTime(
  start: string,
  goals: readonly string[],
  changes: readonly EdgeChange[],
): boolean {
  const before = latestArrivals(start, changes, ({ clocks }) => clocks);
  const after = latestArrivals(start, changes, ({ clocks, added }) => clocks + added);
  if (before === undefined || after === undefined) return false;
  return goals.every((goal) => (after.get(goal) ?? 0) <= (before.get(goal) ?? 0));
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
 * new order keeps every deadline.
 */
function isTighterOrder(before: MachineFunction, after: MachineFunction, ramEnd: number): boolean {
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
  const active = (block: MachineBlock) => !transparent(block);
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
        const added = edge.cycles - cycles;
        changes.push({ from: block.label, to: label, clocks: cycles, added });
        return edge.label === label;
      });
    });
  if (!sameWork) return false;
  const wait = rasterPoll(before)?.label;
  return wait !== undefined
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
 * @param fn Placed body that holds the poll.
 * @param ramEnd Last ordinary-RAM address for discarded branch reads.
 * @returns False without such a poll, or when a route back to it can be shorter than a line.
 * @example completesAfterRasterLine(placedMain, profile.packager.residentEnd)
 */
export function completesAfterRasterLine(fn: MachineFunction, ramEnd: number): boolean {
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

/** A far branch in its short form: to the far target, or past that target when it comes next. */
function shortForm(block: MachineBlock, past = false): MachineBlock {
  const end = block.terminator;
  if (end.kind !== "long-branch") return block;
  const [near, far] = [end.fallthrough, end.jump.target];
  return Object.freeze({
    ...block,
    terminator: Object.freeze({
      kind: "branch",
      opcode: past ? end.opcode : INVERSE_BRANCH[end.opcode]!,
      target: past ? near : far,
      fallthrough: past ? far : near,
      uses: end.uses,
      cost: machineCost(NMOS_6510, end.opcode, "relative"),
    }),
  });
}

/**
 * Give far branch targets the place right behind their branch.
 *
 * A target out of reach costs a branch around a JMP: five bytes, and five clocks on the way to it.
 * Where no other code falls into that target, the target and what it falls into can stand behind
 * the branch instead. Two bytes are then enough, and the way to the target costs two clocks. What
 * stood there is reached by the branch itself, which costs the three clocks it cost before. Any
 * other branch gets the form it needs in the new order.
 *
 * The step changes no instruction and no edge, only the order. Other branches may cross a page
 * they did not cross before, so the caller still has to judge the times.
 * @param placed Placed body with its exact origins.
 * @returns A shorter placement of the same blocks, or the same one.
 * @example const main = followFarBranches(repairMachineBranches(fn, origin));
 */
export function followFarBranches(placed: PlacedBody): PlacedBody {
  const { function: fn, byteLength } = placed;
  const { blocks } = fn;
  for (const [index, { label: from, terminator: branch }] of blocks.entries()) {
    if (branch.kind !== "long-branch") continue;
    // Empty labels in front of the target share its address and move with it.
    let start = blocks.findIndex(({ label }) => label === branch.jump.target);
    while (
      start > 0 &&
      blocks[start - 1]!.instructions.length === 0 &&
      continues(blocks[start - 1]!)
    )
      start -= 1;
    const end = blocks.findIndex((other, at) => at >= start && !continues(other)) + 1;
    const last = blocks[end - 1]?.terminator;
    if (
      start <= 0 ||
      last === undefined ||
      (index >= start && index < end) ||
      (last.kind === "jump" && last.continuation === true)
    )
      continue;
    const moved = blocks.slice(start, end).map((block) => shortForm(block));
    const order = blocks.flatMap((block, at) =>
      at === index
        ? [shortForm(block, true), ...moved]
        : at >= start && at < end
          ? []
          : [shortForm(block)],
    );
    const next = placeInOrder({ ...fn, blocks: order }, fn.origin!);
    if (
      next.kind === "complete" &&
      next.byteLength < byteLength &&
      // A target too long to jump past would only move the detour to the other way out.
      next.function.blocks.find(({ label }) => label === from)!.terminator.kind === "branch" &&
      physicalContinuationsMatch(next.function)
    )
      return followFarBranches(next);
  }
  return placed;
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

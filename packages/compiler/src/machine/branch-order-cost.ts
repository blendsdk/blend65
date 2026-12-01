import { NMOS_6510 } from "../target/nmos6510.js";
import { placeMachineBlockOrder, repairMachineBranches } from "./block-layout.js";
import { machineCost, machineSuccessors } from "./lower-control.js";
import type { MachineBlock, MachineFunction } from "./machine-types.js";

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

/** Check equality of incoming work, instructions, effective edges and edge-cycle upper bounds. */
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
  const activeBefore = before.blocks.filter((block) => !transparent(block));
  const activeAfter = after.blocks.filter((block) => !transparent(block));
  return (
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
      return (
        oldEdges !== null &&
        newEdges !== null &&
        oldEdges.flag === newEdges.flag &&
        oldEdges.edges.length === newEdges.edges.length &&
        oldEdges.edges.every(
          (edge, index) =>
            edge.label === newEdges.edges[index]!.label &&
            edge.cycles >= newEdges.edges[index]!.cycles,
        )
      );
    })
  );
}

/** Identify the single exact PAL line-251 wait, independent of its assigned address. */
function rasterPoll(fn: MachineFunction): MachineBlock | undefined {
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

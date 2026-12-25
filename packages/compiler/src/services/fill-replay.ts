import { passesThrough, UNKNOWN_FILL_STATE } from "../machine/lower-constant-fill.js";
import type { FillState } from "../machine/lower-constant-fill.js";
import { byteWindowStateMask, machineSuccessors } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { SemanticBlock } from "../semantic/operations.js";
import { placedEdges } from "./entry-cycle-edges.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";

/** One byte a fill wrote, in execution order. */
export interface FillWrite {
  readonly instruction: MachineInstruction;
  readonly address: number;
  readonly value: number;
  /**
   * How the instruction names its destination: a bound compiler home in zero
   * page, a pointer, a label, or something else.
   */
  readonly via: "home" | "pointer" | `label:${string}` | "other";
}

/** Everything one fill did, replayed from its placed code. */
export interface FillReplay {
  /** Source loop header the fill's code was emitted for. */
  readonly header: SemanticBlock;
  readonly writes: readonly FillWrite[];
  /** Addresses of the discarded reads its indexed stores perform before writing. */
  readonly discardedReads: readonly number[];
  /** State it leaves for the code after it. */
  readonly exit: FillState;
  /** Registers and flags its instructions change, as a byte-window state mask. */
  readonly changed: number;
  /** Every label it ran, in order of first visit. */
  readonly visited: readonly string[];
  /** The last block it ran, whose transfer reaches the continuation. */
  readonly last: string;
  /** First label emitted for another source block, where ordinary code resumes. */
  readonly continuation: string;
  /**
   * Cycles from the start up to the continuation, every transfer included;
   * undefined when a block is not placed or an instruction has no single cost.
   */
  readonly cycles: number | undefined;
  /** Instructions and transfers it ran. */
  readonly steps: number;
}

/** The source block each placed label of `fn` was emitted for. */
export function sourceOwners(fn: MachineFunction): ReadonlyMap<string, SemanticBlock> {
  const owners = new Map<string, SemanticBlock>();
  for (const [block, labels] of fn.observerBlocks ?? [])
    for (const label of labels) owners.set(label, block);
  return owners;
}

/** Where one lowered fill begins in its function's placed blocks. */
export interface FillStart {
  readonly header: SemanticBlock;
  /** The loop header's first label. */
  readonly head: string;
  /**
   * The head, the empty blocks after it and the fill's first block with code.
   * Branch layout may lead an edge to any of them instead of the head.
   */
  readonly entries: readonly string[];
}

/**
 * Where each fill `fn` lowered begins, by every label it can be entered at.
 * @param fn A placed function.
 * @returns Each fill entry label mapped to its fill.
 * @example const entries = fillEntries(fn);
 */
export function fillEntries(fn: MachineFunction): ReadonlyMap<string, FillStart> {
  const blocks = new Map(fn.blocks.map((block) => [block.label, block] as const));
  const mapping = new Map(fn.observerBlocks ?? []);
  const owners = sourceOwners(fn);
  const result = new Map<string, FillStart>();
  for (const { loop } of fn.constantFills ?? []) {
    const head = mapping.get(loop.header)?.[0];
    if (head === undefined || !blocks.has(head)) continue;
    // The empty blocks the loop header owns, up to the first that runs code.
    const path = passesThrough(blocks, head, (label) => {
      const block = blocks.get(label);
      return (
        owners.get(label) !== loop.header ||
        block === undefined ||
        block.instructions.length > 0 ||
        (block.terminator.kind !== "fallthrough" && block.terminator.kind !== "jump")
      );
    });
    const entries = path === undefined ? [head] : [...path.passed, path.end];
    const entry = Object.freeze({ header: loop.header, head, entries: Object.freeze(entries) });
    for (const label of entries) result.set(label, entry);
  }
  return result;
}

/** Final address a label operand names, including its offset, or undefined. */
function labelAddress(
  operand: MachineInstruction["operand"],
  labels: ReadonlyMap<string, number>,
): number | undefined {
  if (
    operand?.kind !== "label" ||
    operand.transform !== undefined ||
    operand.addressTransform !== undefined
  )
    return undefined;
  const base = labels.get(operand.label);
  return base === undefined ? undefined : base + (operand.offset ?? 0);
}

/** Machine state while replaying, with the zero-page bytes the fill itself wrote. */
interface ReplayMachine {
  a: number | undefined;
  x: number | undefined;
  y: number | undefined;
  zero: boolean | undefined;
  /** Zero-page bytes the fill wrote, the only memory it may read back. */
  readonly page: Map<number, number>;
}

/** Address a store writes in this state, or undefined when it is not exactly known. */
function storeAddress(
  instruction: MachineInstruction,
  machine: ReplayMachine,
  labels: ReadonlyMap<string, number>,
): number | undefined {
  const operand = instruction.operand;
  const base =
    operand?.kind === "absolute"
      ? operand.value
      : operand?.kind === "label" && operand.addressByte === undefined
        ? labelAddress(operand, labels)
        : undefined;
  if (base === undefined) return undefined;
  switch (instruction.mode) {
    case "absolute":
      return base;
    case "zero-page":
      return base <= 0xff ? base : undefined;
    case "absolute-y":
      return machine.y === undefined || base + machine.y > 0xffff ? undefined : base + machine.y;
    case "indirect-indexed-y": {
      const low = machine.page.get(base);
      const high = machine.page.get((base + 1) & 0xff);
      if (base > 0xff || low === undefined || high === undefined || machine.y === undefined)
        return undefined;
      const pointer = low | (high << 8);
      return pointer + machine.y > 0xffff ? undefined : pointer + machine.y;
    }
    default:
      return undefined;
  }
}

/** How a store instruction names its destination. */
function destination(instruction: MachineInstruction): FillWrite["via"] {
  const operand = instruction.operand;
  if (instruction.mode === "zero-page" && operand?.kind === "absolute") return "home";
  if (instruction.mode === "indirect-indexed-y") return "pointer";
  return operand?.kind === "label" ? `label:${operand.label}` : "other";
}

/**
 * Run one instruction a fill emits, exactly. Any other instruction, and any
 * value the fill did not set itself, ends the replay.
 * @returns Whether the instruction was modelled.
 */
function step(
  instruction: MachineInstruction,
  machine: ReplayMachine,
  writes: FillWrite[],
  reads: number[],
  labels: ReadonlyMap<string, number>,
): boolean {
  const set = (register: "a" | "x" | "y", value: number | undefined) => {
    machine[register] = value;
    machine.zero = value === undefined ? undefined : value === 0;
  };
  const { opcode, mode } = instruction;
  if (mode === "immediate" && (opcode === "lda" || opcode === "ldx" || opcode === "ldy")) {
    const { operand } = instruction;
    const address = operand?.kind === "label" ? labelAddress(operand, labels) : undefined;
    const value =
      operand?.kind === "immediate"
        ? operand.value & 0xff
        : address === undefined || operand?.kind !== "label" || operand.addressByte === undefined
          ? undefined
          : operand.addressByte === "low"
            ? address & 0xff
            : (address >> 8) & 0xff;
    if (value === undefined) return false;
    set(opcode === "lda" ? "a" : opcode === "ldx" ? "x" : "y", value);
    return true;
  }
  // The register moves and counts a fill emits: TYA, INY and DEX.
  const moves: Readonly<Record<string, readonly ["a" | "x" | "y", number | undefined]>> = {
    tya: ["a", machine.y],
    iny: ["y", machine.y === undefined ? undefined : (machine.y + 1) & 0xff],
    dex: ["x", machine.x === undefined ? undefined : (machine.x - 1) & 0xff],
  };
  const move = mode === "implied" ? moves[opcode] : undefined;
  if (mode === "implied") {
    if (move?.[1] === undefined) return false;
    set(move[0], move[1]);
    return true;
  }
  const address = storeAddress(instruction, machine, labels);
  if (opcode === "sta") {
    if (address === undefined || machine.a === undefined) return false;
    if (mode === "absolute-y" || mode === "indirect-indexed-y") {
      // The NMOS indexed store first reads the base's page with the index
      // added to the low byte only, which differs on a page crossing.
      const base = address - machine.y!;
      reads.push((base & 0xff00) | ((base + machine.y!) & 0xff));
    }
    if (address <= 0xff) machine.page.set(address, machine.a);
    writes.push({ instruction, address, value: machine.a, via: destination(instruction) });
    return true;
  }
  if (opcode === "inc" && mode === "zero-page") {
    const old = address === undefined ? undefined : machine.page.get(address);
    if (address === undefined || old === undefined) return false;
    const value = (old + 1) & 0xff;
    machine.page.set(address, value);
    machine.zero = value === 0;
    writes.push({ instruction, address, value, via: destination(instruction) });
    return true;
  }
  return false;
}

/**
 * Replay one fill from its placed code, starting at `start` in `entry`.
 *
 * A fill decides every branch from values it loads itself, or from values a
 * fill before it left, so the replay takes exactly the transfers the
 * processor takes. It runs until control reaches a label emitted for another
 * source block. Cycles price each transfer from its placed addresses, page
 * crossings included.
 * @param fn The function that runs the fill.
 * @param start A label the fill's code was emitted for.
 * @param labels Final origin of every data label the fill names.
 * @param entry State at the start.
 * @param placed Every placed block of the program by label, to price transfers.
 * @returns The replay, or why it does not close: code it does not model, a
 * value it did not set, a transfer out of its function or too many steps.
 * @example const replay = replayFill(fn, head, labels, UNKNOWN_FILL_STATE, placed);
 */
export function replayFill(
  fn: MachineFunction,
  start: string,
  labels: ReadonlyMap<string, number>,
  entry: FillState,
  placed?: ReadonlyMap<string, MachineBlock>,
): FillReplay | string {
  const owners = sourceOwners(fn);
  const header = owners.get(start);
  const record = (fn.constantFills ?? []).find(({ loop }) => loop.header === header);
  const unmodelled = "A fill runs code its proof does not model";
  if (header === undefined || record === undefined) return unmodelled;
  const blocks = new Map(fn.blocks.map((block) => [block.label, block] as const));
  const machine: ReplayMachine = { ...entry, page: new Map() };
  const writes: FillWrite[] = [];
  const reads: number[] = [];
  const visited = new Set<string>();
  const limit = 16 * record.byteCount + 256;
  let changed = 0;
  let steps = 0;
  let cycles: number | undefined = 0;
  let label = start;
  let last = start;
  for (;;) {
    const owner = owners.get(label);
    if (owner !== undefined && owner !== header) break;
    const block = blocks.get(label);
    if (block === undefined) return "A fill leaves its function";
    visited.add(label);
    for (const instruction of block.instructions) {
      steps += 1;
      if (steps > limit || !step(instruction, machine, writes, reads, labels)) return unmodelled;
      changed |= byteWindowStateMask(instruction.defines);
      const { minCycles, maxCycles } = instruction.cost;
      cycles = sum(cycles, minCycles === maxCycles ? minCycles : undefined);
    }
    steps += 1;
    const end = block.terminator;
    let target: string;
    if (end.kind === "fallthrough" || end.kind === "jump") target = end.target;
    else if (
      end.kind === "branch" &&
      (end.opcode === "bne" || end.opcode === "beq") &&
      machine.zero !== undefined
    )
      target = (end.opcode === "bne") !== machine.zero ? end.target : end.fallthrough;
    else return unmodelled;
    const edge =
      placed === undefined
        ? undefined
        : placedEdges(block, placed)?.find((candidate) => candidate.target === target);
    cycles = sum(cycles, edge?.clocks);
    last = label;
    label = target;
  }
  return Object.freeze({
    header,
    writes,
    discardedReads: reads,
    exit: Object.freeze({ a: machine.a, x: machine.x, y: machine.y, zero: machine.zero }),
    changed,
    visited: [...visited],
    last,
    continuation: label,
    cycles,
    steps,
  });
}

/**
 * Which labels control can reach other than through a block of the program:
 * function entries and labels an instruction names. Built once per program.
 */
export interface EntryGraph {
  /**
   * Whether control reaches `label` only from `inside`. An empty block that
   * only passes control on counts as inside when nothing outside reaches it:
   * branch layout may leave such a block behind.
   */
  reachedOnlyFrom(label: string, inside: ReadonlySet<string>): boolean;
  /** Whether every label of a region other than `starts` is reached only from the region. */
  enteredOnlyAt(region: ReadonlySet<string>, starts: readonly string[]): boolean;
}

/**
 * Index how control can enter every placed label of a program.
 * @param program A placed program.
 * @param charge Debits the caller's work budget; false refuses.
 * @returns The program's entry graph, or null when work ran out.
 * @example const graph = entryGraph(program)!;
 */
export function entryGraph(
  program: Pick<MachineProgram, "startup" | "functions">,
  charge: (amount: number) => boolean = () => true,
): EntryGraph | null {
  const functions = [program.startup, ...program.functions];
  const blocks = new Map<string, MachineBlock>();
  const entries = new Set<string>();
  const predecessors = new Map<string, string[]>();
  for (const fn of functions) {
    if (!charge(1 + fn.blocks.length)) return null;
    if (fn.blocks[0] !== undefined) entries.add(fn.blocks[0].label);
    for (const block of fn.blocks) {
      blocks.set(block.label, block);
      for (const target of machineSuccessors(block))
        predecessors.set(target, [...(predecessors.get(target) ?? []), block.label]);
      for (const { operand } of block.instructions)
        if (operand?.kind === "label") entries.add(operand.label);
    }
  }
  const reachedOnlyFrom = (label: string, inside: ReadonlySet<string>): boolean => {
    const checked = new Set<string>();
    const pending = [label];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (entries.has(current)) return false;
      for (const from of predecessors.get(current) ?? []) {
        if (inside.has(from) || checked.has(from)) continue;
        const block = blocks.get(from);
        if (
          block === undefined ||
          block.instructions.length > 0 ||
          (block.terminator.kind !== "fallthrough" && block.terminator.kind !== "jump")
        )
          return false;
        checked.add(from);
        pending.push(from);
      }
    }
    return true;
  };
  return Object.freeze({
    reachedOnlyFrom,
    enteredOnlyAt: (region: ReadonlySet<string>, starts: readonly string[]) =>
      [...region].every((label) => starts.includes(label) || reachedOnlyFrom(label, region)),
  });
}

/** Fills that run one after the other, the later relying on what the earlier left. */
export interface FillChain {
  readonly fn: MachineFunction;
  /** Labels the chain may be entered at: its first fill's entries. */
  readonly entries: readonly string[];
  /** Replays in order, each but the first started from its predecessor's exit state. */
  readonly fills: readonly FillReplay[];
  /** Every label the chain ran or passed. */
  readonly labels: ReadonlySet<string>;
  /** Cycles of the whole chain, undefined when one fill or gap has none. */
  readonly cycles: number | undefined;
  /** The fill whose replay did not close and why, if one did not. */
  readonly refused?: { readonly header: SemanticBlock; readonly detail: string };
}

/**
 * Replay the fills that start at one fill's entry, following each fill into
 * a later one that it leads directly into. With `graph`, a later fill joins
 * only when the blocks up to it are reached from nowhere but the chain, so
 * its start state holds on every path; without it, the chain follows the one
 * path the processor takes from `start`.
 * @param fn The function that runs the fills.
 * @param start Entry of the first fill.
 * @param labels Final origin of every data label the fills name.
 * @param placed Every placed block by label, to price transfers.
 * @param graph The program's entry graph.
 * @param charge Debits the caller's work budget; false refuses.
 * @returns The chain, or null when work ran out.
 * @example const chain = replayChain(fn, fillEntries(fn).get(head)!, labels, placed);
 */
export function replayChain(
  fn: MachineFunction,
  start: FillStart,
  labels: ReadonlyMap<string, number>,
  placed?: ReadonlyMap<string, MachineBlock>,
  graph?: EntryGraph,
  charge: (amount: number) => boolean = () => true,
): FillChain | null {
  const entries = fillEntries(fn);
  const blocks = new Map(fn.blocks.map((block) => [block.label, block] as const));
  const fills: FillReplay[] = [];
  const inside = new Set<string>();
  const chain = (cycles: number | undefined, refused?: FillChain["refused"]): FillChain => ({
    fn,
    entries: start.entries,
    fills,
    labels: inside,
    cycles,
    ...(refused === undefined ? {} : { refused }),
  });
  let fill = start;
  let replay = replayFill(fn, start.head, labels, UNKNOWN_FILL_STATE, placed);
  let cycles: number | undefined = 0;
  for (;;) {
    if (typeof replay === "string")
      return chain(undefined, { header: fill.header, detail: replay });
    if (!charge(replay.steps)) return null;
    fills.push(replay);
    for (const visited of replay.visited) inside.add(visited);
    cycles = sum(cycles, replay.cycles);
    const gap = passesThrough(blocks, replay.continuation, (next) => entries.has(next));
    if (gap === undefined || inside.has(gap.end)) break;
    // The later fill's own blocks may lead back to its start, as a run's branch does.
    const next = replayFill(fn, gap.end, labels, replay.exit, placed);
    const allowed = new Set([
      ...inside,
      ...gap.passed,
      ...(typeof next === "string" ? [] : next.visited),
    ]);
    if (
      graph !== undefined &&
      ![...gap.passed, gap.end].every((label) => graph.reachedOnlyFrom(label, allowed))
    )
      break;
    for (const passed of gap.passed) {
      inside.add(passed);
      const edge = placed === undefined ? undefined : placedEdges(blocks.get(passed)!, placed);
      cycles = sum(cycles, edge?.length === 1 ? edge[0]!.clocks : undefined);
    }
    fill = entries.get(gap.end)!;
    replay = next;
  }
  return chain(cycles);
}

/** Add two cycle counts, either of which may be unknown. */
function sum(left: number | undefined, right: number | undefined): number | undefined {
  return left === undefined || right === undefined ? undefined : left + right;
}

/**
 * Replay every fill of a program, chained. A fill that another fill leads
 * directly into starts no chain of its own unless that chain stops before it.
 * @param program A placed program.
 * @param labels Final origin of every data label the fills name.
 * @param graph The program's entry graph.
 * @param placed Every placed block by label, to price transfers.
 * @param charge Debits the caller's work budget; false refuses.
 * @returns Every chain, each fill in exactly one, or null when work ran out.
 * @example const chains = fillChains(program, labels, entryGraph(program)!);
 */
export function fillChains(
  program: Pick<MachineProgram, "functions">,
  labels: ReadonlyMap<string, number>,
  graph: EntryGraph,
  placed?: ReadonlyMap<string, MachineBlock>,
  charge: (amount: number) => boolean = () => true,
): readonly FillChain[] | null {
  const chains: FillChain[] = [];
  for (const fn of program.functions) {
    const entries = fillEntries(fn);
    const heads = [...new Set(entries.values())];
    if (heads.length === 0) continue;
    const blocks = new Map(fn.blocks.map((block) => [block.label, block] as const));
    const mapping = new Map(fn.observerBlocks ?? []);
    // A fill another fill's exit leads straight into is tried after the others.
    const followers = new Set(
      (fn.constantFills ?? []).flatMap(({ loop }) => {
        const exit = mapping.get(loop.exit)?.[0];
        const gap =
          exit === undefined ? undefined : passesThrough(blocks, exit, (l) => entries.has(l));
        return gap === undefined ? [] : [entries.get(gap.end)!];
      }),
    );
    const consumed = new Set<SemanticBlock>();
    for (const entry of [
      ...heads.filter((h) => !followers.has(h)),
      ...heads.filter((h) => followers.has(h)),
    ]) {
      if (consumed.has(entry.header)) continue;
      const chain = replayChain(fn, entry, labels, placed, graph, charge);
      if (chain === null) return null;
      for (const { header } of chain.fills) consumed.add(header);
      if (chain.refused !== undefined) consumed.add(chain.refused.header);
      chains.push(chain);
    }
  }
  return chains;
}

/**
 * The exact addresses each fill store of the program can write.
 *
 * A store's range comes from replaying its chain, so it holds for every run
 * only when the chain can be entered nowhere but at its first fill's start,
 * whose replay assumed nothing about the state it starts in. Every store of
 * a chain that does not close, or whose replay is refused, stays unbounded
 * for whoever asks.
 * @param program Final placed program.
 * @param charge Debits the caller's work budget; false refuses.
 * @returns Each bounded fill store's written bytes, or null when work ran out.
 * @example const ranges = fillWriteRanges(program, charge);
 */
export function fillWriteRanges(
  program: MachineProgram,
  charge: (amount: number) => boolean,
): ReadonlyMap<MachineInstruction, LoopWriteRange> | null {
  const ranges = new Map<MachineInstruction, LoopWriteRange>();
  if (program.functions.every(({ constantFills }) => (constantFills?.length ?? 0) === 0))
    return ranges;
  const graph = entryGraph(program, charge);
  if (graph === null) return null;
  const placed = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((block) => [block.label, block] as const),
    ),
  );
  const chains = fillChains(program, new Map(program.cycleData ?? []), graph, placed, charge);
  if (chains === null) return null;
  // Every fill is replayed in exactly one chain, and only its own blocks hold
  // its stores, so a store whose chain is refused or open gets no range at all.
  for (const chain of chains) {
    if (chain.refused !== undefined || !graph.enteredOnlyAt(chain.labels, chain.entries)) continue;
    for (const { writes } of chain.fills)
      for (const { instruction, address } of writes) {
        const before = ranges.get(instruction);
        const start = Math.min(address, before?.start ?? address);
        const end = Math.max(
          address,
          before === undefined ? address : before.start + before.length - 1,
        );
        ranges.set(instruction, { start, length: end - start + 1 });
      }
  }
  return ranges;
}

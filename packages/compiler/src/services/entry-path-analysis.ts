import type {
  FixedCounterProof,
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { OptimizationCycleMeasurement } from "../machine/optimization-cost.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { placedEdges, reservePlacedCycleBlock, zeroClockEndpoint } from "./entry-cycle-edges.js";
import { fillEntries, replayChain } from "./fill-replay.js";
import type { FillStart } from "./fill-replay.js";
import { constantBranchEdges } from "./entry-constant-branch.js";
import { steadyCallTransfer } from "./entry-steady-call.js";
import {
  beginLoopContextAnalysis,
  closedExecutionContext,
  closedLoopExecutionContext,
  validateLoopContextAnalysis,
} from "./entry-execution-context.js";
import { closedDecimal } from "./entry-loop-memory.js";
import { spendLoopEvaluationWork } from "./entry-loop-cycles.js";
import type { LoopEvaluationBudget } from "./entry-loop-cycles.js";
import { loopCodeVisible } from "./entry-loop-environment.js";
import { withCycleCallSite } from "./entry-cycle-differences.js";
import type {
  CountedCycleControl,
  CycleDifference,
  EntryCycleDifferences,
} from "./entry-cycle-differences.js";
import type { RouteProofRecord } from "../machine/route-proof.js";
import { sourceLoop, isImmediate } from "./entry-counted-loops.js";
import type { Loop } from "./entry-counted-loops.js";
import { exact, zero, checked, add, times, append, counted } from "./entry-path-ranges.js";
import type { Range, Paths } from "./entry-path-ranges.js";

const UNKNOWN_STATE_LIMIT = 200_000;
const MAX_WALK_DEPTH = 192;

/** Walk each placed block once per enclosing loop, stopping at that loop's own boundaries. */
export class EntryPathAnalysis {
  private readonly blocks = new Map<string, MachineBlock>();
  private readonly entries = new Map<string, MachineBlock>();
  private readonly roots = new Set<string>();
  private readonly incoming = new Map<string, MachineBlock[]>();
  private readonly loops = new Map<string, Loop>();
  /** Each lowered fill by its head label, with the function that runs it. */
  private readonly fills = new Map<string, { fn: MachineFunction; entry: FillStart }>();
  private readonly memo = new Map<Loop | undefined, Map<string, Paths | null>>();
  private readonly occupied = new Set<number>();
  private states = 0;
  private invalid = false;
  private binary = false;
  private readonly controlBudget: LoopEvaluationBudget = { remaining: 2_000_000, used: 0 };
  /** Every priced path depends on unchanged encoded bytes visible to CPU instruction fetches. */
  private executionCodeSafe: boolean | undefined;
  /** Filled only for an explicitly requested relative traversal. */
  private readonly measuredDifferences = new Map<string, CycleDifference | undefined>();
  /** Region measurements must not enter a counted recurrence midway through its execution. */
  private measuringRegion = false;

  constructor(
    private readonly program: MachineProgram,
    fallbackLoops: readonly FixedLoopFacts[] = [],
    private differences?: EntryCycleDifferences,
  ) {
    beginLoopContextAnalysis(program, this.controlBudget);
    const functions = [program.startup, ...program.functions];
    // Reset history does not prove D clear on NMOS. The actual startup must
    // establish it before any call or outgoing edge can reach a loop.
    const startupPrefix = program.startup.blocks[0]?.instructions ?? [];
    const clear = startupPrefix.findIndex((i) => i.opcode === "cld");
    let binary =
      clear >= 0 &&
      !startupPrefix
        .slice(0, clear)
        .some((i) => ["jsr", "plp", "rti", "brk", "sed"].includes(i.opcode));
    const packets = [...(program.storageSelection?.sourceFacts?.functions.values() ?? [])];
    // A build without its own loop facts is priced from the source's counted
    // loops; each one still has to match the emitted code before it counts.
    const facts =
      program.cycleLoops ?? (packets.length ? packets.flatMap((p) => p.loops) : fallbackLoops);
    const sourceLoops = new Map<FixedLoopFacts["function"]["id"], readonly FixedLoopFacts[]>(
      [...new Set(facts.map((loop) => loop.function))].map((fn) => [
        fn.id,
        facts.filter((loop) => loop.function === fn),
      ]),
    );
    for (const fn of functions) {
      for (const block of fn.blocks) {
        if (this.blocks.has(block.label) || !reservePlacedCycleBlock(block, this.occupied))
          this.invalid = true;
        // The normal ABI is binary. A decimal region left open or an unguarded
        // status restore can invalidate the original word ADC/SBC chain.
        const returning = fn === program.startup && block.terminator.kind === "return";
        if (
          block.instructions.some((i, index, instructions) => {
            if (i.opcode === "sed") return !closedDecimal(instructions, index);
            if (i.opcode !== "plp") return false;
            const next = instructions[index + 1];
            return next ? next.opcode !== "cld" : !returning;
          })
        )
          binary = false;
        this.blocks.set(block.label, block);
      }
      const entry = fn.blocks[0];
      if (entry) {
        this.entries.set(fn.id, entry);
        this.roots.add(entry.label);
        if (this.blocks.has(fn.id) && this.blocks.get(fn.id) !== entry) this.invalid = true;
        this.blocks.set(fn.id, entry);
      }
    }
    this.binary = binary;
    for (const fn of functions)
      for (const entry of fillEntries(fn).values()) this.fills.set(entry.head, { fn, entry });
    // Index incoming labels without pricing the instructions or descending into
    // unused functions. A later function can also jump into an earlier one.
    for (const fn of functions) {
      for (const block of fn.blocks) {
        const end = block.terminator;
        const targets =
          end.kind === "long-branch"
            ? [end.fallthrough, end.jump.target]
            : end.kind === "branch"
              ? [end.target, end.fallthrough]
              : "target" in end
                ? [end.target]
                : [];
        for (const target of targets) {
          const label = this.blocks.get(target)?.label;
          if (!label) continue;
          const incoming = this.incoming.get(label) ?? [];
          incoming.push(block);
          this.incoming.set(label, incoming);
        }
      }
    }
    for (const fn of functions) {
      const handled = new Set<string>();
      for (const proof of fn.fixedLoopProofs ?? []) handled.add(proof.loop.header.id);
      for (const proof of fn.fixedCounterProofs ?? []) {
        handled.add(proof.loop.header.id);
        if (!proof.completedSingleTrip && proof.context === fn.id)
          this.register(fn, proof.loop, proof);
      }
      if (fn.sourceFunction) {
        for (const fact of sourceLoops.get(fn.sourceFunction) ?? []) {
          if (binary && !handled.has(fact.header.id)) this.register(fn, fact);
        }
      }
    }
  }

  /** Reject unproved cycles, including a retry reached on only one arm. */
  measure(): OptimizationCycleMeasurement {
    const entry = this.program.startup.blocks[0];
    const cost =
      entry &&
      !this.invalid &&
      this.ensureExecutionCodeSafe(() => {
        const cost = this.walk(entry.label, undefined, 0)?.returned;
        return cost !== undefined && Number.isSafeInteger(cost.maximum);
      })
        ? this.walk(entry.label, undefined, 0)?.returned
        : undefined;
    if (!this.closeContextInputs()) return Object.freeze({ kind: "unknown" });
    this.measuredDifferences.set("program.entry-to-return", cost?.difference);
    if (!cost || !Number.isSafeInteger(cost.maximum)) return Object.freeze({ kind: "unknown" });
    return cost.minimum === cost.maximum
      ? Object.freeze({ kind: "exact", value: cost.minimum })
      : Object.freeze({ kind: "range", minimum: cost.minimum, maximum: cost.maximum });
  }

  /**
   * Price the two steady-state regions: program entry to the first arrival at
   * the anchor, and one iteration from the anchor back to it. Both walks treat
   * the anchor as the only boundary, so any return, exit or unpriced transfer
   * makes the region unknown. Each region retains its own path identity and
   * inclusive bounds; baseline admission must prove safety over the full range.
   */
  measureSteady(
    anchor: string,
  ): readonly [OptimizationCycleMeasurement, OptimizationCycleMeasurement] {
    const unknown = Object.freeze({ kind: "unknown" as const });
    const entry = this.program.startup.blocks[0];
    const boundary = zeroClockEndpoint(anchor, this.blocks);
    const block = boundary === undefined ? undefined : this.blocks.get(boundary);
    if (
      this.invalid ||
      !entry ||
      !block ||
      block.label !== boundary ||
      this.roots.has(anchor) ||
      this.roots.has(block.label) ||
      this.loops.has(anchor) ||
      this.loops.has(block.label)
    )
      return [unknown, unknown];
    // Function entries are also reached through their function id.
    const labels = new Set([
      ...this.blocks.keys(),
      ...[...this.blocks.values()].map(({ label }) => label),
    ]);
    labels.delete(anchor);
    labels.delete(block.label);
    const steady: Loop = {
      seed: "",
      header: anchor,
      headers: new Set([anchor, block.label]),
      body: block.label,
      exit: "",
      update: new Set([...labels, anchor, block.label]),
      members: labels,
      breaks: new Set(),
      returns: new Set(),
      bottom: false,
      trips: 0,
    };
    const region = (paths: Paths | null): OptimizationCycleMeasurement => {
      // The anchor is the only boundary, so a priced walk can only repeat.
      const cost = paths?.repeat;
      if (!cost) return unknown;
      if (!Number.isSafeInteger(cost.maximum)) return unknown;
      return cost.minimum === cost.maximum
        ? Object.freeze({ kind: "exact", value: cost.minimum })
        : Object.freeze({ kind: "range", minimum: cost.minimum, maximum: cost.maximum });
    };
    if (
      !this.ensureExecutionCodeSafe(() => {
        const costs = [
          this.walk(entry.label, steady, 0)?.repeat,
          this.walk(block.label, steady, 0)?.repeat,
        ];
        return costs.some((cost) => cost !== undefined && Number.isSafeInteger(cost.maximum));
      })
    )
      return [unknown, unknown];
    const startupPaths = this.walk(entry.label, steady, 0);
    const iterationPaths = this.walk(block.label, steady, 0);
    if (!this.closeContextInputs()) return [unknown, unknown];
    const catalogue = this.program.cycleRegions;
    if (catalogue !== undefined) {
      this.measuredDifferences.set(catalogue.startupPathId, startupPaths?.repeat?.difference);
      this.measuredDifferences.set(catalogue.iterationPathId, iterationPaths?.repeat?.difference);
    }
    const startup = region(startupPaths);
    const iteration = region(iterationPaths);
    return [startup, iteration];
  }

  /** Snapshot validated control costs; undefined refuses a failed analysis, unlike an empty map. */
  controls(): ReadonlyMap<string, CountedCycleControl> | undefined {
    if (!this.closeContextInputs()) return undefined;
    return new Map(
      [...this.loops.values()].flatMap((loop) =>
        loop.control === undefined
          ? []
          : [[loop.header, { ...loop.control, trips: loop.trips }] as const],
      ),
    );
  }

  /** Physical repeated-entry boundaries, or refusal when their owning analysis failed. */
  boundaries(): ReadonlySet<string> | undefined {
    if (!this.closeContextInputs()) return undefined;
    return new Set([
      ...this.loops.keys(),
      ...[...this.loops.values()].map((loop) => loop.header),
      ...[...this.blocks.values()]
        .filter(
          (block) => block.terminator.kind === "branch" && block.terminator.target === block.label,
        )
        .map((block) => block.label),
      ...(this.program.cycleRegions === undefined ? [] : [this.program.cycleRegions.anchor]),
    ]);
  }

  /** Reuse the absolute walker for an inclusive entry and exclusive, mandatory join. */
  region(start: string, join: string): Range | undefined {
    const first = this.blocks.get(start);
    const last = this.blocks.get(join);
    if (this.invalid || !first || !last || first === last || this.loops.has(first.label))
      return undefined;
    this.measuringRegion = true;
    const labels = new Set([
      ...this.blocks.keys(),
      ...[...this.blocks.values()].map((block) => block.label),
    ]);
    labels.delete(join);
    labels.delete(last.label);
    const boundary: Loop = {
      seed: "",
      header: join,
      headers: new Set([join, last.label]),
      body: "",
      exit: "",
      update: labels,
      members: labels,
      breaks: new Set(),
      returns: new Set(),
      bottom: false,
      trips: 0,
    };
    if (
      !this.ensureExecutionCodeSafe(() => {
        const cost = this.walk(first.label, boundary, 0)?.repeat;
        return cost !== undefined && Number.isSafeInteger(cost.maximum);
      })
    )
      return undefined;
    const cost = this.walk(first.label, boundary, 0)?.repeat;
    if (!this.closeContextInputs()) return undefined;
    return cost && Number.isSafeInteger(cost.maximum) ? cost : undefined;
  }

  /** Read differences only after the same walk has proved its absolute path finite. */
  routeRecord(): RouteProofRecord | undefined {
    if (!this.closeContextInputs()) return undefined;
    const paths = [];
    for (const [pathId, difference] of this.measuredDifferences) {
      if (
        difference === undefined ||
        !Number.isSafeInteger(difference.maximum) ||
        difference.leaves.length === 0 ||
        difference.leaves.some((leaf) => !Number.isSafeInteger(leaf.delta)) ||
        difference.leaves.reduce((sum, leaf) => sum + leaf.delta, 0) !== difference.maximum
      )
        return undefined;
      paths.push({ pathId, maxDelta: difference.maximum, leaves: difference.leaves });
    }
    return paths.length === 0 ? undefined : { inputModel: "per-input-value", paths };
  }

  /**
   * Recover code safety only after an absolute walk could publish a finite bound.
   * Relative callbacks run only after this capture, so their final input check
   * cannot miss a mutation made while local prices are being collected. The
   * preliminary walk and any relative retry share the same traversal allowance.
   */
  private ensureExecutionCodeSafe(probe: () => boolean): boolean {
    if (this.executionCodeSafe !== undefined) return this.executionCodeSafe;
    const differences = this.differences;
    this.differences = undefined;
    let known: boolean;
    try {
      known = probe();
    } finally {
      this.differences = differences;
      if (differences !== undefined) this.memo.clear();
    }
    if (!known) return false;
    const charge = (amount: number) => spendLoopEvaluationWork(this.controlBudget, amount);
    const context =
      this.program.cycleSource === undefined
        ? closedExecutionContext(this.program, charge, undefined, this.controlBudget)
        : closedLoopExecutionContext(
            this.program,
            charge,
            this.program.cycleSource,
            this.controlBudget,
          );
    this.executionCodeSafe =
      context?.codeStable === true &&
      context.interruptCodeStable &&
      context.code.every(
        ({ start, length }) => charge(1) && loopCodeVisible(start, length, context.mapping),
      );
    return this.executionCodeSafe;
  }

  /** No counted or relative result may escape a failed final input check. */
  private closeContextInputs(): boolean {
    if (this.invalid || !validateLoopContextAnalysis(this.controlBudget)) {
      this.invalid = true;
      this.loops.clear();
      this.memo.clear();
      this.measuredDifferences.clear();
      return false;
    }
    return true;
  }

  /** Only the actual preheader can start a counted execution. */
  private register(fn: MachineFunction, fact: FixedLoopFacts, proof?: FixedCounterProof): void {
    const loop = sourceLoop(
      fn,
      fact,
      proof,
      this.blocks,
      this.program,
      this.binary,
      this.controlBudget,
    );
    if (!loop) return;
    const start = loop.bottom ? loop.body : loop.header;
    const seed = loop.seed;
    if (!this.incoming.get(start)?.some((b) => b.label === seed)) return;
    for (const label of [loop.header, ...loop.members]) {
      if (this.roots.has(label)) return;
      for (const from of this.incoming.get(label) ?? []) {
        if (label === start && from.label === seed) continue;
        if (
          label === loop.header
            ? !loop.update.has(from.label)
            : from.label === loop.header
              ? label !== loop.body
              : !loop.members.has(from.label)
        )
          return;
      }
    }
    this.loops.set(start, loop);
  }

  /** Active entries hold null until complete. A recursive call cannot reuse a partial result. */
  private walk(label: string, loop: Loop | undefined, depth: number): Paths | null {
    const block = this.blocks.get(label);
    if (!block) return null;
    const cache = this.memo.get(loop) ?? new Map<string, Paths | null>();
    if (cache.has(block.label)) return cache.get(block.label)!;
    if (depth > MAX_WALK_DEPTH || ++this.states > UNKNOWN_STATE_LIMIT) return null;
    this.memo.set(loop, cache);
    cache.set(block.label, null);
    const nested = this.loops.get(block.label);
    const fill = this.fills.get(block.label);
    const result =
      fill !== undefined
        ? this.walkFill(fill.fn, fill.entry, loop, depth)
        : nested && nested !== loop
          ? this.walkLoop(nested, loop, depth)
          : this.walkBlock(block, loop, depth);
    cache.set(block.label, result);
    return result;
  }

  /** JSR pays both its own six clocks and the callee path through RTS. */
  private instructions(block: MachineBlock, depth: number): Range | null {
    const difference = this.differences?.instructions(block);
    if (this.differences !== undefined && difference == null) return null;
    let total = exact(0, difference ?? undefined);
    for (const i of block.instructions) {
      if (["brk", "rti", "jmp", "rts"].includes(i.opcode)) return null;
      total = add(total, checked(i.cost.minCycles, i.cost.maxCycles));
      if (i.opcode === "jsr") {
        if (!closedExecutionContext(this.program)?.stackSafe) return null;
        if (i.operand?.kind !== "label" || i.operand.offset || !this.entries.has(i.operand.label))
          return null;
        const cost = this.walk(i.operand.label, undefined, depth + 1)?.returned;
        if (!cost) return null;
        const difference = withCycleCallSite(cost.difference, i.source);
        total = add(total, difference === undefined ? cost : { ...cost, difference });
      }
    }
    return total;
  }

  /** Cross only proved boundaries. Unknown split blocks are not zero-cost exits. */
  private follow(
    from: string,
    target: string,
    loop: Loop | undefined,
    depth: number,
  ): Paths | null {
    const entered = this.loops.get(this.blocks.get(target)?.label ?? "");
    if (this.measuringRegion && entered && entered !== loop && from !== entered.seed) return null;
    if (loop) {
      if (loop.control && target === [...loop.update][0]) return { repeat: zero };
      if (loop.control && loop.returnTargets?.has(target)) {
        const returned = this.walk(target, undefined, depth + 1)?.returned;
        return returned ? { returned } : null;
      }
      if (
        target === loop.header ||
        (loop.header === this.program.cycleRegions?.anchor && loop.headers.has(target))
      )
        return loop.update.has(from) ? { repeat: zero } : null;
      if (target === loop.exit) return loop.breaks.has(from) ? { leave: zero } : null;
      if (!loop.members.has(target)) return null;
    }
    return this.walk(target, loop, depth + 1);
  }

  /** Add each transfer to its own continuation before joining alternatives. */
  private walkBlock(block: MachineBlock, loop: Loop | undefined, depth: number): Paths | null {
    const region = this.differences?.region?.(block);
    if (region !== undefined) {
      const rest = this.follow(block.label, region.join, loop, depth);
      if (!rest) return null;
      const result: Paths = {};
      append(
        result,
        {
          minimum: region.minimum,
          maximum: region.maximum,
          difference: region.difference,
        },
        rest,
      );
      return result;
    }
    const call =
      loop && loop.header === this.program.cycleRegions?.anchor
        ? steadyCallTransfer(block, this.entries)
        : null;
    const placed = call ? [call.edge] : placedEdges(block, this.blocks);
    if (!placed) return null;
    const edges = constantBranchEdges(block, placed, this.program);
    const cost = this.instructions(call?.prefix ?? block, depth);
    if (!cost) return null;
    if (!edges.length) {
      if (!closedExecutionContext(this.program)?.stackSafe) return null;
      if (loop && !loop.returns.has(block.label)) return null;
      const difference = this.differences?.returned(block);
      if (this.differences !== undefined && difference == null) return null;
      return { returned: add(cost, exact(6, difference ?? undefined)) };
    }
    const result: Paths = {};
    if (edges[0].target === block.label && edges.length === 2) {
      const trips = this.countdown(block);
      if (!trips) return null;
      const repeatedEdge = this.transferCost(block, edges[0].target, edges[0].clocks);
      const exit = edges[1];
      const exitEdge = this.transferCost(block, exit.target, exit.clocks);
      if (!repeatedEdge || !exitEdge) return null;
      const repeats = times(add(cost, repeatedEdge), trips.minimum - 1, trips.maximum - 1);
      const rest = this.follow(block.label, exit.target, loop, depth);
      if (!rest) return null;
      append(result, add(repeats, add(cost, exitEdge)), rest);
      return result;
    }
    for (const { target, clocks } of edges) {
      const edge = this.transferCost(block, target, clocks);
      if (!edge) return null;
      const rest = this.follow(block.label, target, loop, depth);
      if (!rest) return null;
      append(result, add(cost, edge), rest);
    }
    return result;
  }

  /**
   * Price a fill by replaying its placed code, then resume at its continuation.
   * A relative traversal has no correspondence for a fill's blocks, so it refuses.
   */
  private walkFill(
    fn: MachineFunction,
    start: FillStart,
    loop: Loop | undefined,
    depth: number,
  ): Paths | null {
    if (this.differences !== undefined) return null;
    const chain = replayChain(
      fn,
      start,
      new Map(this.program.cycleData ?? []),
      this.blocks,
      undefined,
      (amount) => spendLoopEvaluationWork(this.controlBudget, amount),
    );
    const last = chain?.fills.at(-1);
    if (chain?.cycles === undefined || last === undefined) return null;
    const rest = this.follow(last.last, last.continuation, loop, depth);
    if (!rest) return null;
    const result: Paths = {};
    append(result, exact(chain.cycles), rest);
    return result;
  }

  /** Keep taken, untaken and page-crossing differences tied to their own destination. */
  private transferCost(block: MachineBlock, target: string, clocks: number): Range | null {
    const difference = this.differences?.edge(block, target, clocks);
    return this.differences !== undefined && difference == null
      ? null
      : exact(clocks, difference ?? undefined);
  }

  /** Summarize the body once; resume normal and break paths in the parent context. */
  private walkLoop(loop: Loop, parent: Loop | undefined, depth: number): Paths | null {
    const header = this.blocks.get(loop.header);
    if (
      !header ||
      (loop.bottom && (++this.states > UNKNOWN_STATE_LIMIT || depth + 1 > MAX_WALK_DEPTH))
    )
      return null;
    if (loop.control) {
      const control = { ...loop.control, trips: loop.trips };
      const normalDifference = this.differences?.control(loop.header, control, "normal");
      const prefixDifference = this.differences?.control(loop.header, control, "prefix");
      if (this.differences !== undefined && (normalDifference == null || prefixDifference == null))
        return null;
      const body = !loop.trips
        ? {}
        : loop.body === [...loop.update][0]
          ? { repeat: zero }
          : this.walk(loop.body, loop, depth + 1);
      if (!body || (loop.trips && !body.repeat)) return null;
      const paths: Paths = {
        leave: add(
          exact(loop.control.normal, normalDifference ?? undefined),
          times(body.repeat ?? zero, loop.trips, loop.trips),
        ),
      };
      if (loop.trips) {
        const prefixCost = checked(loop.control.first, loop.control.last);
        const prefix = add(
          prefixDifference === undefined || prefixDifference === null
            ? prefixCost
            : { ...prefixCost, difference: prefixDifference },
          times(body.repeat!, 0, loop.trips - 1),
        );
        if (body.leave) append(paths, prefix, { leave: body.leave });
        if (body.returned) append(paths, prefix, { returned: body.returned });
      }
      const rest = this.follow(loop.header, loop.exit, parent, depth);
      if (!rest) return null;
      const result: Paths = {};
      if (paths.returned) result.returned = paths.returned;
      append(result, paths.leave!, rest);
      return result;
    }
    const edges = placedEdges(header, this.blocks);
    const enter = edges?.find((e) => e.target === loop.body);
    const exit = edges?.find((e) => e.target === loop.exit);
    if (!enter || !exit) return null;
    const test = this.instructions(header, depth);
    if (!test) return null;
    const enterCost = this.transferCost(header, enter.target, enter.clocks);
    const exitCost = this.transferCost(header, exit.target, exit.clocks);
    if (!enterCost || !exitCost) return null;
    const body = loop.trips ? this.walk(loop.body, loop, depth + 1) : {};
    if (!body) return null;
    const paths = counted(loop, add(test, enterCost), add(test, exitCost), body);
    if (!paths?.leave) return null;
    const rest = this.follow(loop.header, loop.exit, parent, depth);
    if (!rest) return null;
    const result: Paths = {};
    if (paths.returned) result.returned = paths.returned;
    append(result, paths.leave, rest);
    return result;
  }

  /** All external entries must establish the same seed or the same guarded interval. */
  private countdown(block: MachineBlock): Range | null {
    if (this.roots.has(block.label)) return null;
    const end = block.terminator;
    if (end.kind !== "branch" || (end.opcode !== "bne" && end.opcode !== "bpl")) return null;
    const flag = end.opcode === "bne" ? "z" : "n";
    const decrement = block.instructions.findLast((i) => i.defines.flags.includes(flag));
    if (!decrement || (decrement.opcode !== "dex" && decrement.opcode !== "dey")) return null;
    const register = decrement.opcode === "dex" ? "x" : "y";
    const writes = (i: MachineInstruction) =>
      i.opcode === "jsr" || i.defines.registers.includes(register);
    if (block.instructions.filter(writes).length !== 1 || !writes(decrement)) return null;
    let trips: Range | null = null;
    for (const pre of this.incoming.get(block.label) ?? []) {
      if (pre === block) continue;
      const load = pre.instructions.findLast(writes);
      let next: Range | null = null;
      if (load?.opcode === `ld${register}` && load.operand?.kind === "immediate") {
        const seed = load.operand.value;
        if (!Number.isInteger(seed) || seed < 0 || seed > 255) return null;
        // DEX wraps zero to $ff. BPL stops as soon as the result is negative.
        next = exact(end.opcode === "bne" ? seed || 256 : seed <= 128 ? seed + 1 : 1);
      } else if (!load && end.opcode === "bne" && register === "x") {
        next = this.guardedCount(pre, block);
      }
      if (!next || (trips && (trips.minimum !== next.minimum || trips.maximum !== next.maximum)))
        return null;
      trips = next;
    }
    return trips;
  }

  /** The low byte reaching DEX must pass both comparisons, even after a high-byte bypass. */
  private guardedCount(zeroTest: MachineBlock, body: MachineBlock): Range | null {
    if (this.roots.has(zeroTest.label)) return null;
    const zeroBranch = zeroTest.terminator;
    if (
      zeroBranch.kind !== "branch" ||
      zeroBranch.opcode !== "beq" ||
      zeroBranch.fallthrough !== body.label ||
      zeroBranch.target === body.label ||
      !isImmediate(zeroTest.instructions.at(-1), "cpx", 0) ||
      zeroTest.instructions.some((i) => i.defines.registers.includes("x") || i.opcode === "jsr")
    )
      return null;
    const incoming = this.incoming.get(zeroTest.label);
    if (incoming?.length !== 1) return null;
    const gate = incoming[0];
    const end = gate.terminator;
    if (end.kind !== "branch" || end.opcode !== "bcs" || end.fallthrough !== zeroTest.label)
      return null;
    const compare = gate.instructions.at(-1);
    for (const width of [8, 16]) {
      if (isImmediate(compare, "cpx", width)) return { minimum: 1, maximum: width - 1 };
    }
    return null;
  }
}

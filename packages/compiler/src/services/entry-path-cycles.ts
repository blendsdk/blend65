import type {
  FixedCounterProof,
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { OptimizationCycleMeasurement } from "../machine/optimization-cost.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { CycleRegionCatalogue } from "../semantic/cycle-regions.js";
import { placedEdges, zeroClockEndpoint } from "./entry-cycle-edges.js";
import { constantBranchEdges } from "./entry-constant-branch.js";
import { steadyCallTransfer } from "./entry-steady-call.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { closedDecimal, loopBodyDisjoint } from "./entry-loop-memory.js";
import { evaluateLoopControl } from "./entry-loop-cycles.js";
import type { LoopControlCycles, LoopEvaluationBudget } from "./entry-loop-cycles.js";
import { validResultBackingCertificate } from "../storage/result-backings.js";

const UNKNOWN_STATE_LIMIT = 200_000;
const MAX_WALK_DEPTH = 192;

/** Repeated comparisons reuse measurements only while their source-associated result evidence holds. */
const entryCycles = new WeakMap<MachineProgram, OptimizationCycleMeasurement>();
/** Stable named measurements for both returning and steady-state programs. */
const programCycles = new WeakMap<
  MachineProgram,
  readonly {
    readonly pathId: string;
    readonly cycles: OptimizationCycleMeasurement;
  }[]
>();

/** Inclusive nominal CPU clocks, or counts when multiplying a repeated path. */
interface Range {
  readonly minimum: number;
  readonly maximum: number;
}

/** An absent outcome is unreachable. A null summary means the entire proof failed. */
interface Paths {
  repeat?: Range;
  leave?: Range;
  returned?: Range;
}

/** Physical boundaries for one checked source loop, after block splitting. */
interface Loop {
  readonly seed: string;
  readonly header: string;
  readonly headers: ReadonlySet<string>;
  readonly body: string;
  readonly exit: string;
  readonly update: ReadonlySet<string>;
  readonly members: ReadonlySet<string>;
  readonly breaks: ReadonlySet<string>;
  readonly returns: ReadonlySet<string>;
  /** Outgoing tail-return destinations bypassed by placed branch threading. */
  readonly returnTargets?: ReadonlySet<string>;
  readonly bottom: boolean;
  readonly trips: number;
  readonly control?: LoopControlCycles;
}

const exact = (value: number): Range => ({ minimum: value, maximum: value });
const zero = exact(0);

/** Invalid intermediate results propagate through min/max rather than winning a join. */
function checked(minimum: number, maximum: number): Range {
  return Number.isSafeInteger(minimum) &&
    Number.isSafeInteger(maximum) &&
    minimum >= 0 &&
    minimum <= maximum
    ? { minimum, maximum }
    : exact(NaN);
}

function add(a: Range, b: Range): Range {
  return checked(a.minimum + b.minimum, a.maximum + b.maximum);
}

function times(cost: Range, minimum: number, maximum: number): Range {
  return checked(cost.minimum * minimum, cost.maximum * maximum);
}

/** Append just the reachable outcomes. Never charge a break or return as a repeat. */
function append(result: Paths, prefix: Range, rest: Paths): void {
  for (const kind of ["repeat", "leave", "returned"] as const) {
    const tail = rest[kind];
    if (!tail) continue;
    const cost = add(prefix, tail);
    const old = result[kind];
    result[kind] = old
      ? {
          minimum: Math.min(old.minimum, cost.minimum),
          maximum: Math.max(old.maximum, cost.maximum),
        }
      : cost;
  }
}

/** Match a concrete load or comparison without relying on block names. */
function isImmediate(
  instruction: MachineInstruction | undefined,
  opcode: string,
  value: number,
): boolean {
  return (
    instruction?.opcode === opcode &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value
  );
}

/** Match final absolute or zero-page homes, never an unresolved symbolic address. */
function home(i: MachineInstruction | undefined, opcode: string): number | undefined {
  if (
    i?.opcode !== opcode ||
    i.operand?.kind !== "absolute" ||
    (i.mode !== "absolute" && i.mode !== "zero-page")
  )
    return undefined;
  return i.operand.value;
}

/**
 * Check the selected byte increment.
 * Any other possible write to the counter invalidates the trip count.
 */
function memoryMatches(
  loop: Loop,
  fact: FixedLoopFacts,
  blocks: ReadonlyMap<string, MachineBlock>,
  program: MachineProgram,
): boolean {
  if (fact.initial.kind !== "constant") return false;
  const seed = blocks.get(loop.seed)?.instructions;
  const header = blocks.get(loop.header);
  const update = blocks.get([...loop.update][0])?.instructions;
  const end = header?.terminator;
  if (!seed || !header || !update || (end?.kind !== "branch" && end?.kind !== "long-branch"))
    return false;
  const taken = end.kind === "branch" ? end.target : end.fallthrough;
  if (end.opcode !== (taken === loop.body ? "bcc" : "bcs")) return false;
  const test = header.instructions;
  const low = home(test[0], "lda");
  if (low === undefined || !isImmediate(test[1], "cmp", fact.bound & 255)) return false;
  const start = fact.initial.value;
  if (!isImmediate(seed.at(-2), "lda", start & 255) || home(seed.at(-1), "sta") !== low)
    return false;
  return (
    loopBodyDisjoint(
      new Set([...loop.members].filter((label) => !loop.update.has(label))),
      blocks,
      program,
      low,
      1,
      fact.bound,
    ) &&
    start < 256 &&
    fact.bound < 256 &&
    test.length === 2 &&
    update.length === 1 &&
    home(update[0], "inc") === low
  );
}

/** A narrowed index still needs its load, unit step, comparison and original branch sense. */
function registerMatches(
  register: "x" | "y",
  loop: Loop,
  fact: FixedLoopFacts,
  blocks: ReadonlyMap<string, MachineBlock>,
): boolean {
  const header = blocks.get(loop.header);
  const branch = header?.terminator;
  if (!header || (branch?.kind !== "branch" && branch?.kind !== "long-branch")) return false;
  const taken = branch.kind === "branch" ? branch.target : branch.fallthrough;
  const success = taken === loop.body;
  const equality = branch.opcode === (success ? "bne" : "beq");
  if (!equality && branch.opcode !== (success ? "bcc" : "bcs")) return false;
  const writes = (i: MachineInstruction) =>
    i.defines.registers.includes(register) || i.opcode === "jsr";
  const compare = header.instructions.findLast((i) =>
    i.defines.flags.includes(equality ? "z" : "c"),
  );
  if (header.instructions.some(writes) || !isImmediate(compare, `cp${register}`, fact.bound))
    return false;
  const seed = blocks.get(loop.seed)?.instructions.findLast(writes);
  if (
    fact.initial.kind !== "constant" ||
    fact.bound > 255 ||
    !isImmediate(seed, `ld${register}`, fact.initial.value) ||
    (equality && fact.initial.value > fact.bound)
  )
    return false;
  for (const label of loop.members) {
    const block = blocks.get(label);
    if (!block) return false;
    const change = block.instructions.find(writes);
    if (loop.update.has(label)) {
      if (change?.opcode !== `in${register}` || block.instructions.filter(writes).length !== 1)
        return false;
    } else if (change) return false;
  }
  return true;
}

/** Map a checked loop into the current body only. Expanded and completed trips run straight through. */
function sourceLoop(
  fn: MachineFunction,
  fact: FixedLoopFacts,
  proof: FixedCounterProof | undefined,
  blocks: ReadonlyMap<string, MachineBlock>,
  program: MachineProgram,
  binary: boolean,
  budget: LoopEvaluationBudget,
): Loop | null {
  const mapping = proof === undefined ? (fn.cycleBlocks ?? fn.observerBlocks) : fn.observerBlocks;
  const mapped = new Map(mapping?.map(([source, labels]) => [source.id, labels]));
  if (mapped.size !== (mapping?.length ?? 0)) return null;
  const labels = (id: string) => mapped.get(id) ?? [id];
  const seed = labels(fact.preheader.id).at(-1);
  const header = labels(fact.header.id)[0];
  const headers = new Set(labels(fact.header.id));
  // Layout can bypass empty fallthrough aliases. Resolve endpoints by their
  // actual zero-clock edges, never by similar label names or address alone.
  const endpoint = (start: string | undefined) => zeroClockEndpoint(start, blocks);
  // Narrowed loops look up the actual branch edge, then walk its tail after
  // counting. Keep that physical label even when its zero-byte alias continues
  // into restoration; only the evaluated control fragments use resolved exits.
  const rawExit = labels(fact.exit.id)[0];
  const exit = proof === undefined ? endpoint(rawExit) : rawExit;
  const body = proof === undefined ? endpoint(labels(fact.body.id)[0]) : labels(fact.body.id)[0];
  const update = new Set(labels(fact.update.id));
  const members = new Set([...fact.members].flatMap(labels));
  const bottom = proof?.firstTestElided === true;
  const initial = fact.initial.domain;
  // An abrupt path can lower tripDomain.minimum to zero even when a normal
  // completion must execute the body. Derive normal counts separately.
  // A parent-relative start also needs physical evidence of the parent
  // value at this entry; its lexical range alone does not establish that.
  const step = fact.step ?? 1;
  const trips = Math.max(0, Math.ceil((fact.bound - initial.minimum) / step));
  if (
    !seed ||
    !header ||
    !body ||
    !exit ||
    !members.has(body) ||
    members.has(header) ||
    members.has(exit) ||
    update.size === 0 ||
    [...update].some((label) => !members.has(label)) ||
    fact.initial.kind !== "constant" ||
    fact.initial.value !== initial.minimum ||
    initial.minimum !== initial.maximum ||
    !Number.isInteger(initial.minimum) ||
    initial.minimum > 0xffff ||
    !Number.isInteger(fact.bound) ||
    fact.bound < 0 ||
    fact.bound > 65535 ||
    !Number.isInteger(step) ||
    step <= 0 ||
    (proof !== undefined && (step !== 1 || fact.bound > 256 || update.size !== 1)) ||
    initial.minimum < 0 ||
    (bottom && !trips) ||
    fact.tripDomain.maximum !== trips ||
    (fact.tripDomain.minimum !== trips &&
      !(fact.tripDomain.minimum === 0 && fact.exits.some((e) => e.kind !== "update"))) ||
    (fact.exactIterations !== null && fact.exactIterations !== trips)
  )
    return null;
  const abrupt = (kind: "break" | "return") => {
    const result = new Set(
      fact.exits.filter((e) => e.kind === kind).flatMap((e) => labels(e.from.id)),
    );
    if (kind === "break" && result.size)
      for (const label of members) {
        const block = blocks.get(label);
        if (block && placedEdges(block, blocks)?.some((e) => e.target === exit)) result.add(label);
      }
    return result;
  };
  const loop = {
    seed,
    header,
    headers,
    body,
    exit,
    update,
    members,
    breaks: abrupt("break"),
    returns: abrupt("return"),
    returnTargets: new Set(
      fact.exits
        .filter((e) => e.kind === "return")
        .flatMap((e) =>
          labels(e.from.id).flatMap((label) => {
            const block = blocks.get(label);
            if (!block || block.instructions.length !== 0) return [];
            return (placedEdges(block, blocks) ?? [])
              .filter((edge) => !members.has(edge.target) && edge.target !== header)
              .map((edge) => edge.target);
          }),
        ),
    ),
    bottom,
    trips,
  };
  const register = proof?.representation;
  if (proof === undefined) {
    const control = evaluateLoopControl(loop, fact, blocks, program, binary, budget);
    return control ? { ...loop, control } : null;
  }
  const transfer = blocks.get([...update][0])?.terminator;
  if ((transfer?.kind !== "jump" && transfer?.kind !== "fallthrough") || transfer.target !== header)
    return null;
  const proved =
    register === "x" || register === "y"
      ? registerMatches(register, loop, fact, blocks)
      : register === "low-byte" && memoryMatches(loop, fact, blocks, program);
  if (!proved) return null;
  return loop;
}

/** Price a normally completed loop and any shorter path through its body. */
function counted(loop: Loop, enter: Range, finish: Range, body: Paths): Paths | null {
  const { trips } = loop;
  if (!trips) return { leave: finish };
  if (!body.repeat) return null;
  const first = loop.bottom ? zero : enter;
  const iteration = add(body.repeat, enter);
  // A bottom test omits exactly the first successful comparison. The last
  // failed comparison is still executed once, also for a zero-trip pre-test.
  const normal = loop.bottom
    ? add(body.repeat, times(iteration, trips - 1, trips - 1))
    : times(iteration, trips, trips);
  const result: Paths = { leave: add(normal, finish) };
  const prefix = add(first, times(iteration, 0, trips - 1));
  if (body.leave) append(result, prefix, { leave: body.leave });
  if (body.returned) append(result, prefix, { returned: body.returned });
  return result;
}

/** Walk each placed block once per enclosing loop, stopping at that loop's own boundaries. */
class EntryPathAnalysis {
  private readonly blocks = new Map<string, MachineBlock>();
  private readonly entries = new Map<string, MachineBlock>();
  private readonly roots = new Set<string>();
  private readonly incoming = new Map<string, MachineBlock[]>();
  private readonly loops = new Map<string, Loop>();
  private readonly memo = new Map<Loop | undefined, Map<string, Paths | null>>();
  private readonly occupied = new Set<number>();
  private states = 0;
  private invalid = false;
  private binary = false;
  private readonly controlBudget: LoopEvaluationBudget = { remaining: 2_000_000, used: 0 };

  constructor(
    private readonly program: MachineProgram,
    fallbackLoops: readonly FixedLoopFacts[] = [],
  ) {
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
        if (this.blocks.has(block.label) || !this.uniquePlacement(block)) this.invalid = true;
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
      entry && !this.invalid ? this.walk(entry.label, undefined, 0)?.returned : undefined;
    if (!cost || !Number.isSafeInteger(cost.maximum)) return Object.freeze({ kind: "unknown" });
    return cost.minimum === cost.maximum
      ? Object.freeze({ kind: "exact", value: cost.minimum })
      : Object.freeze({ kind: "range", minimum: cost.minimum, maximum: cost.maximum });
  }

  /**
   * Price the two steady-state regions: program entry to the first arrival at
   * the anchor, and one iteration from the anchor back to it. Both walks treat
   * the anchor as the only boundary, so any return, exit or unpriced transfer
   * makes the region unknown. Distinct routes that cost differently are not
   * merged into one range: such a region stays unknown.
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
      if (!Number.isSafeInteger(cost.maximum) || cost.minimum !== cost.maximum) return unknown;
      return Object.freeze({ kind: "exact", value: cost.minimum });
    };
    const startup = region(this.walk(entry.label, steady, 0));
    const iteration = region(this.walkBlock(block, steady, 0));
    return [startup, iteration];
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
    const result =
      nested && nested !== loop
        ? this.walkLoop(nested, loop, depth)
        : this.walkBlock(block, loop, depth);
    cache.set(block.label, result);
    return result;
  }

  /** Charge occupied bytes once per physical block. Empty aliases occupy no bytes. */
  private uniquePlacement(block: MachineBlock): boolean {
    const end = block.terminator;
    const width =
      end.kind === "fallthrough" || end.kind === "unreachable"
        ? 0
        : end.kind === "return"
          ? 1
          : end.kind === "branch"
            ? 2
            : end.kind === "long-branch"
              ? 5
              : 3;
    const start = block.origin;
    if (start === undefined || !Number.isInteger(start) || start < 0) return false;
    const limit = block.instructions.reduce((at, i) => at + i.cost.bytes, start + width);
    if (!Number.isInteger(limit) || limit > 0x10000 || limit < start) return false;
    for (let address = start; address < limit; address++) {
      if (this.occupied.has(address)) return false;
      this.occupied.add(address);
    }
    return true;
  }

  /** JSR pays both its own six clocks and the callee path through RTS. */
  private instructions(block: MachineBlock, depth: number): Range | null {
    let total = zero;
    for (const i of block.instructions) {
      if (["brk", "rti", "jmp", "rts"].includes(i.opcode)) return null;
      total = add(total, checked(i.cost.minCycles, i.cost.maxCycles));
      if (i.opcode === "jsr") {
        if (!closedExecutionContext(this.program)?.stackSafe) return null;
        if (i.operand?.kind !== "label" || i.operand.offset || !this.entries.has(i.operand.label))
          return null;
        const cost = this.walk(i.operand.label, undefined, depth + 1)?.returned;
        if (!cost) return null;
        total = add(total, cost);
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
      return { returned: add(cost, exact(6)) };
    }
    const result: Paths = {};
    if (edges[0].target === block.label && edges.length === 2) {
      const trips = this.countdown(block);
      if (!trips) return null;
      const repeats = times(
        add(cost, exact(edges[0].clocks)),
        trips.minimum - 1,
        trips.maximum - 1,
      );
      const exit = edges[1];
      const rest = this.follow(block.label, exit.target, loop, depth);
      if (!rest) return null;
      append(result, add(repeats, add(cost, exact(exit.clocks))), rest);
      return result;
    }
    for (const { target, clocks } of edges) {
      const rest = this.follow(block.label, target, loop, depth);
      if (!rest) return null;
      append(result, add(cost, exact(clocks)), rest);
    }
    return result;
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
      const body = !loop.trips
        ? {}
        : loop.body === [...loop.update][0]
          ? { repeat: zero }
          : this.walk(loop.body, loop, depth + 1);
      if (!body || (loop.trips && !body.repeat)) return null;
      const paths: Paths = {
        leave: add(exact(loop.control.normal), times(body.repeat ?? zero, loop.trips, loop.trips)),
      };
      if (loop.trips) {
        const prefix = add(
          checked(loop.control.first, loop.control.last),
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
    const body = loop.trips ? this.walk(loop.body, loop, depth + 1) : {};
    if (!body) return null;
    const paths = counted(
      loop,
      add(test, exact(enter.clocks)),
      add(test, exact(exit.clocks)),
      body,
    );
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

/** Nested source collections can change without replacing the placed program's frozen root. */
function currentResultEvidence(program: MachineProgram): boolean {
  const certificate = program.cycleStorage;
  return (
    certificate?.resultBackings === undefined ||
    (program.cycleSource !== undefined &&
      validResultBackingCertificate(certificate, program.cycleSource))
  );
}

/**
 * Derive nominal entry-through-return clocks from the final placed program.
 * Unproved transfers, bounds or exhausted traversal budgets yield unknown.
 * @param program Final machine program after rule, loop and storage closure.
 * @returns Exact, range or unknown for `program.entry-to-return`.
 * @example const cycles = deriveEntryPathCycles(layout.program);
 */
export function deriveEntryPathCycles(program: MachineProgram): OptimizationCycleMeasurement {
  if (!currentResultEvidence(program)) return Object.freeze({ kind: "unknown" });
  const cached = entryCycles.get(program);
  if (cached) return cached;
  const result = new EntryPathAnalysis(program).measure();
  entryCycles.set(program, result);
  return result;
}

/**
 * Derive the cycle paths a final program is compared on. A program whose source
 * never returns is measured on its source-derived steady-state regions instead
 * of the entry-to-return path it does not have.
 * @param program Final machine program after rule, loop and storage closure.
 * @returns Named cycle paths in a fixed order shared by every build of one source.
 * @example const paths = deriveProgramPathCycles(layout.program);
 */
export function deriveProgramPathCycles(
  program: MachineProgram,
): readonly { readonly pathId: string; readonly cycles: OptimizationCycleMeasurement }[] {
  if (!currentResultEvidence(program)) {
    const catalogue = program.cycleRegions;
    const ids = catalogue
      ? [catalogue.startupPathId, catalogue.iterationPathId].sort()
      : ["program.entry-to-return"];
    return Object.freeze(
      ids.map((pathId) =>
        Object.freeze({
          pathId,
          cycles: Object.freeze({ kind: "unknown" as const }),
        }),
      ),
    );
  }
  const cached = programCycles.get(program);
  if (cached) return cached;
  const regions: CycleRegionCatalogue | undefined = program.cycleRegions;
  if (regions === undefined) {
    const result = Object.freeze([
      Object.freeze({ pathId: "program.entry-to-return", cycles: deriveEntryPathCycles(program) }),
    ]);
    programCycles.set(program, result);
    return result;
  }
  const [startup, iteration] = new EntryPathAnalysis(program, regions.loops).measureSteady(
    regions.anchor,
  );
  // Published worst first, as every cycle vector is; unmeasured regions last.
  const worst = (cycles: OptimizationCycleMeasurement) =>
    cycles.kind === "exact" ? cycles.value : cycles.kind === "range" ? cycles.maximum : -1;
  const paths = [
    { pathId: regions.startupPathId, cycles: startup },
    { pathId: regions.iterationPathId, cycles: iteration },
  ].sort(
    (left, right) =>
      worst(right.cycles) - worst(left.cycles) || left.pathId.localeCompare(right.pathId),
  );
  const result = Object.freeze(paths.map((path) => Object.freeze(path)));
  programCycles.set(program, result);
  return result;
}

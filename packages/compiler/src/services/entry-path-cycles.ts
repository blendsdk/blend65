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

const UNKNOWN_STATE_LIMIT = 200_000;
const MAX_WALK_DEPTH = 192;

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
  readonly body: string;
  readonly exit: string;
  readonly update: ReadonlySet<string>;
  readonly members: ReadonlySet<string>;
  readonly breaks: ReadonlySet<string>;
  readonly returns: ReadonlySet<string>;
  readonly bottom: boolean;
  readonly trips: number;
}

/** Clock cost belongs to this destination, not to the branch as a whole. */
interface Edge {
  readonly target: string;
  readonly clocks: number;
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

/** The inverse branch skips a three-byte JMP. Only a taken relative edge can cross a page. */
function placedEdges(
  block: MachineBlock,
  blocks: ReadonlyMap<string, MachineBlock>,
): Edge[] | null {
  const end = block.terminator;
  if (block.origin === undefined || !Number.isInteger(block.origin) || block.origin < 0)
    return null;
  const pc = block.instructions.reduce(
    (at, i) => (i.cost.bytes > 0 ? at + i.cost.bytes : NaN),
    block.origin,
  );
  if (pc > 0xffff || !Number.isInteger(pc)) return null;
  if (end.kind === "return") return end.opcode === "rts" ? [] : null;
  if (end.kind === "unreachable") return null;
  if (end.kind === "jump")
    return pc <= 0xfffd && blocks.has(end.target) ? [{ target: end.target, clocks: 3 }] : null;
  if (end.kind === "fallthrough")
    return blocks.get(end.target)?.origin === pc ? [{ target: end.target, clocks: 0 }] : null;
  const after = pc + 2;
  const long = end.kind === "long-branch";
  const taken = long ? end.fallthrough : end.target;
  const other = long ? end.jump.target : end.fallthrough;
  const destination = blocks.get(taken)?.origin;
  if (
    destination === undefined ||
    !blocks.has(other) ||
    after + (long ? 3 : 0) > 0xffff ||
    destination < 0 ||
    destination > 0xffff ||
    !Number.isInteger(destination) ||
    blocks.get(end.fallthrough)?.origin !== after + (long ? 3 : 0) ||
    destination - after < -128 ||
    destination - after > 127
  )
    return null;
  return [
    { target: taken, clocks: after >> 8 === destination >> 8 ? 3 : 4 },
    { target: other, clocks: long ? 5 : 2 },
  ];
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

/** An indexed store can wrap into a counter even when its base is distinct. */
function disjointWrite(
  i: MachineInstruction,
  low: number,
  bytes: number,
  yLimit: number | undefined,
  program: MachineProgram,
): boolean {
  if (
    i.mode === "accumulator" ||
    !["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode)
  )
    return true;
  const operand = i.operand;
  if (operand?.kind === "label") {
    // Closed data objects and live function storage are disjoint. Check the
    // entire access stays inside the object before relying on that separation.
    const data = program.data.find((d) => d.id === operand.label);
    const offset = operand.offset ?? 0;
    if (!data || offset < 0) return false;
    if (i.mode === "absolute") return offset < data.bytes.length;
    return i.mode === "absolute-y" && yLimit !== undefined && offset + yLimit <= data.bytes.length;
  }
  if (operand?.kind !== "absolute") return false;
  const base = operand.value;
  if (i.mode === "absolute" || i.mode === "zero-page") return base < low || base >= low + bytes;
  if (i.mode === "zero-page-x" || i.mode === "zero-page-y") return low >= 256;
  if (i.mode !== "absolute-x" && i.mode !== "absolute-y") return false;
  for (let address = low; address < low + bytes; address++)
    if (((address - base) & 0xffff) <= 255) return false;
  return true;
}

/** A zero-page pointer formed in one block as a data object's address plus the counter. */
interface CounterPointer {
  readonly zeroPage: number;
  readonly label: string;
  readonly offset: number;
  /** Index of the instruction that completes the pointer. */
  readonly formedAt: number;
}

/**
 * Recognise `lda counter; clc; adc #<object; sta zp; lda #>object; adc #0; sta zp+1`
 * starting at `index`: the pointer then holds the object's address plus the
 * counter's low byte, with the carry into the high byte.
 */
function counterPointer(
  instructions: readonly MachineInstruction[],
  index: number,
  low: number,
): CounterPointer | undefined {
  const [load, clear, addLow, storeLow, loadHigh, addHigh, storeHigh] = instructions.slice(
    index,
    index + 7,
  );
  const lowByte = addLow?.operand;
  const highByte = loadHigh?.operand;
  const zeroPage = home(storeLow, "sta");
  if (
    home(load, "lda") !== low ||
    clear?.opcode !== "clc" ||
    addLow?.opcode !== "adc" ||
    addLow.mode !== "immediate" ||
    lowByte?.kind !== "label" ||
    lowByte.addressByte !== "low" ||
    lowByte.transform !== undefined ||
    zeroPage === undefined ||
    zeroPage > 0xfe ||
    storeLow?.mode !== "zero-page" ||
    loadHigh?.opcode !== "lda" ||
    loadHigh.mode !== "immediate" ||
    highByte?.kind !== "label" ||
    highByte.addressByte !== "high" ||
    highByte.transform !== undefined ||
    highByte.label !== lowByte.label ||
    (highByte.offset ?? 0) !== (lowByte.offset ?? 0) ||
    !isImmediate(addHigh, "adc", 0) ||
    home(storeHigh, "sta") !== zeroPage + 1
  )
    return undefined;
  return { zeroPage, label: lowByte.label, offset: lowByte.offset ?? 0, formedAt: index + 6 };
}

/** Whether an instruction may change either byte of a zero-page pointer. */
function writesZeroPage(i: MachineInstruction, zeroPage: number): boolean {
  if (
    i.mode === "accumulator" ||
    !["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode)
  )
    return false;
  if (i.operand?.kind !== "absolute") return true;
  if (i.mode !== "absolute" && i.mode !== "zero-page") return true;
  return i.operand.value === zeroPage || i.operand.value === zeroPage + 1;
}

/**
 * Check the selected byte increment or the original word carry chain.
 * Any other possible write to the counter invalidates the trip count.
 */
function memoryMatches(
  loop: Loop,
  fact: FixedLoopFacts,
  blocks: ReadonlyMap<string, MachineBlock>,
  program: MachineProgram,
  byte: boolean,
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
  if (
    !isImmediate(seed.at(byte ? -2 : -4), "lda", start & 255) ||
    home(seed.at(byte ? -1 : -3), "sta") !== low
  )
    return false;
  const high = low + 1;
  for (const label of loop.members) {
    if (loop.update.has(label)) continue;
    const block = blocks.get(label);
    if (!block) return false;
    // The verified comparison gives an exclusive upper bound on the index.
    // Track it only from a local load of the unchanged counter, never across joins.
    let yLimit: number | undefined;
    let yConstant: number | undefined;
    let pointer: CounterPointer | undefined;
    for (const [index, i] of block.instructions.entries()) {
      if (i.opcode === "jsr" || i.opcode === "sed") return false;
      const formed = counterPointer(block.instructions, index, low);
      if (formed) pointer = formed;
      const throughPointer =
        pointer !== undefined &&
        index > pointer.formedAt &&
        yConstant !== undefined &&
        i.opcode === "sta" &&
        i.mode === "indirect-indexed-y" &&
        i.operand?.kind === "absolute" &&
        i.operand.value === pointer.zeroPage;
      if (throughPointer) {
        // The counter is below its bound inside the body and the bound is at
        // most 256, so the pointer is the object's address plus that byte. Both
        // ends of the written range must lie inside the object.
        const data = program.data.find((d) => d.id === pointer!.label);
        if (
          !data ||
          pointer!.offset < 0 ||
          pointer!.offset + yConstant! + fact.bound > data.bytes.length
        )
          return false;
      } else if (!disjointWrite(i, low, byte ? 1 : 2, yLimit, program)) return false;
      // Stores through the pointer land in its object, never in the pointer itself.
      if (
        pointer &&
        !throughPointer &&
        index > pointer.formedAt &&
        writesZeroPage(i, pointer.zeroPage)
      )
        pointer = undefined;
      if (i.defines.registers.includes("y"))
        yConstant =
          i.opcode === "ldy" && i.operand?.kind === "immediate"
            ? Number(i.operand.value)
            : undefined;
      if (i.defines.registers.includes("y")) {
        const fromCounter =
          home(i, "ldy") === low ||
          (i.opcode === "tay" && home(block.instructions[index - 1], "lda") === low);
        yLimit = fromCounter ? fact.bound : undefined;
      }
    }
  }
  if (byte)
    return (
      start < 256 &&
      fact.bound < 256 &&
      test.length === 2 &&
      update.length === 1 &&
      home(update[0], "inc") === low
    );
  if (
    test.length !== 4 ||
    home(test[2], "lda") !== high ||
    !isImmediate(test[3], "sbc", fact.bound >> 8) ||
    !isImmediate(seed.at(-2), "lda", start >> 8) ||
    home(seed.at(-1), "sta") !== high
  )
    return false;
  // The original word form stages both sum bytes before committing either.
  const temp = home(update[3], "sta");
  return (
    update.length === 11 &&
    temp !== undefined &&
    Math.abs(temp - low) > 1 &&
    home(update[0], "lda") === low &&
    update[1].opcode === "clc" &&
    isImmediate(update[2], "adc", 1) &&
    home(update[4], "lda") === high &&
    isImmediate(update[5], "adc", 0) &&
    home(update[6], "sta") === temp + 1 &&
    home(update[7], "lda") === temp &&
    home(update[8], "sta") === low &&
    home(update[9], "lda") === temp + 1 &&
    home(update[10], "sta") === high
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
): Loop | null {
  const mapped = new Map(fn.observerBlocks?.map(([source, labels]) => [source.id, labels]));
  if (mapped.size !== (fn.observerBlocks?.length ?? 0)) return null;
  const labels = (id: string) => mapped.get(id) ?? [id];
  const seed = labels(fact.preheader.id).at(-1);
  const header = labels(fact.header.id)[0];
  const body = labels(fact.body.id)[0];
  const exit = labels(fact.exit.id)[0];
  const update = new Set(labels(fact.update.id));
  const members = new Set([...fact.members].flatMap(labels));
  const bottom = proof?.firstTestElided === true;
  const initial = fact.initial.domain;
  // An abrupt path can lower tripDomain.minimum to zero even when a normal
  // completion must execute the body. Derive normal counts separately.
  // A parent-relative start also needs physical evidence of the parent
  // value at this entry; its lexical range alone does not establish that.
  const trips = Math.max(0, fact.bound - initial.minimum);
  if (
    !seed ||
    !header ||
    !body ||
    !exit ||
    !members.has(body) ||
    members.has(header) ||
    members.has(exit) ||
    update.size !== 1 ||
    [...update].some((label) => !members.has(label)) ||
    fact.initial.kind !== "constant" ||
    fact.initial.value !== initial.minimum ||
    initial.minimum !== initial.maximum ||
    !Number.isInteger(initial.minimum) ||
    initial.minimum > 0xffff ||
    !Number.isInteger(fact.bound) ||
    fact.bound < 0 ||
    fact.bound > 256 ||
    initial.minimum < 0 ||
    (bottom && !trips) ||
    fact.tripDomain.maximum !== trips ||
    (fact.tripDomain.minimum !== trips &&
      !(fact.tripDomain.minimum === 0 && fact.exits.some((e) => e.kind !== "update"))) ||
    (fact.exactIterations !== null && fact.exactIterations !== trips)
  )
    return null;
  const abrupt = (kind: "break" | "return") =>
    new Set(fact.exits.filter((e) => e.kind === kind).flatMap((e) => labels(e.from.id)));
  const loop = {
    seed,
    header,
    body,
    exit,
    update,
    members,
    breaks: abrupt("break"),
    returns: abrupt("return"),
    bottom,
    trips,
  };
  const register = proof?.representation;
  const transfer = blocks.get([...update][0])?.terminator;
  if ((transfer?.kind !== "jump" && transfer?.kind !== "fallthrough") || transfer.target !== header)
    return null;
  const proved =
    register === "x" || register === "y"
      ? registerMatches(register, loop, fact, blocks)
      : memoryMatches(loop, fact, blocks, program, register === "low-byte");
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

  constructor(
    private readonly program: MachineProgram,
    fallbackLoops: readonly FixedLoopFacts[] = [],
  ) {
    const functions = [program.startup, ...program.functions];
    let binary = true;
    const packets = [...(program.storageSelection?.sourceFacts?.functions.values() ?? [])];
    // A build without its own loop facts is priced from the source's counted
    // loops; each one still has to match the emitted code before it counts.
    const sourceLoops = new Map<FixedLoopFacts["function"]["id"], readonly FixedLoopFacts[]>(
      packets.length > 0
        ? packets.map((packet) => [packet.function.id, packet.loops])
        : [...new Set(fallbackLoops.map((loop) => loop.function))].map((fn) => [
            fn.id,
            fallbackLoops.filter((loop) => loop.function === fn),
          ]),
    );
    for (const fn of functions) {
      for (const block of fn.blocks) {
        if (this.blocks.has(block.label) || !this.uniquePlacement(block)) this.invalid = true;
        // The normal ABI is binary. A decimal override or an unguarded
        // status restore can invalidate the original word ADC/SBC chain.
        const returning = fn === program.startup && block.terminator.kind === "return";
        if (
          block.instructions.some((i, index, instructions) => {
            if (i.opcode !== "plp") return i.opcode === "sed";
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
    const block = this.blocks.get(anchor);
    if (
      this.invalid ||
      !entry ||
      !block ||
      block.label !== anchor ||
      this.roots.has(anchor) ||
      this.loops.has(anchor)
    )
      return [unknown, unknown];
    // Function entries are also reached through their function id.
    const labels = new Set([
      ...this.blocks.keys(),
      ...[...this.blocks.values()].map(({ label }) => label),
    ]);
    labels.delete(anchor);
    const steady: Loop = {
      seed: "",
      header: anchor,
      body: anchor,
      exit: "",
      update: new Set([...labels, anchor]),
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
    const loop = sourceLoop(fn, fact, proof, this.blocks, this.program);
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
      if (target === loop.header) return loop.update.has(from) ? { repeat: zero } : null;
      if (target === loop.exit) return loop.breaks.has(from) ? { leave: zero } : null;
      if (!loop.members.has(target)) return null;
    }
    return this.walk(target, loop, depth + 1);
  }

  /** Add each transfer to its own continuation before joining alternatives. */
  private walkBlock(block: MachineBlock, loop: Loop | undefined, depth: number): Paths | null {
    const edges = placedEdges(block, this.blocks);
    if (!edges) return null;
    const cost = this.instructions(block, depth);
    if (!cost) return null;
    if (!edges.length) {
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

/**
 * Derive nominal entry-through-return clocks from the final placed program.
 * Unproved transfers, bounds or exhausted traversal budgets yield unknown.
 * @param program Final machine program after rule, loop and storage closure.
 * @returns Exact, range or unknown for `program.entry-to-return`.
 * @example const cycles = deriveEntryPathCycles(layout.program);
 */
export function deriveEntryPathCycles(program: MachineProgram): OptimizationCycleMeasurement {
  return new EntryPathAnalysis(program).measure();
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
  const regions: CycleRegionCatalogue | undefined = program.cycleRegions;
  if (regions === undefined)
    return Object.freeze([
      Object.freeze({ pathId: "program.entry-to-return", cycles: deriveEntryPathCycles(program) }),
    ]);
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
  return Object.freeze(paths.map((path) => Object.freeze(path)));
}

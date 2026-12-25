import type {
  FixedCounterProof,
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { placedEdges, zeroClockEndpoint } from "./entry-cycle-edges.js";
import { loopBodyDisjoint } from "./entry-loop-memory.js";
import { evaluateLoopControl } from "./entry-loop-cycles.js";
import type { LoopControlCycles, LoopEvaluationBudget } from "./entry-loop-cycles.js";

/** Physical boundaries for one checked source loop, after block splitting. */
export interface Loop {
  /** Actual preheader that establishes the initial counter. */
  readonly seed: string;
  /** First physical comparison block. */
  readonly header: string;
  /** Physical pieces of the source header. */
  readonly headers: ReadonlySet<string>;
  /** First normally executed body block. */
  readonly body: string;
  /** Continuation after normal completion or a checked break. */
  readonly exit: string;
  /** Physical counter-update blocks. */
  readonly update: ReadonlySet<string>;
  /** Body blocks, excluding the comparison and exit. */
  readonly members: ReadonlySet<string>;
  /** Source-certified break origins. */
  readonly breaks: ReadonlySet<string>;
  /** Source-certified return origins. */
  readonly returns: ReadonlySet<string>;
  /** Outgoing tail-return destinations bypassed by placed branch threading. */
  readonly returnTargets?: ReadonlySet<string>;
  /** The first comparison is elided by an authenticated bottom-test form. */
  readonly bottom: boolean;
  /** Normally completed iteration count. */
  readonly trips: number;
  /** Independently validated control-only clock envelope. */
  readonly control?: LoopControlCycles;
}

/** Match a concrete load or comparison without relying on block names. */
export function isImmediate(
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
export function sourceLoop(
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
  // A fill lowered inside this loop emits no code for its own body and update;
  // the fill's blocks, mapped to its header, stand in for that inner loop.
  const removed = new Set(
    (fn.constantFills ?? []).flatMap(({ loop: inner }) => [inner.body.id, inner.update.id]),
  );
  const members = new Set(
    [...fact.members].filter((id) => !removed.has(id) || mapped.has(id)).flatMap(labels),
  );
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
    step === 0 ||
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

import { serializeAcme } from "../artifacts/acme-serializer.js";
import { bindMachineProgram, validateMachineProgram } from "../machine/bind.js";
import { boundAddressOrigin } from "../machine/bound-address-origins.js";
import { chooseBlockRegisters, withBlocks } from "../machine/block-registers.js";
import { refusedRegisterBlocks } from "../machine/block-registers-check.js";
import { same } from "../machine/known-values-check.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { mayShow } from "../machine/branch-order-cost.js";
import { machineSuccessors } from "../machine/lower-control.js";
import { compareOptimizationCosts } from "../machine/optimization-cost.js";
import { refreshStoreFormations } from "../machine/store-formation-cleanup.js";
import { closeStorage, storageInventoryHash } from "../storage/closure.js";
import { choiceCost, sizeCostVector } from "./evidence.js";
import type { SizeCostVector } from "./evidence.js";
import { finalShape } from "./final-shape.js";
import { validateFinalRepresentation } from "./final-representation-proof.js";
import {
  keepsKnownPaths,
  KNOWN_VALUE_ATTEMPTS,
  knownValuesEntrant,
  placeAgain,
} from "./known-values-candidate.js";
import { provedFasterPlace } from "./known-values-gain.js";
import { slowerFunctions } from "./known-values-timing.js";
import type { FasterPlace } from "./known-values-timing.js";
import type { CanonicalPipeline, ClosedSizeCandidate } from "./size-selection.js";
import type { C64FunctionOrderProof } from "../layout/c64-function-order.js";
import { tryC64PredicateReturn } from "../layout/c64-layout.js";
import { C64_STARTUP_STATE_ID } from "../layout/startup.js";
import { isPalKernalPrg } from "../target/profile.js";
import { startupVisibilityFailure } from "./size-observers.js";
import { timedFunctions } from "./timed-functions.js";

type Mode = CanonicalPipeline["snapshot"]["manifest"]["optimization"];
type Shared = ClosedSizeCandidate["shared"];

/** A closed build and what it was made from. */
interface ClosedBuild {
  readonly pipeline: CanonicalPipeline;
  readonly shared: Shared;
}

/** The chosen build as it was lowered and placed, before known values were used again. */
export interface OriginalBuild {
  readonly shared: Shared;
  /** What had to keep its code when they were. */
  readonly withheld: ReadonlySet<string>;
}

/** The build that would be published. */
interface ChosenBuild extends ClosedBuild {
  readonly mode: Mode;
  readonly original: OriginalBuild;
}

/** The build with values in registers, when it is better than the one it was made from. */
export interface RegisterValuesBuild extends ClosedBuild {
  readonly serialization: Extract<ReturnType<typeof serializeAcme>, { kind: "complete" }>;
  /**
   * The builds on the way to this one, which is the last: what was done, as it follows the
   * candidate's name in the record, the cost the mode chooses by, and the proof of a new order.
   */
  readonly steps: readonly {
    readonly suffix: string;
    readonly cost: SizeCostVector;
    readonly functionOrder?: C64FunctionOrderProof;
  }[];
  /** A faster place in the published layout, when only that proof chose the build. */
  readonly faster?: FasterPlace;
}

/** Homes whose value or address something other than the function's own instructions relies on. */
function keptHomes({ inventory, binder }: CanonicalPipeline["lowered"]): ReadonlySet<string> {
  const lasting = inventory.requests.filter(
    ({ storageClass, persistent, pageSafeIndirect }) =>
      storageClass === "parameter" ||
      storageClass === "pointer" ||
      persistent === true ||
      pageSafeIndirect === true,
  );
  return new Set([
    ...lasting.map(({ id }) => id),
    ...binder.helperCalls.flatMap(({ helperRequestIds }) => helperRequestIds),
    ...inventory.results.flatMap(({ location }) =>
      location.kind === "storage"
        ? location.requestId
        : location.kind === "fixed-object"
          ? (location.backingRequestId ?? [])
          : [],
    ),
  ]);
}

/** Changed code with its storage and its addresses in homes, before it is placed. */
type BoundBuild = Pick<Shared, "certificate" | "machine"> & Pick<CanonicalPipeline, "lowered">;

/**
 * Put the changed blocks in the lowered program, and close its storage once more without the homes
 * that nothing uses any more. Whatever takes part is checked as a whole.
 * @param blocks Changed blocks. Those that the check refuses are taken out.
 * @param placed The chosen build as it was placed.
 */
function withRegisterValues(
  { lowered }: CanonicalPipeline,
  kept: ReadonlySet<string>,
  blocks: Map<string, MachineBlock>,
  { storageProfile }: MachineProgram,
): BoundBuild | undefined {
  const { program, inventory, binder } = lowered;
  if (storageProfile === undefined) return undefined;
  let choice = withBlocks(program, blocks);
  for (;;) {
    if (blocks.size === 0) return undefined;
    const trial = { ...program, functions: choice.functions };
    const refused = refusedRegisterBlocks(program, trial, kept);
    if (refused === undefined) return undefined;
    if (refused.size === 0) break;
    for (const label of refused) blocks.delete(label);
    choice = withBlocks(program, blocks);
  }
  const { emptied, changedHomes } = choice;
  // The proof of where a store can write names the code before it, which has been checked by now.
  const functions = Object.freeze(
    choice.functions.map((fn, index) => {
      const before = program.functions[index]!;
      return fn === before ? fn : refreshStoreFormations([before], [fn])[0]!;
    }),
  );
  const used = (id: string) => !emptied.has(id);
  const requests = Object.freeze(inventory.requests.filter(({ id }) => used(id)));
  const required = Object.freeze(program.requiredStorage.filter(({ id }) => used(id)));
  const smaller = Object.freeze({ ...inventory, requests });
  const changed: MachineProgram = Object.freeze({
    ...program,
    functions,
    requiredStorage: required,
    certifiedStorage: requests,
    // The homes get addresses in the same windows. Code and data only get shorter in front of them.
    storageProfile,
    storageInventoryHash: storageInventoryHash(smaller),
    registerHomes: Object.freeze(inventory.requests.filter(({ id }) => changedHomes.has(id))),
  });
  const smallerBinder = Object.freeze({
    ...binder,
    candidateRequestIds: Object.freeze(binder.candidateRequestIds.filter(used)),
    helperCalls: Object.freeze(
      binder.helperCalls.map((call) =>
        Object.freeze({ ...call, liveRequestIds: call.liveRequestIds.filter(used) }),
      ),
    ),
    ...(binder.pendingReads
      ? { pendingReads: binder.pendingReads.filter(({ requestId }) => used(requestId)) }
      : {}),
    discover: () => required,
  });
  const certificate = closeStorage(smaller, storageProfile, smallerBinder);
  if (certificate.kind !== "complete") return undefined;
  const machine = bindMachineProgram(changed, certificate.certificate);
  if (machine.kind !== "complete") return undefined;
  const closed = { ...lowered, inventory: smaller, program: changed, binder: smallerBinder };
  return { lowered: Object.freeze(closed), certificate, machine };
}

/**
 * Compare two placed builds of the same code, instruction by instruction with their operands.
 * @returns By block, for each one that differs: what went, what came instead, and how much follows.
 * @example const later = differences(placedAsLowered.program, chosen.layout.program);
 */
export function differences(
  before: MachineProgram,
  after: MachineProgram,
): ReadonlyMap<string, string> {
  const [old, now] = [before, after].map(
    ({ startup, functions }) =>
      new Map(
        [startup, ...functions].flatMap(({ blocks }) =>
          blocks.map((block) => {
            const code = block.instructions.map(({ opcode, mode, operand, memory }) =>
              JSON.stringify([opcode, mode, operand, memory]),
            );
            return [block.label, [...code, `-> ${machineSuccessors(block).join()}`]] as const;
          }),
        ),
      ),
  );
  const found = new Map<string, string>();
  for (const label of new Set([...old!.keys(), ...now!.keys()])) {
    const [was, is] = [old!.get(label) ?? [], now!.get(label) ?? []];
    const both = Math.min(was.length, is.length);
    let [front, back] = [0, 0];
    while (front < both && was[front] === is[front]) front += 1;
    while (back < both - front && was.at(-1 - back) === is.at(-1 - back)) back += 1;
    if (front + back < Math.max(was.length, is.length))
      found.set(
        label,
        JSON.stringify([
          was.slice(front, was.length - back),
          is.slice(front, is.length - back),
          back,
        ]),
      );
  }
  return found;
}

/**
 * Whatever the search changed in the chosen build after it had been lowered. The lowered program
 * does not have it, so a build that starts there has to get it again.
 * @returns Nothing when the lowered program cannot be placed again as it was.
 */
function laterEdits(
  { lowered, profile }: CanonicalPipeline,
  original: Shared,
): ReadonlyMap<string, string> | undefined {
  const bound = bindMachineProgram(lowered.program, original.certificate.certificate);
  if (bound.kind !== "complete") return undefined;
  const plain = placeAgain(original, bound.program, profile);
  return plain.kind === "complete"
    ? differences(plain.program, original.layout.program)
    : undefined;
}

/**
 * Place bound code where the chosen build was. Data keeps its address, unless the file gets shorter
 * when it moves up behind the shorter code.
 * @param later What the search changed after lowering. A direct return is put in again.
 * @returns The placed build, or nothing when it is not valid or has lost such a change.
 */
function placedAgain(
  base: CanonicalPipeline,
  original: Shared,
  { lowered, certificate, machine }: BoundBuild,
  changes: Changes,
  later: ReadonlyMap<string, string>,
): ClosedBuild | undefined {
  const { profile, program } = base;
  const origins = new Map(original.layout.program.functions.map(({ id, origin }) => [id, origin]));
  const functions = machine.program.functions.map((fn) => {
    const at = changes.functions.has(fn.id) ? origins.get(fn.id) : undefined;
    const free = { align: 1, noCross: null, region: null };
    return at === undefined ? fn : { ...fn, placement: { ...free, ...fn.placement, at } };
  });
  const closed = { ...original, certificate, machine };
  const place = (dataMoves: boolean) =>
    placeAgain(closed, { ...machine.program, functions }, profile, undefined, dataMoves);
  let layout = place(false);
  if (layout.kind !== "complete") return undefined;
  if (changes.dataMoves) {
    const moved = place(true);
    changes.dataMoves = moved.kind === "complete" && moved.loadRange.end < layout.loadRange.end;
    if (moved.kind === "complete" && changes.dataMoves) layout = moved;
  }
  if (later.size > 0) {
    const plain = layout.program;
    layout = tryC64PredicateReturn(layout, program);
    const again = differences(plain, layout.program);
    if ([...later].some(([label, edit]) => again.get(label) !== edit)) return undefined;
  }
  const shared = { ...closed, layout };
  const valid =
    validateMachineProgram(shared.layout.program) &&
    validateFinalRepresentation(program, profile, shared.layout, certificate).kind === "valid" &&
    startupVisibilityFailure(shared, profile) === null;
  if (!valid) return undefined;
  return { pipeline: Object.freeze({ ...base, lowered, certificate, machine }), shared };
}

/**
 * Split code behind every instruction that something outside the program can notice. Homes are not
 * noticed. Start-up saves what was in them and gives it back, which only it can notice.
 */
function stretchesIn({ cycleStorage, startup }: MachineProgram) {
  const homes = new Set(
    (cycleStorage?.homes ?? []).flatMap(({ address, bytes }) =>
      Array.from({ length: bytes }, (_, at) => address + at),
    ),
  );
  const starting = new Set(startup.blocks.flatMap(({ instructions }) => instructions));
  const isPrivate = (one: MachineInstruction) =>
    one.operand?.kind === "label"
      ? starting.has(one) && one.operand.label === C64_STARTUP_STATE_ID
      : (one.mode === "absolute" || one.mode === "zero-page") &&
        one.operand?.kind === "absolute" &&
        homes.has(one.operand.value) &&
        (starting.has(one) || !one.memory.some(({ volatile }) => volatile));
  return (code: readonly MachineInstruction[]) => {
    const all: MachineInstruction[][] = [[]];
    for (const one of code) {
      all.at(-1)!.push(one);
      const leaves = one.mode === "relative" || one.opcode === "jmp";
      if (leaves || (mayShow(one) && !isPrivate(one))) all.push([]);
    }
    return all;
  };
}

/** Whether the time of an instruction depends on where its operand ends up. */
const varies = ({ mode, cost }: MachineInstruction) =>
  mode !== "relative" && cost.minCycles !== cost.maxCycles;

/**
 * Make the test whether an indexed read crosses a page in both builds or in neither. The changed
 * code makes the same reads with the same index, so that is true wherever the array it reads has
 * stayed. Through a pointer that may be any array whose address is taken.
 */
function samePageIn(before: MachineProgram, after: MachineProgram) {
  const places = ({ cycleData = [], cycleStorage }: MachineProgram) =>
    new Map([
      ...cycleData,
      ...(cycleStorage?.homes ?? []).map((home) => [home.requestId, home.address] as const),
    ]);
  const [old, now] = [places(before), places(after)];
  const moved = (id: string) => old.get(id) !== now.get(id);
  const pointed =
    (before.cycleData ?? []).some(([id]) => moved(id)) ||
    before.functions.some(({ blocks }) =>
      blocks.some(({ instructions }) =>
        instructions.some((one) => moved(boundAddressOrigin(one)?.requestId ?? "")),
      ),
    );
  return ({ mode, operand }: MachineInstruction, other: MachineInstruction): boolean =>
    mode === "indirect-indexed-y"
      ? other.mode === mode && !pointed
      : JSON.stringify(operand) === JSON.stringify(other.operand) &&
        !(operand?.kind === "label" && moved(operand.label));
}

/**
 * Line up two placed builds of one program by what can be noticed from outside: visible accesses,
 * calls and the ends of blocks. Between two of those only the total time counts, so what differs
 * there is one replacement. A read that crosses a page in both or in neither counts as the longer
 * one on both sides.
 * @returns The replacements, or undefined when the builds do not have the same blocks and accesses.
 * @example const edits = replacements(today.layout.program, trial.layout.program);
 */
export function replacements(
  before: MachineProgram,
  after: MachineProgram,
): readonly KnownValueEdit[] | undefined {
  const edits: KnownValueEdit[] = [];
  const samePage = samePageIn(before, after);
  const [oldStretches, newStretches] = [stretchesIn(before), stretchesIn(after)];
  const sameTime = (a: MachineInstruction, b: MachineInstruction) =>
    a.opcode === b.opcode &&
    a.mode === b.mode &&
    (a.mode === "relative"
      ? same(a, b)
      : a.cost.minCycles === b.cost.minCycles &&
        a.cost.maxCycles === b.cost.maxCycles &&
        (!varies(a) || samePage(a, b)));
  const bodies = new Map([after.startup, ...after.functions].map((fn) => [fn.id, fn]));
  if (bodies.size !== before.functions.length + 1) return undefined;
  for (const { id, blocks } of [before.startup, ...before.functions]) {
    const next = new Map(bodies.get(id)?.blocks.map((block) => [block.label, block]));
    if (next.size !== blocks.length) return undefined;
    for (const { label, instructions } of blocks) {
      const old = oldStretches(instructions);
      const now = newStretches(next.get(label)?.instructions ?? []);
      if (old.length !== now.length) return undefined;
      let index = 0;
      for (const [at, was] of old.entries()) {
        const is = now[at]!;
        const both = Math.min(was.length, is.length);
        let [front, back] = [0, 0];
        while (back < both && sameTime(was.at(-1 - back)!, is.at(-1 - back)!)) back += 1;
        while (front < both - back && sameTime(was[front]!, is[front]!)) front += 1;
        if (front + back < Math.max(was.length, is.length)) {
          // Something new without anything old in its place is judged together with a neighbour.
          if (front + back === was.length && front > 0) front -= 1;
          else if (front + back === was.length && back > 0) back -= 1;
          const reads = is.filter(varies);
          const alike = was.filter(varies).every((one, nth) => samePage(one, reads[nth] ?? one));
          const longest = (one: MachineInstruction): MachineInstruction =>
            varies(one) ? { ...one, cost: { ...one.cost, minCycles: one.cost.maxCycles } } : one;
          const replaced = was.slice(front, was.length - back);
          edits.push({
            functionId: id,
            block: label,
            index: index + front,
            before: alike ? replaced.map(longest) : replaced,
            after: is.slice(front, is.length - back),
          });
        }
        index += was.length;
      }
    }
  }
  return edits;
}

/** What the build does to the chosen one, after what comes too late has been taken out. */
interface Changes {
  /** Changed blocks by their label. */
  readonly blocks: Map<string, MachineBlock>;
  /** Functions that keep their address. */
  readonly functions: Set<string>;
  /** Whether data may get another address. */
  dataMoves: boolean;
}

/**
 * Leave out what makes something late, and nothing else.
 *
 * `speed` allows no stretch to take longer; the other modes follow the rule for a changed shape.
 * Data that moved goes back first, because a read may cross a page now. After that a stretch that
 * takes longer asks for the homes of its block. Where no stretch takes longer a jump crosses a
 * page, so the function keeps its address, and then all its homes. Holding one function moves
 * every other one behind it, so only the first is held at a time.
 * @returns Whether nothing is late, or undefined when leaving out more cannot help.
 */
function leaveOutLate(
  before: MachineProgram,
  after: MachineProgram,
  mode: Mode,
  timed: ReadonlySet<string>,
  changes: Changes,
): boolean | undefined {
  const { blocks, functions } = changes;
  const edits = replacements(before, after);
  if (edits === undefined) return undefined;
  const rule = { size: mode === "size", timed, late: new Map() };
  const late = slowerFunctions(before, after, edits, mode === "speed", [], rule);
  const clocks = (code: readonly MachineInstruction[], which: "minCycles" | "maxCycles") =>
    code.reduce((sum, { cost }) => sum + cost[which], 0);
  /** Let some blocks keep their homes; whether that is anything new. */
  const keepHomes = (some: readonly KnownValueEdit[]) =>
    some.filter(({ block }) => blocks.delete(block)).length > 0;
  if (late.length === 0) return true;
  if (changes.dataMoves) {
    changes.dataMoves = false;
    return false;
  }
  const place = new Map(after.functions.map(({ id, origin }) => [id, origin ?? 0]));
  let progress = false;
  const jumping: string[] = [];
  for (const id of late) {
    const own = edits.filter(({ functionId }) => functionId === id);
    const longer = own.filter(
      (edit) => clocks(edit.after, "maxCycles") > clocks(edit.before, "minCycles"),
    );
    if (keepHomes(longer)) progress = true;
    else if (functions.has(id)) progress = keepHomes(own) || progress;
    else if (place.has(id)) jumping.push(id);
  }
  const [first] = jumping.sort((a, b) => place.get(a)! - place.get(b)!);
  if (first !== undefined) functions.add(first);
  return progress || first !== undefined ? false : undefined;
}

/**
 * Build the chosen program once more with values kept in registers within each block.
 *
 * It starts from the lowered program of the build that won, so the search never sees this step and
 * no recipe has to know it. The new build is proved against that lowered program. When something
 * is late, only that is left out and the rest is built again. The result takes the place of
 * the chosen build only when the mode's own rule prefers it. `speed` also takes it where no time
 * is known and it is proved to be slower nowhere and faster somewhere.
 * @param chosen The build that would be published, what it was made from, and its mode.
 * @returns The better build, or undefined when the chosen one stays.
 * @example const better = registerValuesBuild({ pipeline, original, shared, mode });
 */
export function registerValuesBuild(chosen: ChosenBuild): RegisterValuesBuild | undefined {
  const { mode, pipeline: base, shared: today } = chosen;
  const { shared: original } = chosen.original;
  const { profile, lowered } = base;
  if (mode === "none" || !isPalKernalPrg(profile)) return undefined;
  const { program: placed } = original.layout;
  const kept = keptHomes(lowered);
  const blocks = chooseBlockRegisters(lowered.program, kept, mode === "speed", profile.cpu);
  const changes: Changes = { blocks, functions: new Set(), dataMoves: true };
  const all = [placed.startup, ...placed.functions].map(({ id }) => id);
  const timed = mode === "size" ? timedFunctions(placed) : new Set(all);
  // Around the changed blocks, reusing known values ends as it did before.
  const altered = lowered.program.functions.filter((fn) =>
    fn.blocks.some(({ label }) => blocks.has(label)),
  );
  const withheld = [...chosen.original.withheld].filter((place) => {
    const [fn, block] = place.split("\0");
    return block === undefined ? altered.every(({ id }) => id !== fn) : !blocks.has(block);
  });
  const later = laterEdits(base, original);
  if (blocks.size === 0 || later === undefined) return undefined;
  let bound: BoundBuild | undefined;
  let size = -1;
  for (let attempt = 0; attempt < KNOWN_VALUE_ATTEMPTS; attempt += 1) {
    // Storage is closed again only when other blocks take part, not when a function just stays.
    if (size !== blocks.size) bound = withRegisterValues(base, kept, blocks, placed);
    size = blocks.size;
    const build = bound && placedAgain(base, original, bound, changes, later);
    if (build === undefined) return undefined;
    const { shared } = build;
    const inTime = leaveOutLate(placed, shared.layout.program, mode, timed, changes);
    if (inTime === undefined) return undefined;
    if (!inTime) continue;
    if (!keepsKnownPaths(vectorOf(original), vectorOf(shared))) return undefined;
    return finished(build, today, mode, withheld);
  }
  return undefined;
}

const vectors = new WeakMap<Shared, SizeCostVector>();
/** Everything a build costs, its known times included. One build is compared several times. */
function vectorOf(build: Shared): SizeCostVector {
  const vector = vectors.get(build) ?? sizeCostVector(build.layout, build.certificate.certificate);
  vectors.set(build, vector);
  return vector;
}

/** Reuse known values and shorten the shape, as for any other build, and compare with today's. */
function finished(
  { pipeline, shared: plain }: ClosedBuild,
  today: Shared,
  mode: Exclude<Mode, "none">,
  withheld: Iterable<string>,
): RegisterValuesBuild | undefined {
  const costOf = (build: Shared) => choiceCost(mode, vectorOf(build), build.layout);
  /** Why the mode prefers one build to another: its own rule, or in `speed` a faster place. */
  const preferred = (
    left: Shared,
    right: Shared,
  ): { readonly faster?: FasterPlace } | undefined => {
    if (!keepsKnownPaths(vectorOf(right), vectorOf(left))) return undefined;
    const { kind } = compareOptimizationCosts(mode, costOf(left), costOf(right));
    if (kind === "less") return {};
    if (kind === "greater" || mode !== "speed") return undefined;
    // No known time tells them apart. Then the proof has to hold that also chooses known values.
    const [before, after] = [right.layout.program, left.layout.program];
    const edits = replacements(before, after);
    const faster = edits && provedFasterPlace(before, after, edits);
    return faster && { faster };
  };
  let shared = plain;
  const steps: RegisterValuesBuild["steps"][number][] = [];
  let suffix = ":register-values";
  /** Name the build that is there now, and start the name of what comes after it. */
  const name = (build: Shared, next: string, proof?: C64FunctionOrderProof) => {
    steps.push({ suffix, cost: costOf(build), ...(proof && { functionOrder: proof }) });
    suffix = next;
  };
  const known = knownValuesEntrant({ pipeline, shared }, withheld);
  if (known !== undefined && preferred(known.shared, shared) !== undefined) {
    shared = known.shared;
    suffix += ":known-values";
    if (known.unordered !== undefined) name(known.unordered, ":function-order");
  }
  const order = steps.length === 0 ? undefined : known?.functionOrder;
  const shape = finalShape({ pipeline, shared, mode });
  if (shape !== undefined) {
    if (order !== undefined) name(shared, "", order);
    shared = shape.shared;
    suffix += shape.suffix;
  }
  const { faster } = preferred(shared, today) ?? { faster: null };
  if (faster === null) return undefined;
  name(shared, "", shape === undefined ? order : undefined);
  const { layout, certificate } = shared;
  const input = { layout, certificate: certificate.certificate, profile: pipeline.profile };
  const serialization = serializeAcme(input);
  return serialization.kind === "complete"
    ? { pipeline, shared, serialization, steps, ...(faster && { faster }) }
    : undefined;
}

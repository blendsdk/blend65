import type { TargetProfile } from "../target/profile.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import type { C64LayoutResult } from "./c64-layout.js";
import { selectC64KernalFacts } from "../profile/c64-kernal.js";
import { machineSuccessors } from "../machine/lower-control.js";
import { C64_FIRMWARE_EFFECTS } from "../target/c64-firmware-effects.js";
import { c64MmioRangeOverlaps } from "../target/c64-mmio-mirrors.js";
import { loadedRoutingIntact } from "../target/c64-loaded-firmware-routing.js";
import { blockBytes, functionBytes } from "./c64-layout-objects.js";

type CompleteLayout = Extract<C64LayoutResult, { readonly kind: "complete" }>;

/** One physical taken-branch outcome made strictly cheaper by relocation. */
export interface C64FasterBranch {
  /** Unchanged identity of the owning function. */
  readonly functionId: string;
  /** Unchanged identity of the owning block. */
  readonly blockLabel: string;
  /** Instruction index, or the number of instructions for a structured exit. */
  readonly instructionIndex: number;
  /** Unchanged physical branch opcode. */
  readonly opcode: string;
  /** Only a taken relative branch has a page-dependent price. */
  readonly outcome: "taken";
  /** Address of the branch opcode before relocation. */
  readonly beforeAddress: number;
  /** Address of the branch opcode after relocation. */
  readonly afterAddress: number;
  /** Resolved branch destination before relocation. */
  readonly beforeTarget: number;
  /** Resolved branch destination after relocation. */
  readonly afterTarget: number;
  /** Exact nominal clocks for the old taken outcome, not a trip-count estimate. */
  readonly beforeCycles: number;
  /** Exact nominal clocks for the relocated taken outcome. */
  readonly afterCycles: number;
}

/** Placement-local explanation; it supplies no absolute whole-program bound. */
export interface C64FunctionOrderProof {
  /** Original physical order, including startup, pinned and zero-byte bodies. */
  readonly beforeOrder: readonly string[];
  /** Proposed physical order over exactly the same bodies. */
  readonly afterOrder: readonly string[];
  /** Count includes every physical branch in startup, helpers and handlers. */
  readonly branchesChecked: number;
  /** Nonempty exact improvements; every other outcome was checked no worse. */
  readonly fasterBranches: readonly C64FasterBranch[];
}

/** Include startup in evidence even though it never belongs to a movable run. */
function functionOrderBodies(program: MachineProgram): readonly MachineFunction[] {
  return [program.startup, ...program.functions].sort((a, b) => a.origin! - b.origin!);
}

/** Addresses observed as data cannot move without a separate value/indirection proof. */
export function functionOrderObservedLabels(program: MachineProgram): ReadonlySet<string> {
  const observed = new Set<string>();
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks)
      for (const instruction of block.instructions) {
        const operand = instruction.operand;
        const control =
          instruction.mode === "relative" ||
          ((instruction.opcode === "jsr" || instruction.opcode === "jmp") &&
            instruction.mode === "absolute");
        if (operand?.kind === "label" && !control) observed.add(operand.label);
        for (const { address } of instruction.memory)
          if (address.kind === "symbolic") observed.add(address.label);
      }
  return observed;
}

/**
 * Identify bodies whose existing address or adjacency is not an optional choice.
 * Code-address data observations are pinned conservatively, preserving indexed
 * page costs and derived pointer values without guessing runtime indices.
 * @param layout Actual closed placement.
 * @param ownSlot Data slot the caller is still placing, so the code beside it is free to change.
 * @returns Function identities, including startup, that must keep their origins.
 * @example c64FunctionOrderPins(layout).has(layout.program.startup.id)
 */
export function c64FunctionOrderPins(
  layout: CompleteLayout,
  ownSlot?: string,
): ReadonlySet<string> {
  const { program } = layout;
  const owners = new Map<string, string>();
  const pins = new Set([
    program.startup.id,
    program.c64Startup?.mainLabel ?? program.functions[0]?.id ?? "",
  ]);
  for (const fn of [program.startup, ...program.functions]) {
    owners.set(fn.id, fn.id);
    for (const block of fn.blocks) owners.set(block.label, fn.id);
  }
  for (const label of functionOrderObservedLabels(program)) {
    const owner = owners.get(label);
    if (owner !== undefined) pins.add(owner);
  }
  for (const fn of [program.startup, ...program.functions]) {
    const placement = fn.placement;
    const bytes = functionBytes(fn);
    if (
      fn.origin === undefined ||
      bytes === null ||
      bytes <= 0 ||
      placement?.at != null ||
      (placement?.align ?? 1) > 1 ||
      placement?.noCross != null ||
      placement?.region != null ||
      fn.nmiPublicationEntry === true ||
      (fn.sourceFunction !== undefined && fn.executionContext === undefined) ||
      (fn.executionContext !== undefined && fn.executionContext.domain !== "main") ||
      fn.mayReorderRasterMain === true ||
      fn.blocks.some((block) =>
        block.instructions.some(({ opcode }) =>
          ["nop", "sei", "cli", "sed", "cld", "php", "plp", "rti"].includes(opcode),
        ),
      )
    )
      pins.add(fn.id);
    for (const block of fn.blocks) {
      const end = block.terminator;
      if (end.kind !== "fallthrough" && !(end.kind === "jump" && end.continuation === true))
        continue;
      const target = owners.get(end.target);
      if (target !== undefined && target !== fn.id) {
        pins.add(fn.id);
        pins.add(target);
      }
    }
    for (const interval of layout.intervals)
      if (
        interval.kind !== "code" &&
        interval.kind !== "fill" &&
        interval.id !== ownSlot &&
        (fn.origin === interval.end + 1 ||
          (fn.origin !== undefined && bytes !== null && fn.origin + bytes === interval.start))
      )
        pins.add(fn.id);
  }
  return pins;
}

/** One physical branch, keyed independently of function-array order. */
interface FunctionOrderBranch {
  readonly functionId: string;
  readonly blockLabel: string;
  readonly instructionIndex: number;
  readonly opcode: string;
  readonly address: number;
  readonly target: number;
  readonly taken: number;
  readonly notTaken: number;
}

/** Resolve every actual physical branch, including inline instructions and long skips. */
function functionOrderBranches(
  program: MachineProgram,
): ReadonlyMap<string, FunctionOrderBranch> | undefined {
  const functions = [program.startup, ...program.functions];
  const labels = new Map<string, number>();
  for (const fn of functions) {
    if (fn.origin === undefined) return;
    labels.set(fn.id, fn.origin);
    for (const block of fn.blocks) {
      if (block.origin === undefined || labels.has(block.label)) return;
      labels.set(block.label, block.origin);
    }
  }
  const result = new Map<string, FunctionOrderBranch>();
  const add = (
    fn: MachineFunction,
    block: MachineBlock,
    index: number,
    pc: number,
    opcode: string,
    target: number | undefined,
    notTaken: number,
  ) => {
    if (
      target === undefined ||
      !Number.isSafeInteger(target) ||
      pc < 0 ||
      pc + 2 > 0xffff ||
      target < 0 ||
      target > 0xffff ||
      target - pc - 2 < -128 ||
      target - pc - 2 > 127
    )
      return false;
    result.set(`${fn.id}\0${block.label}\0${index}`, {
      functionId: fn.id,
      blockLabel: block.label,
      instructionIndex: index,
      opcode,
      address: pc,
      target,
      notTaken,
      taken: 3 + (Math.floor((pc + 2) / 256) === Math.floor(target / 256) ? 0 : 1),
    });
    return true;
  };
  for (const fn of functions)
    for (const block of fn.blocks) {
      let pc = block.origin!;
      for (const [index, instruction] of block.instructions.entries()) {
        if (instruction.mode === "relative") {
          const operand = instruction.operand;
          const target =
            operand?.kind === "label"
              ? labels.get(operand.label)
              : operand?.kind === "absolute"
                ? operand.value
                : undefined;
          if (
            !add(
              fn,
              block,
              index,
              pc,
              instruction.opcode,
              target === undefined
                ? undefined
                : target + (operand?.kind === "label" ? (operand.offset ?? 0) : 0),
              2,
            )
          )
            return;
        }
        pc += instruction.cost.bytes;
      }
      const end = block.terminator;
      if (end.kind === "fallthrough" && labels.get(end.target) !== pc) return;
      if (end.kind === "branch" || end.kind === "long-branch") {
        const target = end.kind === "branch" ? end.target : end.fallthrough;
        if (
          labels.get(end.fallthrough) !== pc + (end.kind === "branch" ? 2 : 5) ||
          !add(
            fn,
            block,
            block.instructions.length,
            pc,
            end.opcode,
            labels.get(target),
            end.kind === "branch" ? 2 : 5,
          )
        )
          return;
      }
    }
  return result;
}

/** Compare all outcomes; a weighted gain never pays for a slower cold branch. */
function functionOrderChanges(before: MachineProgram, after: MachineProgram) {
  const original = functionOrderBranches(before),
    proposed = functionOrderBranches(after);
  if (original === undefined || proposed === undefined || original.size !== proposed.size) return;
  const faster: C64FasterBranch[] = [];
  let slower = false;
  for (const [key, a] of original) {
    const b = proposed.get(key);
    if (b === undefined || a.opcode !== b.opcode || b.notTaken > a.notTaken) return;
    if (b.taken > a.taken) slower = true;
    else if (b.taken < a.taken)
      faster.push(
        Object.freeze({
          functionId: a.functionId,
          blockLabel: a.blockLabel,
          instructionIndex: a.instructionIndex,
          opcode: a.opcode,
          outcome: "taken",
          beforeAddress: a.address,
          afterAddress: b.address,
          beforeTarget: a.target,
          afterTarget: b.target,
          beforeCycles: a.taken,
          afterCycles: b.taken,
        }),
      );
  }
  return { faster, slower, checked: original.size };
}

/**
 * Firmware observes encoded code even when source never names those addresses.
 * Check every dependency intersecting code, including unmoved code whose call
 * operands may change. The final-image proof refuses unresolved marker bytes.
 */
function firmwarePlacementSafe(program: MachineProgram): boolean {
  const code = [program.startup, ...program.functions].flatMap((fn) =>
    fn.blocks.map((block) => ({ start: block.origin!, length: blockBytes(block)! })),
  );
  const states = [
    ...new Map(
      C64_FIRMWARE_EFFECTS.flatMap(({ routingState }) => routingState).map(
        (state) => [`${state.start}:${state.end}`, state] as const,
      ),
    ).values(),
  ].filter((state) =>
    code.some((range) => c64MmioRangeOverlaps(range.start, range.length, state.start, state.end)),
  );
  return states.length === 0 || loadedRoutingIntact(program, states, () => true);
}

/**
 * Authenticate an equal-envelope relocation before source observers accept it.
 * Non-control symbolic code addresses are pinned, preserving other effective
 * address expressions and indexed page behavior.
 * @param before Accepted closed placement.
 * @param after Proposed relocation of whole unchanged bodies.
 * @param profile Exact selected platform.
 * @param ownSlot Data slot whose neighbours may change, as for the pins.
 * @returns A strict pointwise branch improvement, or no proof.
 * @example const proof = proveC64FunctionOrder(before, after, profile);
 */
export function proveC64FunctionOrder(
  before: CompleteLayout,
  after: CompleteLayout,
  profile: TargetProfile,
  ownSlot?: string,
): C64FunctionOrderProof | undefined {
  if (
    selectC64KernalFacts(profile.id) === null ||
    before.intervals !== after.intervals ||
    before.loadRange !== after.loadRange ||
    before.spriteBlocks !== after.spriteBlocks ||
    before.program.startup !== after.program.startup ||
    before.program.data !== after.program.data ||
    before.program.functions.length !== after.program.functions.length
  )
    return;
  const pins = c64FunctionOrderPins(before, ownSlot);
  const next = new Map(after.program.functions.map((fn) => [fn.id, fn]));
  if (next.size !== before.program.functions.length) return;
  const occupied = (program: MachineProgram) => {
    const bytes = new Set<number>();
    for (const fn of [program.startup, ...program.functions])
      for (const block of fn.blocks) {
        const size = blockBytes(block);
        if (size === null || block.origin === undefined) return;
        for (let at = block.origin; at < block.origin + size; at++) {
          if (at < 0 || at > 0xffff || bytes.has(at)) return;
          bytes.add(at);
        }
      }
    return bytes;
  };
  for (const fn of before.program.functions) {
    const other = next.get(fn.id);
    if (
      other === undefined ||
      fn.origin === undefined ||
      other.origin === undefined ||
      (pins.has(fn.id) && fn.origin !== other.origin) ||
      fn.blocks.length !== other.blocks.length
    )
      return;
    const delta = other.origin - fn.origin;
    if (
      !fn.blocks.every((block, index) => {
        const actual = other.blocks[index]!;
        return (
          block.label === actual.label &&
          block.origin! + delta === actual.origin &&
          block.instructions === actual.instructions &&
          block.terminator === actual.terminator
        );
      })
    )
      return;
  }
  const a = occupied(before.program),
    b = occupied(after.program);
  if (a === undefined || b === undefined || a.size !== b.size || [...a].some((at) => !b.has(at)))
    return;
  const changes = functionOrderChanges(before.program, after.program);
  if (changes === undefined || changes.slower || changes.faster.length === 0) return;
  if (!firmwarePlacementSafe(after.program)) return;
  return Object.freeze({
    beforeOrder: Object.freeze(functionOrderBodies(before.program).map(({ id }) => id)),
    afterOrder: Object.freeze(functionOrderBodies(after.program).map(({ id }) => id)),
    branchesChecked: changes.checked,
    fasterBranches: Object.freeze(changes.faster),
  });
}

/** Positive preference weights only; neither back edges nor facts mint timing bounds. */
function functionOrderWeights(program: MachineProgram): ReadonlyMap<string, bigint> {
  const result = new Map<string, bigint>();
  for (const fn of program.functions) {
    const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
    const regions = new Map<string, { start: number; end: number }>();
    for (const block of fn.blocks)
      for (const target of machineSuccessors(block)) {
        const destination = blocks.get(target);
        if (
          destination?.origin !== undefined &&
          block.origin !== undefined &&
          destination.origin <= block.origin
        )
          regions.set(target, { start: destination.origin, end: block.origin });
      }
    const mapped = new Map(
      (fn.cycleBlocks ?? fn.observerBlocks)?.map(([source, labels]) => [source.id, labels]),
    );
    for (const block of fn.blocks) {
      let value = 1n;
      for (const { start, end } of regions.values())
        if (block.origin! >= start && block.origin! <= end) value *= 10n;
      for (const fact of program.cycleLoops ?? []) {
        if (
          fact.function.id !== fn.sourceFunction ||
          fact.tripDomain.minimum !== fact.tripDomain.maximum
        )
          continue;
        const labels = [fact.header.id, ...fact.members].flatMap((id) => mapped.get(id) ?? [id]);
        if (labels.includes(block.label)) value *= BigInt(Math.max(1, fact.tripDomain.maximum));
      }
      result.set(`${fn.id}\0${block.label}`, value);
    }
  }
  return result;
}

/**
 * Try at most two strict pointwise-improving whole-function insertions.
 * The old order wins every tie. No instruction, gap, data interval or storage
 * certificate changes; source and published-cost checks remain with the caller.
 * @param layout Actual final incumbent.
 * @param profile Selected C64 profile.
 * @param ownSlot Data slot the caller is still placing. Only an order that is placed and checked
 * again from the start may use it; a published layout keeps every neighbour.
 * @returns One proved alternative or no change.
 * @example const trial = tryC64FunctionOrder(layout, profile);
 */
export function tryC64FunctionOrder(
  layout: CompleteLayout,
  profile: TargetProfile,
  ownSlot?: string,
): { readonly layout: CompleteLayout; readonly proof: C64FunctionOrderProof } | undefined {
  const pins = c64FunctionOrderPins(layout, ownSlot),
    weights = functionOrderWeights(layout.program);
  const score = (program: MachineProgram) => {
    const branches = functionOrderBranches(program);
    if (branches === undefined) return;
    let value = 0n;
    for (const branch of branches.values())
      value +=
        BigInt(branch.taken - 3) *
        (weights.get(`${branch.functionId}\0${branch.blockLabel}`) ?? 1n);
    return value;
  };
  let current = layout,
    bestScore = score(layout.program);
  if (bestScore === undefined || bestScore === 0n) return;
  for (let round = 0; round < 2; round++) {
    const bodies = functionOrderBodies(current.program),
      groups: MachineFunction[][] = [];
    let group: MachineFunction[] = [];
    for (const fn of bodies) {
      if (
        pins.has(fn.id) ||
        (group.length > 0 && group.at(-1)!.origin! + functionBytes(group.at(-1)!)! !== fn.origin)
      ) {
        if (group.length > 1) groups.push(group);
        group = [];
      }
      if (!pins.has(fn.id)) group.push(fn);
    }
    if (group.length > 1) groups.push(group);
    let winner: CompleteLayout | undefined;
    for (const items of groups)
      for (let from = 0; from < items.length; from++)
        for (let to = 0; to < items.length; to++) {
          if (from === to) continue;
          const order = [...items];
          order.splice(to, 0, order.splice(from, 1)[0]!);
          let origin = items[0]!.origin!;
          const moved = new Map(
            order.map((fn) => {
              const delta = origin - fn.origin!;
              const next =
                delta === 0
                  ? fn
                  : Object.freeze({
                      ...fn,
                      origin,
                      blocks: Object.freeze(
                        fn.blocks.map((block) =>
                          Object.freeze({ ...block, origin: block.origin! + delta }),
                        ),
                      ),
                    });
              origin += functionBytes(fn)!;
              return [fn.id, next] as const;
            }),
          );
          const trial = Object.freeze({
            ...current,
            program: Object.freeze({
              ...current.program,
              functions: Object.freeze(
                current.program.functions.map((fn) => moved.get(fn.id) ?? fn),
              ),
            }),
          });
          const value = score(trial.program);
          if (value === undefined || value >= bestScore) continue;
          if (proveC64FunctionOrder(current, trial, profile, ownSlot) === undefined) continue;
          winner = trial;
          bestScore = value;
        }
    if (winner === undefined) break;
    current = winner;
  }
  if (current === layout) return;
  const proof = proveC64FunctionOrder(layout, current, profile, ownSlot);
  return proof === undefined ? undefined : Object.freeze({ layout: current, proof });
}

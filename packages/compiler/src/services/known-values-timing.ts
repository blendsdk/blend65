import { arrivesInTime, longestInTime, mayShow, rasterPoll } from "../machine/branch-order-cost.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { blocksByName, reachableFrom, transferLabels } from "../machine/control-walk.js";
import { machineSuccessors } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import type { EdgeChange } from "../machine/branch-order-cost.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { placedEdges } from "./entry-cycle-edges.js";
import { createC64Startup } from "../layout/startup.js";
import { selectTargetProfile } from "../target/profile.js";
import { isDeepStrictEqual } from "node:util";

/**
 * Authenticate configuration reads against the startup/restoration constructor,
 * without importing source initializer instructions into its expected prefixes.
 * Origin, not a register-address list, supplies the exemption. Reads in cycles
 * remain strict even when their instruction matches the constructor.
 */
function startupConfigurationReads(program: MachineProgram): {
  readonly captures: ReadonlySet<MachineInstruction>;
  readonly loopReads: ReadonlySet<MachineInstruction>;
} {
  const captures = new Set<MachineInstruction>();
  const loopReads = new Set<MachineInstruction>();
  const result = { captures, loopReads };
  const input = program.c64Startup;
  const selected = selectTargetProfile(program.storageProfileId ?? "");
  if (input === undefined || selected.kind !== "complete") return result;
  const expected = createC64Startup({
    ...input,
    profile: selected.profile,
    initializerLabels: [],
    initializers: [],
  });
  if (
    expected.kind !== "complete" ||
    program.startup.id !== expected.startup.id ||
    program.startup.sourceFunction !== undefined
  )
    return result;
  const blocks = new Map(program.startup.blocks.map((block) => [block.label, block]));
  const expectedBlocks = new Map(expected.startup.blocks.map((block) => [block.label, block]));
  /** A path back to the same block can repeat its configuration observation. */
  const loops = (start: string, graph: ReadonlyMap<string, MachineBlock>): boolean => {
    const pending = [...machineSuccessors(graph.get(start)!)];
    const seen = new Set<string>();
    while (pending.length) {
      const label = pending.pop()!;
      const target = label === program.startup.id ? program.startup.blocks[0]!.label : label;
      if (target === start) return true;
      if (seen.has(target)) continue;
      seen.add(target);
      const block = graph.get(target);
      if (block !== undefined) pending.push(...machineSuccessors(block));
    }
    return false;
  };
  for (const block of expected.startup.blocks) {
    const actual = blocks.get(block.label);
    if (actual === undefined) continue;
    const loop = loops(actual.label, blocks) || loops(block.label, expectedBlocks);
    for (let at = 0; at < block.instructions.length; at++) {
      const instruction = block.instructions[at]!;
      const current = actual.instructions[at];
      if (current === undefined || !isDeepStrictEqual(instruction, current)) break;
      if (
        current.source === null &&
        (current.observerOrigins?.length ?? 0) === 0 &&
        current.memory.some((effect) => effect.kind === "read")
      )
        (loop ? loopReads : captures).add(current);
    }
  }
  return result;
}

/** Reuse the established exact poll; do not infer any additional wait shape. */
function recognisedWait(fn: MachineFunction): MachineBlock | undefined {
  const block = rasterPoll(fn);
  return block?.terminator.kind === "branch" && block.terminator.target === block.label
    ? block
    : undefined;
}

/**
 * Cold volatile reads must be proved ordinary RAM, not merely absent from a
 * device list. The cooperative mapping shows RAM at BASIC's address, but this
 * list leaves $A000-$BFFF out; RAM beneath I/O and KERNAL is never visible.
 * Unbounded nonvolatile SFA/data pointers are not themselves device observations.
 */
function clockRead(
  i: MachineInstruction,
  labels: ReadonlyMap<string, number>,
  pc: number,
): boolean {
  const volatile =
    i.memory.some((m) => m.kind === "read" && m.volatile) ||
    (["inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode) &&
      i.mode !== "accumulator" &&
      i.memory.some((m) => m.volatile));
  const fixed = [
    "absolute",
    "absolute-x",
    "absolute-y",
    "zero-page",
    "zero-page-x",
    "zero-page-y",
  ].includes(i.mode);
  if (!volatile && !fixed) return false;
  const accesses = instructionAccessEnvelope({ cpu: NMOS_6510, instruction: i, pc, labels });
  if (accesses === null) return volatile;
  const reads = accesses.filter(
    (access) => access.kind === "read" && (access.role === "data" || access.role === "dummy"),
  );
  if (volatile && reads.length === 0) return true;
  return reads.some((access) =>
    access.ranges.some(({ start, end }) =>
      volatile
        ? !(start >= 0x0400 && (end < 0xa000 || (start >= 0xc000 && end < 0xd000)))
        : start <= 0xdfff && end >= 0xd000,
    ),
  );
}

/**
 * Find every read of something that changes by itself, such as the raster line, a timer or a
 * joystick. What start-up reads once to restore it later is left out.
 * @returns The block and the place of each reading instruction.
 * @example const waits = clockReads(program).some(([block]) => loop.has(block));
 */
export function clockReads(program: MachineProgram): readonly (readonly [MachineBlock, number])[] {
  const bodies = [program.startup, ...program.functions];
  const { captures } = startupConfigurationReads(program);
  const labels = new Map(program.cycleData);
  for (const [name, { origin }] of blocksByName(bodies))
    if (origin !== undefined) labels.set(name, origin);
  return bodies.flatMap(({ blocks }) =>
    blocks.flatMap((block) => {
      let pc = block.origin ?? NaN;
      return block.instructions.flatMap((i, at) => {
        const found = !captures.has(i) && clockRead(i, labels, pc);
        pc += i.cost.bytes;
        return found ? [[block, at] as const] : [];
      });
    }),
  );
}

type TimingMode = "cold" | "raster" | "strict";
/** Every attempt is compared with the same first program, so its answer is kept. */
const timingModes = new WeakMap<MachineProgram, TimingMode>();

/** Classify the complete program, including helper bodies and startup. */
function timingMode(program: MachineProgram): TimingMode {
  const mode = timingModes.get(program) ?? deriveTimingMode(program);
  timingModes.set(program, mode);
  return mode;
}

function deriveTimingMode(program: MachineProgram): TimingMode {
  const bodies = [program.startup, ...program.functions];
  if (
    startupConfigurationReads(program).loopReads.size > 0 ||
    (program.cycleSource?.interruptRoutes?.length ?? 0) > 0 ||
    program.cycleSource?.roots.some((root) => root.kind === "interrupt") ||
    bodies.some(
      (fn) =>
        fn.executionContext !== undefined &&
        (fn.executionContext.domain !== "main" ||
          fn.executionContext.irq > 0 ||
          fn.executionContext.nmi > 0),
    )
  )
    return "strict";
  const owners = new Map(
    bodies.flatMap((fn) => [
      [fn.id, fn] as const,
      ...fn.blocks.map((block) => [block.label, fn] as const),
    ]),
  );
  const waits = new Map(bodies.map((fn) => [fn, recognisedWait(fn)]));
  const polls = new Set(waits.values());
  if (clockReads(program).some(([block, at]) => at > 0 || !polls.has(block))) return "strict";
  const code = bodies.flatMap((owner) =>
    owner.blocks.flatMap(({ origin: start, instructions, terminator: end }) => {
      if (start === undefined) return [];
      const width = end.kind === "return" ? 1 : "cost" in end ? end.cost.bytes : 0;
      return [
        { start, end: start + instructions.reduce((n, i) => n + i.cost.bytes, width), owner },
      ];
    }),
  );
  const calls = new Set<MachineFunction>();
  const reaches = new Map(bodies.map((fn) => [fn, new Set<MachineFunction>()]));
  for (const fn of bodies)
    for (const block of fn.blocks) {
      for (const target of machineSuccessors(block)) {
        const owner = owners.get(target);
        if (owner === undefined) return "strict";
        reaches.get(fn)!.add(owner);
      }
      for (const i of block.instructions) {
        if (i.opcode !== "jsr" && i.opcode !== "jmp") continue;
        const numeric =
          i.mode === "absolute" && i.operand?.kind === "absolute" ? i.operand.value : undefined;
        const destinations =
          numeric === undefined
            ? transferLabels(i, block).map((label) => owners.get(label))
            : code
                .filter(({ start, end }) => numeric >= start && numeric < end)
                .map(({ owner }) => owner);
        if (destinations.length === 0) return "strict";
        for (const owner of destinations) {
          if (owner === undefined) return "strict";
          reaches.get(fn)!.add(owner);
          if (i.opcode === "jsr") calls.add(owner);
        }
      }
    }
  // A called wait resets elapsed time inside a different body. Do not carry
  // caller savings across it; tails and wrappers receive the same strict rule.
  for (const fn of reachableFrom(calls, (called) => reaches.get(called)!))
    if (waits.get(fn) !== undefined) return "strict";
  return [...polls].some((poll) => poll !== undefined) ? "raster" : "cold";
}

/** How a change of order or shared code may move the times of each function. */
export interface ShapeTiming {
  /** Whether `size` chooses: then a single route may get longer, but not the longest one. */
  readonly size: boolean;
  /** Functions whose times count; the others may get slower. */
  readonly timed: ReadonlySet<string>;
  /** Clocks by which a block's first store can come later without its end coming later. */
  readonly late: ReadonlyMap<string, number>;
}

/** Taken inline branch clocks are repriced at their actual instruction address. */
function inlineClocks(
  i: MachineInstruction,
  pc: number,
  labels: ReadonlyMap<string, MachineBlock>,
): number | undefined {
  const operand = i.operand;
  const base =
    operand?.kind === "label" && operand.addressByte === undefined
      ? labels.get(operand.label)?.origin
      : operand?.kind === "absolute"
        ? operand.value
        : undefined;
  const target =
    base === undefined ? undefined : base + (operand?.kind === "label" ? (operand.offset ?? 0) : 0);
  return target === undefined || !Number.isSafeInteger(target) || target < 0 || target > 0xffff
    ? undefined
    : (pc + 2) >> 8 === target >> 8
      ? 3
      : 4;
}

/**
 * Adapt paired instruction windows to the existing longest-route deadline check.
 * Only cold code may ignore local clock changes. Exact raster waits use the
 * deadline rule. Other time-dependent programs require every edge and every
 * replacement window to be no slower, even if another window could compensate.
 * @example knownValuesTimingSafe(before, placed, edits)
 */
export function knownValuesTimingSafe(
  before: MachineProgram,
  after: MachineProgram,
  edits: readonly KnownValueEdit[],
): boolean {
  return slowerFunctions(before, after, edits).length === 0;
}

/** One place in a block that takes less time than before, whichever way control leaves it. */
export interface FasterPlace {
  /** Unchanged identity of the owning function. */
  readonly functionId: string;
  /** Unchanged identity of the block. */
  readonly blockLabel: string;
  /** Instruction in the new block, or the number of its instructions for an exit. */
  readonly instructionIndex: number;
  /** Fewest cycles the old code takes here. */
  readonly beforeCycles: number;
  /** Most cycles the new code takes here. */
  readonly afterCycles: number;
}

/**
 * Name every function that breaks the rule above. A branch that starts to cross a page is the
 * work of all the bytes that left its function, or the functions in front of it, together, so
 * the function is the smallest part that can be named.
 *
 * For another order or shared code the caller passes `shape`, and every timed function is judged by
 * its own routes: no visible access, call or return may come later on any of them. In `size` the
 * longest route decides around a raster wait. A program with another clock than that wait is held
 * to every single edge there as well.
 * @param always Judge every place by itself, also in a program that reads no clock.
 * @param faster Receives every place that takes less time than before.
 * @param shape Passed for another order or shared code; without it, this is about changed values.
 * @example const slower = slowerFunctions(before, placed, edits);
 */
export function slowerFunctions(
  before: MachineProgram,
  after: MachineProgram,
  edits: readonly KnownValueEdit[],
  always = false,
  faster: FasterPlace[] = [],
  shape?: ShapeTiming,
): readonly string[] {
  const original = [before.startup, ...before.functions];
  const modes = [timingMode(before), timingMode(after)];
  if (!always && shape === undefined && modes.every((mode) => mode === "cold")) return [];
  // Inline branches do not belong to the structured deadline graph. The strict
  // rule proves them locally without crediting savings a taken branch can skip.
  const strict =
    always ||
    modes.includes("strict") ||
    original.some((fn) => fn.blocks.some((b) => b.instructions.some((i) => i.mode === "relative")));
  const selected = new Map([after.startup, ...after.functions].map((fn) => [fn.id, fn]));
  const oldBlocks = blocksByName(original),
    newBlocks = blocksByName([after.startup, ...after.functions]);
  const editMap = new Map(edits.map((e) => [`${e.functionId}\0${e.block}\0${e.index}`, e]));
  const inTime = (fn: MachineFunction): boolean => {
    const next = selected.get(fn.id);
    if (next === undefined) return false;
    const wait = recognisedWait(fn),
      nextWait = recognisedWait(next);
    if (wait?.label !== nextWait?.label) return false;
    if (shape !== undefined && !shape.timed.has(fn.id)) return true;
    const own = new Set(fn.blocks.map((b) => b.label));
    const changes: EdgeChange[] = [];
    const goals: string[] = [];
    const starts = [`${fn.blocks[0]!.label}:0`];
    for (const block of fn.blocks) {
      const current = next.blocks.find((b) => b.label === block.label);
      if (current === undefined || block.origin === undefined || current.origin === undefined)
        return false;
      const waiting = block === wait;
      /** Cycles that one place of this block takes more than before. */
      const more = (instructionIndex: number, beforeCycles: number, afterCycles: number) => {
        const place = { functionId: fn.id, blockLabel: block.label, instructionIndex };
        if (afterCycles < beforeCycles) faster.push({ ...place, beforeCycles, afterCycles });
        return afterCycles - beforeCycles;
      };
      let oldPc = block.origin,
        newPc = current.origin;
      let out = 0;
      let previous = `${block.label}:0`;
      const late = shape?.late.get(block.label) ?? 0;
      if (strict && late > 0) return false;
      if (late > 0) {
        changes.push({ from: previous, to: `${block.label}:late`, clocks: 0, added: late });
        previous = `${block.label}:late`;
      }
      if (waiting) goals.push(previous);
      for (let at = 0; at < block.instructions.length; ) {
        const edit = editMap.get(`${fn.id}\0${block.label}\0${at}`);
        const oldSpan = edit?.before ?? [block.instructions[at]!];
        const newSpan = current.instructions.slice(out, out + (edit?.after.length ?? 1));
        if (newSpan.length !== (edit?.after.length ?? 1)) return false;
        const clocks = (span: readonly MachineInstruction[], maximum: boolean) =>
          span.reduce((n, i) => n + (maximum ? i.cost.maxCycles : i.cost.minCycles), 0);
        // Unchanged indexed reads have identical data-page penalties: their
        // addresses and live indices were proved equal by the value check.
        let added =
          edit === undefined ? 0 : more(out, clocks(oldSpan, false), clocks(newSpan, true));
        if (oldSpan.some((i) => i.mode === "relative")) {
          if (edit !== undefined || newSpan.length !== 1) return false;
          const oldClocks = inlineClocks(oldSpan[0]!, oldPc, oldBlocks);
          const newClocks = inlineClocks(newSpan[0]!, newPc, newBlocks);
          if (oldClocks === undefined || newClocks === undefined) return false;
          // Untaken contributes zero difference; only the worst outcome matters.
          added = Math.max(0, newClocks - oldClocks);
        }
        if (strict && added > 0) return false;
        if (waiting && (edit !== undefined || added !== 0)) return false;
        const destination = `${block.label}:${at + oldSpan.length}`;
        changes.push({ from: previous, to: destination, clocks: clocks(oldSpan, true), added });
        // Behind a jump that the edges do not show, another routine goes on with the time.
        if (oldSpan.some((i) => mayShow(i) || i.opcode === "jmp")) goals.push(destination);
        previous = destination;
        at += oldSpan.length;
        out += newSpan.length;
        oldPc += oldSpan.reduce((bytes, i) => bytes + i.cost.bytes, 0);
        newPc += newSpan.reduce((bytes, i) => bytes + i.cost.bytes, 0);
      }
      if (out !== current.instructions.length) return false;
      const oldEdges = placedEdges(block, oldBlocks);
      const newEdges = placedEdges(current, newBlocks);
      if (block.terminator.kind === "unreachable" && current.terminator.kind === "unreachable")
        continue;
      if (oldEdges === null || newEdges === null || oldEdges.length !== newEdges.length)
        return false;
      if (oldEdges.length === 0) goals.push(previous);
      for (const edge of oldEdges) {
        const replacement = newEdges.find((e) => e.target === edge.target);
        if (replacement === undefined) return false;
        const added = more(current.instructions.length, edge.clocks, replacement.clocks) - late;
        if (strict && added > 0) return false;
        if (waiting) {
          if (added !== 0) return false;
          if (edge.target !== block.label) starts.push(`${edge.target}:0`);
        } else if (own.has(oldBlocks.get(edge.target)?.label ?? "")) {
          changes.push({
            from: previous,
            to: `${oldBlocks.get(edge.target)!.label}:0`,
            clocks: edge.clocks,
            added,
          });
        } else {
          const exit = `${block.label}:exit`;
          changes.push({ from: previous, to: exit, clocks: edge.clocks, added });
          goals.push(exit);
        }
      }
    }
    const arrives = (start: string) =>
      arrivesInTime(start, goals, changes) ||
      (shape?.size === true && wait !== undefined && longestInTime(start, goals, changes));
    // Where no single place takes longer, no route does, however control gets there.
    if (strict || changes.every(({ added }) => added <= 0)) return true;
    // A goal that no edge leads to has no time of arrival, so nothing is proved about it.
    const onward = new Map<string, string[]>();
    for (const { from, to } of changes) onward.set(from, [...(onward.get(from) ?? []), to]);
    const dated = reachableFrom(starts, (place) => onward.get(place) ?? []);
    return goals.every((goal) => dated.has(goal)) && starts.every(arrives);
  };
  return original.filter((fn) => !inTime(fn)).map((fn) => fn.id);
}

import { arrivesInTime, mayShow, rasterPoll } from "../machine/branch-order-cost.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { machineSuccessors } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { placedEdges } from "./entry-cycle-edges.js";
import { storedTransferLabel } from "./entry-stored-writers.js";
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

/** Classify the complete program, including helper bodies and startup. */
function timingMode(program: MachineProgram): "cold" | "raster" | "strict" {
  const bodies = [program.startup, ...program.functions];
  const { captures, loopReads } = startupConfigurationReads(program);
  if (loopReads.size > 0) return "strict";
  if (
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
  const labels = new Map(program.cycleData);
  const owners = new Map(
    bodies.flatMap((fn) => [
      [fn.id, fn] as const,
      ...fn.blocks.map((block) => [block.label, fn] as const),
    ]),
  );
  const code: { start: number; end: number; owner: MachineFunction }[] = [];
  for (const fn of bodies)
    for (const block of fn.blocks) {
      if (block.origin === undefined) continue;
      labels.set(block.label, block.origin);
      if (block === fn.blocks[0]) labels.set(fn.id, block.origin);
      const end = block.terminator;
      const width =
        end.kind === "return"
          ? 1
          : end.kind === "unreachable"
            ? 0
            : end.kind === "fallthrough"
              ? 0
              : end.cost.bytes;
      code.push({
        start: block.origin,
        end: block.origin + width + block.instructions.reduce((n, i) => n + i.cost.bytes, 0),
        owner: fn,
      });
    }
  const calls = new Set<MachineFunction>();
  const reaches = new Map(bodies.map((fn) => [fn, new Set<MachineFunction>()]));
  const waits = new Set<MachineFunction>();
  let raster = false;
  for (const fn of bodies) {
    const wait = recognisedWait(fn);
    raster ||= wait !== undefined;
    if (wait !== undefined) waits.add(fn);
    for (const block of fn.blocks) {
      for (const target of machineSuccessors(block)) {
        const owner = owners.get(target);
        if (owner === undefined) return "strict";
        if (owner !== fn) reaches.get(fn)!.add(owner);
      }
      let pc = block.origin ?? NaN;
      for (const i of block.instructions) {
        if (i.opcode === "jsr" || i.opcode === "jmp") {
          const label = storedTransferLabel(i);
          const target = label === undefined ? undefined : owners.get(label);
          const numeric =
            i.mode === "absolute" && i.operand?.kind === "absolute" ? i.operand.value : undefined;
          const destinations =
            target !== undefined
              ? [target]
              : numeric !== undefined
                ? code
                    .filter((range) => numeric >= range.start && numeric < range.end)
                    .map((range) => range.owner)
                : i.opcode === "jmp" && i.mode === "indirect" && block.indirectTargets?.length
                  ? block.indirectTargets.map((label) => owners.get(label))
                  : [];
          if (destinations.length === 0 || destinations.some((owner) => owner === undefined))
            return "strict";
          for (const owner of destinations) {
            reaches.get(fn)!.add(owner!);
            if (i.opcode === "jsr") calls.add(owner!);
          }
        }
        if (
          !(block === wait && i === wait.instructions[0]) &&
          !captures.has(i) &&
          clockRead(i, labels, pc)
        )
          return "strict";
        pc += i.cost.bytes;
      }
    }
  }
  // A called wait resets elapsed time inside a different body. Do not carry
  // caller savings across it; tails and wrappers receive the same strict rule.
  const pending = [...calls];
  const seen = new Set<MachineFunction>();
  while (pending.length) {
    const fn = pending.pop()!;
    if (seen.has(fn)) continue;
    seen.add(fn);
    if (waits.has(fn)) return "strict";
    pending.push(...reaches.get(fn)!);
  }
  return raster ? "raster" : "cold";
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
  const original = [before.startup, ...before.functions];
  const modes = [timingMode(before), timingMode(after)];
  if (modes.every((mode) => mode === "cold")) return true;
  // Inline branches do not belong to the structured deadline graph. The strict
  // rule proves them locally without crediting savings a taken branch can skip.
  const strict =
    modes.includes("strict") ||
    original.some((fn) => fn.blocks.some((b) => b.instructions.some((i) => i.mode === "relative")));
  const selected = new Map([after.startup, ...after.functions].map((fn) => [fn.id, fn]));
  const allBlocks = (program: MachineProgram) =>
    new Map(
      [program.startup, ...program.functions].flatMap((fn) => [
        [fn.id, fn.blocks[0]!] as const,
        ...fn.blocks.map((b) => [b.label, b] as const),
      ]),
    );
  const oldBlocks = allBlocks(before),
    newBlocks = allBlocks(after);
  const editMap = new Map(edits.map((e) => [`${e.functionId}\0${e.block}\0${e.index}`, e]));
  for (const fn of original) {
    const next = selected.get(fn.id);
    if (next === undefined) return false;
    const wait = recognisedWait(fn),
      nextWait = recognisedWait(next);
    if (wait?.label !== nextWait?.label) return false;
    const own = new Set(fn.blocks.map((b) => b.label));
    const changes: { from: string; to: string; added: number }[] = [];
    const goals: string[] = [];
    const starts = [`${fn.blocks[0]!.label}:0`];
    for (const block of fn.blocks) {
      const current = next.blocks.find((b) => b.label === block.label);
      if (current === undefined || block.origin === undefined || current.origin === undefined)
        return false;
      const waiting = block === wait;
      let oldPc = block.origin,
        newPc = current.origin;
      let out = 0;
      let previous = `${block.label}:0`;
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
        let added = edit === undefined ? 0 : clocks(newSpan, true) - clocks(oldSpan, false);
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
        changes.push({ from: previous, to: destination, added });
        if (oldSpan.some(mayShow)) goals.push(destination);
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
        const added = replacement.clocks - edge.clocks;
        if (strict && added > 0) return false;
        if (waiting) {
          if (added !== 0) return false;
          if (edge.target !== block.label) starts.push(`${edge.target}:0`);
        } else if (own.has(oldBlocks.get(edge.target)?.label ?? "")) {
          changes.push({
            from: previous,
            to: `${oldBlocks.get(edge.target)!.label}:0`,
            added,
          });
        } else {
          const exit = `${block.label}:exit`;
          changes.push({ from: previous, to: exit, added });
          goals.push(exit);
        }
      }
    }
    if (!strict && !starts.every((start) => arrivesInTime(start, goals, changes))) return false;
  }
  return true;
}

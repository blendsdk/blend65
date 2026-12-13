import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { operationValueUses } from "../semantic/lower-control.js";
import type { StoreOperation } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageRequest } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { directCallSites } from "./call-site-facts.js";
import { ascendingIndirectFillBlock } from "./lower-aggregate-fill.js";
import {
  machineCost,
  machineInstruction,
  machineState,
  machineSuccessors,
} from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";

/** Source obligations for one ascending fill; backing and physical observers are still pending. */
export interface BorrowedFillLoop {
  /** Exact source blocks and counter of the original loop. */
  readonly loop: FixedLoopFacts;
  /** ABI binding supplying the original two-byte base. */
  readonly parameter: BindingId;
  /** Only destination access in the loop. */
  readonly store: StoreOperation;
  /** One scalar written to each cell. */
  readonly value: number;
}

/** A partial run first can use Y wrap instead of comparing Y on every tail byte. */
export type BorrowedFillOrder = "page-first" | "tail-first";

/**
 * The adjusted pointer costs extra setup. Ten tail bytes repay it; two full
 * pages are needed to share an existing page counter, with room for one more run.
 */
export function tailFirstPays(length: number): boolean {
  const pages = length >>> 8;
  return pages >= 2 && pages < 255 && (length & 0xff) >= 10;
}

/**
 * Select only loops that start the function and cover the exact extent. No removed
 * value can reach the continuation, even through an edge-local merge.
 */
export function borrowedFillLoops(program: WholeProgram): readonly BorrowedFillLoop[] {
  return deriveFixedLoopFacts(program, undefined, "borrowed-fill").flatMap((loop) => {
    const { preheader, header, body, update, function: fn, counter } = loop;
    if (
      preheader.id !== fn.entry ||
      loop.initial.kind !== "constant" ||
      loop.initial.value !== 0 ||
      loop.parameter ||
      loop.outsideAccesses.length !== 0 ||
      loop.members.size !== 2 ||
      body.terminator.kind !== "jump" ||
      body.terminator.target !== update.id ||
      loop.bound < 256 ||
      loop.exactIterations !== loop.bound ||
      loop.comparison.operator !== "<"
    )
      return [];

    const store = body.operations.at(-1);
    if (
      store?.kind !== "store" ||
      store.type.kind !== "scalar" ||
      store.type.name !== "byte" ||
      store.place.path.length !== 1
    )
      return [];
    const parameter = fn.parameters.find(
      ({ id }) => bindingIdentityKey(id) === bindingIdentityKey(store.place.root),
    );
    if (
      parameter === undefined ||
      parameter.outerUnsized === true ||
      parameter.type.kind !== "array" ||
      parameter.type.element.kind !== "scalar" ||
      parameter.type.element.name !== "byte" ||
      parameter.type.length !== loop.bound
    )
      return [];

    const removed = [preheader, header, body, update];
    const definitions = valueDefinitions(removed);
    const index = store.place.path[0];
    const load = index?.kind === "index" ? definitions.get(index.value) : undefined;
    const sameCounter = (id: BindingId) => bindingIdentityKey(id) === bindingIdentityKey(counter);
    const value = literalResolver(definitions)(store.value);
    if (
      load?.kind !== "load" ||
      !body.operations.includes(load) ||
      load.place.path.length !== 0 ||
      !sameCounter(load.place.root) ||
      load.type.kind !== "scalar" ||
      load.type.name !== "word" ||
      value === undefined ||
      value < 0n ||
      value > 255n ||
      preheader.operations.some(
        (op) => op !== loop.initialization && op.kind !== "constant" && op.kind !== "convert",
      ) ||
      [...header.operations, ...update.operations].some(
        (op) => op.kind === "load" && (op.place.path.length !== 0 || !sameCounter(op.place.root)),
      ) ||
      body.operations.some(
        (op) => op !== store && op !== load && op.kind !== "constant" && op.kind !== "convert",
      )
    )
      return [];

    const escapes = fn.blocks.some((block) => {
      if (removed.includes(block)) return false;
      const { operations, terminator } = block;
      return (
        operations.some((op) => operationValueUses(op).some((value) => definitions.has(value))) ||
        (terminator.kind === "branch" && definitions.has(terminator.condition)) ||
        (terminator.kind === "return" &&
          terminator.value !== null &&
          definitions.has(terminator.value))
      );
    });
    return escapes ? [] : [{ loop, parameter: parameter.id, store, value: Number(value) }];
  });
}

/** One direct lane of an existing storage request, before binding to an address. */
function storageLane(requestId: string, offset = 0) {
  return Object.freeze({ kind: "storage" as const, requestId, offset });
}

/** Check the canonical unsigned word test so the replacement can reproduce its exit state. */
function comparesCounter(
  instructions: readonly MachineInstruction[],
  counter: string,
  bound: number,
): boolean {
  if (instructions.length !== 4) return false;
  const [low, compare, high, subtract] = instructions;
  return (
    low?.opcode === "lda" &&
    low.operand?.kind === "storage" &&
    low.operand.requestId === counter &&
    (low.operand.offset ?? 0) === 0 &&
    compare?.opcode === "cmp" &&
    compare.mode === "immediate" &&
    compare.operand?.kind === "immediate" &&
    compare.operand.value === (bound & 0xff) &&
    high?.opcode === "lda" &&
    high.operand?.kind === "storage" &&
    high.operand.requestId === counter &&
    high.operand.offset === 1 &&
    subtract?.opcode === "sbc" &&
    subtract.mode === "immediate" &&
    subtract.operand?.kind === "immediate" &&
    subtract.operand.value === bound >>> 8
  );
}

/**
 * Find the exact emitted loop region, including any split checks or word increments.
 * The existing scope checks still own the memory and firmware premises.
 */
function originalBlocks(
  fn: MachineFunction,
  fill: BorrowedFillLoop,
  counter: string,
): ReadonlySet<MachineBlock> | undefined {
  const { preheader, header, body, update, exit, bound } = fill.loop;
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  const first = fn.blocks[0];
  const condition = blocks.get(header.id);
  const boundsStop = blocks.get(`${preheader.id}.bounds.stop`);
  if (
    first?.label !== preheader.id ||
    condition?.terminator.kind !== "branch" ||
    condition.terminator.opcode !== "bcc" ||
    condition.terminator.target !== body.id ||
    condition.terminator.fallthrough !== exit.id ||
    !comparesCounter(condition.instructions, counter, bound) ||
    !blocks.has(exit.id)
  )
    return;

  const removed = new Set<MachineBlock>();
  const pending = [first.label];
  while (pending.length > 0) {
    const label = pending.pop()!;
    if (label === exit.id || label === boundsStop?.label) continue;
    const block = blocks.get(label);
    if (block === undefined) return;
    if (removed.has(block)) continue;
    if (
      block.indirectTargets !== undefined ||
      block.instructions.some(
        ({ opcode, defines }) =>
          opcode === "jsr" ||
          opcode === "jmp" ||
          opcode === "rts" ||
          opcode === "rti" ||
          opcode === "brk" ||
          defines.registers.some((register) => register === "x" || register === "s") ||
          defines.flags.some((flag) => flag === "i" || flag === "d"),
      )
    )
      return;
    const next = machineSuccessors(block);
    if (next.length === 0) return;
    removed.add(block);
    pending.push(...next);
  }
  if (
    ![header, body, update].every(({ id }) => {
      const block = blocks.get(id);
      return block !== undefined && removed.has(block);
    }) ||
    fn.blocks.some(
      (block) =>
        !removed.has(block) &&
        machineSuccessors(block).some((label) => {
          const target = blocks.get(label);
          return target !== undefined && removed.has(target);
        }),
    )
  )
    return;
  return removed;
}

/**
 * Reuse the canonical borrow and scratch homes. Y counts ascending offsets; the
 * low byte of the now-private word counter counts full pages only on long fills.
 * At the continuation, reproduce the finished word comparison and leave X, I, D
 * and the stack unchanged. Nothing takes the address of the source counter.
 */
function lowerBorrowedFill(
  fn: MachineFunction,
  fill: BorrowedFillLoop,
  cpu: CpuFacts,
  parameter: string,
  counter: string,
  pointer: string,
  order: BorrowedFillOrder,
): MachineFunction | undefined {
  const removed = originalBlocks(fn, fill, counter);
  if (removed === undefined) return;
  const originalStores = [...removed]
    .flatMap(({ instructions }) => instructions)
    .filter(({ opcode, mode }) => opcode === "sta" && mode === "indirect-indexed-y");
  if (
    originalStores.length !== 1 ||
    originalStores[0]?.operand?.kind !== "indirect-y" ||
    originalStores[0].operand.requestId !== pointer ||
    originalStores[0].operand.offset !== 0
  )
    return;

  const { preheader, bound, exit } = fill.loop;
  const setupSource = fill.loop.initialization.span;
  const storeSource = fill.store.span;
  const advanceSource = fill.loop.updateStore.span;
  const exitSource = fill.loop.comparison.span;
  const fullPages = bound >>> 8;
  const tail = bound & 0xff;
  const tailFirst = order === "tail-first" && tailFirstPays(bound);
  const wrapRuns = fullPages + (tailFirst ? 1 : 0);
  // Store PCs belong to the original indexed store, so debugger liveness can
  // still describe the borrowed parameter there.
  const page = `${fill.loop.body.id}.fill.page`;
  const advance = `${fill.loop.update.id}.fill.advance`;
  const partial = `${fill.loop.body.id}.fill.tail`;
  const done = `${fill.loop.header.id}.fill.done`;
  const immediate = (opcode: "lda" | "ldy" | "adc", value: number, source: SourceSpan) =>
    machineInstruction(
      cpu,
      opcode,
      "immediate",
      Object.freeze({ kind: "immediate", value }),
      [],
      source,
    );
  const implied = (opcode: "tay" | "tya" | "clc" | "clv", source: SourceSpan) =>
    machineInstruction(cpu, opcode, "implied", null, [], source);
  const fallthrough = (
    label: string,
    instructions: readonly MachineInstruction[],
    target: string,
  ): MachineBlock =>
    Object.freeze({
      label,
      instructions: Object.freeze(instructions),
      terminator: Object.freeze({ kind: "fallthrough", target }),
    });

  const initial = [
    machineInstruction(cpu, "lda", "storage", storageLane(parameter), [], setupSource),
  ];
  // Starting the pointer at base + tail - 256 lets a nonzero Y start the
  // first run at base. After wrap, each next run starts at base + tail + 256k.
  // The final layout proof excludes page zero, so adding $FF to the original
  // high byte sets carry in binary mode, regardless of the incoming carry.
  if (tailFirst) initial.push(implied("clc", setupSource), immediate("adc", tail, setupSource));
  initial.push(
    machineInstruction(cpu, "sta", "storage", storageLane(pointer), [], setupSource),
    machineInstruction(cpu, "lda", "storage", storageLane(parameter, 1), [], setupSource),
  );
  if (tailFirst) initial.push(immediate("adc", 0xff, setupSource));
  initial.push(machineInstruction(cpu, "sta", "storage", storageLane(pointer, 1), [], setupSource));
  if (wrapRuns > 1)
    initial.push(
      immediate("lda", wrapRuns, setupSource),
      machineInstruction(cpu, "sta", "storage", storageLane(counter), [], setupSource),
    );
  initial.push(
    immediate("ldy", tailFirst ? 256 - tail : 0, setupSource),
    fill.value === 0 && !tailFirst
      ? implied("tya", setupSource)
      : immediate("lda", fill.value, setupSource),
  );
  const increment = machineInstruction(
    cpu,
    "inc",
    "storage",
    storageLane(pointer, 1),
    [],
    advanceSource,
  );
  const blocks = [
    fallthrough(preheader.id, initial, page),
    ascendingIndirectFillBlock(cpu, page, advance, pointer, 256, storeSource),
  ];
  if (wrapRuns === 1) blocks.push(fallthrough(advance, [increment], partial));
  else
    blocks.push(
      Object.freeze({
        label: advance,
        instructions: Object.freeze([
          increment,
          machineInstruction(cpu, "dec", "storage", storageLane(counter), [], advanceSource),
        ]),
        terminator: Object.freeze({
          kind: "branch",
          opcode: "bne",
          target: page,
          fallthrough: tailFirst ? done : partial,
          uses: machineState([], ["z"]),
          cost: machineCost(cpu, "bne", "relative"),
        }),
      }),
    );
  const restore: MachineInstruction[] = [];
  if (tailFirst) {
    // The last DEC proves zero and Y has wrapped. The loop preserves the
    // carry set by the high-byte adjustment.
    if (fill.value !== 0) restore.push(implied("tya", exitSource));
  } else {
    // The tail's final CPY supplies carry. Zero A and Y to restore N and Z.
    blocks.push(ascendingIndirectFillBlock(cpu, partial, done, pointer, tail, storeSource));
    if (fill.value !== 0) restore.push(immediate("lda", 0, exitSource));
    restore.push(implied("tay", exitSource));
  }
  restore.push(implied("clv", exitSource));
  blocks.push(fallthrough(done, restore, exit.id));
  const remaining = fn.blocks.filter((block) => !removed.has(block));
  const stop = `${preheader.id}.bounds.stop`;
  // A safety block's own back edge cannot make it reachable after its last
  // checked access goes away. Keep it when another access still targets it.
  const needsStop = remaining.some(
    (block) => block.label !== stop && machineSuccessors(block).includes(stop),
  );
  return Object.freeze({
    ...fn,
    blocks: Object.freeze([
      ...blocks,
      ...remaining.filter(({ label }) => label !== stop || needsStop),
    ]),
    unmaterializedHomes: Object.freeze([...(fn.unmaterializedHomes ?? []), counter]),
  });
}

/**
 * Select the complete set inside the real lowering producer. If any loop has
 * another entry, a different emitted shape, or unavailable storage, keep all
 * original bodies so the final layout proof never exempts a partial selection.
 */
export function selectBorrowedFillFunctions(
  program: WholeProgram,
  functions: readonly MachineFunction[],
  startup: MachineFunction,
  requests: readonly StorageRequest[],
  cpu: CpuFacts,
  order: BorrowedFillOrder,
): readonly MachineFunction[] {
  const fills = borrowedFillLoops(program);
  if (fills.length === 0) return functions;
  const replacements = new Map<string, MachineFunction>();
  const emitted = [...functions, startup];
  for (const fill of fills) {
    const { loop, parameter } = fill;
    const bodies = functions.filter(({ sourceFunction }) => sourceFunction === loop.function.id);
    const [original] = bodies;
    if (
      bodies.length !== 1 ||
      original === undefined ||
      original.observerBlocks !== undefined ||
      replacements.has(original.id) ||
      directCallSites(emitted, original) === null
    )
      return functions;
    const own = requests.filter(({ owner }) => owner === loop.function.id);
    const base = own.find(
      ({ binding, storageClass }) => binding === parameter && storageClass === "parameter",
    );
    const counter = own.find(
      ({ binding, storageClass }) => binding === loop.counter && storageClass === "local",
    );
    const pointer = own.find(
      ({ value, storageClass }) => value === "aggregate-address" && storageClass === "pointer",
    );
    if (base?.bytes !== 2 || counter?.bytes !== 2 || pointer?.bytes !== 2) return functions;
    const selected = lowerBorrowedFill(original, fill, cpu, base.id, counter.id, pointer.id, order);
    if (selected === undefined) return functions;
    replacements.set(original.id, selected);
  }
  return Object.freeze(functions.map((fn) => replacements.get(fn.id) ?? fn));
}

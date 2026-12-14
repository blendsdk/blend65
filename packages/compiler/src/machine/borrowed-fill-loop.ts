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
import { boundsStopLabels } from "./bounds-stop.js";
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

/** A partial run first can wrap Y; the alternative trial may also try short tails. */
export type BorrowedFillOrder = "page-first" | "tail-first" | "tail-first-any";

/**
 * The ordinary tail-first policy starts at ten bytes, where the setup pays
 * on a same-page path. The short-tail trial relies on actual placement instead.
 * Both need the existing page counter and room in it for one extra run.
 */
export function startsBorrowedFillWithTail(length: number, order: BorrowedFillOrder): boolean {
  const pages = length >>> 8;
  const minimumTail = order === "tail-first-any" ? 1 : 10;
  return order !== "page-first" && pages >= 2 && pages < 255 && (length & 0xff) >= minimumTail;
}

/** Share loop labels and exact run counts between the producer and final pricing. */
function fillSchedule(fill: BorrowedFillLoop, order: BorrowedFillOrder) {
  const { loop } = fill;
  const tailFirst = startsBorrowedFillWithTail(loop.bound, order);
  return {
    tailFirst,
    tail: loop.bound & 0xff,
    wrapRuns: (loop.bound >>> 8) + Number(tailFirst),
    setup: loop.preheader.id,
    page: `${loop.body.id}.fill.page`,
    advance: `${loop.update.id}.fill.advance`,
    partial: `${loop.body.id}.fill.tail`,
    done: `${loop.header.id}.fill.done`,
    exit: loop.exit.id,
  };
}

/**
 * Charge one placed block and its known edge counts. These blocks only use
 * fixed-time instructions and short backward branches; anything else has no
 * price for this fill recipe.
 */
function placedFillBlockCycles(
  blocks: ReadonlyMap<string, MachineBlock>,
  label: string,
  next: string,
  visits: number,
  repeat?: { readonly label: string; readonly taken: number },
): number | undefined {
  const block = blocks.get(label);
  const destination = blocks.get(next)?.origin;
  if (block?.origin === undefined || destination === undefined) return;
  let pc = block.origin;
  let cycles = 0;
  for (const { cost } of block.instructions) {
    if (cost.minCycles !== cost.maxCycles) return;
    pc += cost.bytes;
    cycles += cost.minCycles;
  }
  const transfer = block.terminator;
  if (repeat === undefined)
    return transfer.kind === "fallthrough" && transfer.target === next && pc === destination
      ? cycles * visits
      : undefined;
  if (transfer.kind !== "branch" || transfer.opcode !== "bne") return;
  const after = pc + transfer.cost.bytes;
  const target = blocks.get(repeat.label)?.origin;
  if (
    transfer.target !== repeat.label ||
    transfer.fallthrough !== next ||
    after !== destination ||
    target === undefined ||
    target - after < -128 ||
    target - after > 127
  )
    return;
  // Only a taken branch pays the page penalty, measured from after its operand.
  const takenExtra = after >>> 8 === target >>> 8 ? 1 : 2;
  return (cycles + transfer.cost.minCycles) * visits + takenExtra * repeat.taken;
}

/**
 * Price the generated region from function entry to the original continuation,
 * using this exact laid-out body. A lowering that kept the original loop, or a
 * layout that changed a counted edge, cannot compete as this fill form.
 */
export function placedBorrowedFillCycles(
  body: MachineFunction,
  fill: BorrowedFillLoop,
  order: BorrowedFillOrder,
): number | undefined {
  const { tailFirst, tail, wrapRuns, setup, page, advance, partial, done, exit } = fillSchedule(
    fill,
    order,
  );
  if (body.origin === undefined || body.blocks[0]?.label !== setup) return;
  if (body.blocks[0].origin !== body.origin) return;
  const blocks = new Map(body.blocks.map((block) => [block.label, block]));
  const wrapStores = tailFirst ? fill.loop.bound : fill.loop.bound - tail;
  const parts = [
    placedFillBlockCycles(blocks, setup, page, 1),
    placedFillBlockCycles(blocks, page, advance, wrapStores, {
      label: page,
      taken: wrapStores - wrapRuns,
    }),
    placedFillBlockCycles(
      blocks,
      advance,
      tailFirst ? done : partial,
      wrapRuns,
      wrapRuns > 1 ? { label: page, taken: wrapRuns - 1 } : undefined,
    ),
    placedFillBlockCycles(blocks, done, exit, 1),
  ];
  if (!tailFirst) {
    parts.push(
      placedFillBlockCycles(blocks, partial, done, tail, { label: partial, taken: tail - 1 }),
    );
  }
  let cycles = 0;
  for (const part of parts) {
    if (part === undefined) return;
    cycles += part;
  }
  return cycles;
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
  const boundsStop = blocks.get(boundsStopLabels(preheader.id).entry);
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

  const { tailFirst, tail, wrapRuns, setup, page, advance, partial, done, exit } = fillSchedule(
    fill,
    order,
  );
  const setupSource = fill.loop.initialization.span;
  const storeSource = fill.store.span;
  const advanceSource = fill.loop.updateStore.span;
  const exitSource = fill.loop.comparison.span;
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
    fallthrough(setup, initial, page),
    // The original store span keeps the borrowed parameter live in the debugger.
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
  blocks.push(fallthrough(done, restore, exit));
  const remaining = fn.blocks.filter((block) => !removed.has(block));
  const stop = boundsStopLabels(setup);
  const stopBlocks = new Set([stop.entry, stop.loop]);
  // The stop's internal edges do not keep it alive after its last checked
  // access goes away. Drop both SEI and JMP together.
  const needsStop = remaining.some(
    (block) =>
      !stopBlocks.has(block.label) &&
      machineSuccessors(block).some((label) => stopBlocks.has(label)),
  );
  return Object.freeze({
    ...fn,
    blocks: Object.freeze([
      ...blocks,
      ...remaining.filter(({ label }) => needsStop || !stopBlocks.has(label)),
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

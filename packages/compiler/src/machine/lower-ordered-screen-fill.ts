import type { CpuFacts } from "../target/nmos6510.js";
import type { SemanticBlock } from "../semantic/operations.js";
import type { OrderedScreenFill } from "../semantic/ordered-raw-writes.js";
import { counterByteWrites, heldRowTilePair } from "../semantic/ordered-raw-writes.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { plainImmediate } from "./block-tightening.js";
import { machineCost, machineInstruction, machineState } from "./lower-control.js";
import { absoluteEffect } from "./lower-memory.js";
import { shareScreenFillAdvance } from "./lower-pointer-screen-fill.js";
import type { MachineBlock, MachineFunction } from "./machine-types.js";

/**
 * Emit one indexed loop per used page. On a full page INX wraps to zero;
 * the following page therefore needs no new setup. The partial page uses a
 * byte comparison and exits before issuing the first out-of-range pair.
 */
export function lowerOrderedScreenFillBlock(
  fill: OrderedScreenFill,
  block: SemanticBlock,
  cpu: CpuFacts,
): readonly MachineBlock[] | undefined {
  const { loop, writes, cells } = fill;
  const source = loop.comparison.span;
  const immediate = (opcode: string, value: number) =>
    machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value }, [], source);
  if (block === loop.header)
    return [
      {
        label: block.id,
        instructions: [immediate("ldx", 0)],
        terminator: {
          kind: "jump",
          opcode: "jmp",
          target: loop.body.id,
          cost: machineCost(cpu, "jmp", "absolute"),
        },
      },
    ];
  if (block !== loop.body) return undefined;
  const pages = Math.ceil(cells / 256);
  const labelAt = (page: number) => (page === 0 ? block.id : `${block.id}.fill.page.${page}`);
  return Array.from({ length: pages }, (_, page) => {
    const remaining = Math.min(256, cells - page * 256);
    const instructions = writes.flatMap((write) => {
      const base = write.base + page * 256;
      return [
        immediate("lda", write.value),
        machineInstruction(
          cpu,
          "sta",
          "absolute-x",
          { kind: "absolute", value: base },
          [absoluteEffect("write", base, 0)],
          write.operation.span,
        ),
      ];
    });
    instructions.push(machineInstruction(cpu, "inx", "implied", null, [], loop.increment.span));
    if (remaining < 256) instructions.push(immediate("cpx", remaining));
    const label = labelAt(page);
    return {
      label,
      instructions,
      terminator: {
        kind: "branch",
        opcode: "bne",
        target: label,
        fallthrough: page + 1 < pages ? labelAt(page + 1) : loop.exit.id,
        uses: machineState([], ["z"]),
        cost: machineCost(cpu, "bne", "relative"),
      },
    };
  });
}

/**
 * Keep the tile and ordinal live across a short row. The validated first
 * iteration lets the equality test sit at the back edge, after the store.
 * @param row Exact checked private row; the observer still owns final proof.
 * @param block Checked reset, header or body to emit.
 * @param cpu Selected processor.
 * @returns Replacement body or undefined for the ordinary dispatcher.
 */
export function lowerHeldRawRowBlock(
  row: FixedLoopFacts,
  block: SemanticBlock,
  cpu: CpuFacts,
): readonly MachineBlock[] | undefined {
  const [write] = counterByteWrites(row);
  if (write === undefined || row.initial.kind !== "constant") return undefined;
  const immediate = (opcode: string, value: number) =>
    machineInstruction(
      cpu,
      opcode,
      "immediate",
      { kind: "immediate", value },
      [],
      row.comparison.span,
    );
  // Keep the setup at the source reset, which can also be the previous
  // loop's exit. The old header becomes an instruction-free transfer.
  if (block === row.preheader || block === row.header)
    return [
      {
        label: block.id,
        instructions:
          block === row.preheader
            ? [immediate("ldx", row.initial.value), immediate("lda", write.value)]
            : [],
        terminator: {
          kind: "jump",
          opcode: "jmp",
          target: block === row.preheader ? row.header.id : row.body.id,
          cost: machineCost(cpu, "jmp", "absolute"),
        },
      },
    ];
  if (block !== row.body) return undefined;
  return [
    {
      label: block.id,
      instructions: [
        machineInstruction(
          cpu,
          "sta",
          "absolute-x",
          { kind: "absolute", value: write.base },
          [absoluteEffect("write", write.base, 0)],
          write.operation.span,
        ),
        machineInstruction(cpu, "inx", "implied", null, [], row.increment.span),
        immediate("cpx", row.bound),
      ],
      terminator: {
        kind: "branch",
        opcode: "bne",
        target: block.id,
        fallthrough: row.exit.id,
        uses: machineState([], ["z"]),
        cost: machineCost(cpu, "bne", "relative"),
      },
    },
  ];
}

/**
 * Keep the tile that the preceding selected row already holds in A.
 * This symbolic edit removes one exact load without moving source accesses.
 * The final observer authenticates that every physical route carries the tile.
 * @param functions Symbolic bodies after the existing frame rewrites.
 * @param rows The admitted source-held rows.
 * @returns The rewritten bodies, or undefined when the exact edit is unavailable.
 */
export function reuseHeldDrawingTile(
  functions: readonly MachineFunction[],
  rows: readonly FixedLoopFacts[],
): readonly MachineFunction[] | undefined {
  const pair = heldRowTilePair(rows);
  if (pair === undefined || pair.consumer.initial.kind !== "constant") return undefined;
  const [owner, ...others] = functions.filter(
    ({ sourceFunction }) => sourceFunction === pair.consumer.function.id,
  );
  const setup = owner?.blocks.find(({ label }) => label === pair.consumer.preheader.id);
  const [ordinal, tile] = setup?.instructions ?? [];
  if (
    owner === undefined ||
    others.length !== 0 ||
    setup?.instructions.length !== 2 ||
    !plainImmediate(ordinal, "ldx", pair.consumer.initial.value) ||
    !plainImmediate(tile, "lda", pair.tile)
  )
    return undefined;
  const replacement = Object.freeze({ ...setup, instructions: Object.freeze([ordinal!]) });
  const drawing = Object.freeze({
    ...owner,
    blocks: Object.freeze(owner.blocks.map((block) => (block === setup ? replacement : block))),
  });
  return Object.freeze(functions.map((fn) => (fn === owner ? drawing : fn)));
}

/**
 * Reuse the ground loop's exit X as the ledge loop's starting index.
 * Bias the absolute operand and the exit bound by the same amount so
 * the placed observer can check the original source index and both bus addresses.
 */
function reuseHeldDrawingIndex(
  functions: readonly MachineFunction[],
  rows: readonly FixedLoopFacts[],
  cpu: CpuFacts,
): readonly MachineFunction[] | undefined {
  const pair = heldRowTilePair(rows);
  if (pair === undefined) return undefined;
  const { producer, consumer } = pair;
  if (consumer.initial.kind !== "constant") return undefined;
  const [write] = counterByteWrites(consumer);
  if (write === undefined) return undefined;
  const bias = producer.bound - consumer.initial.value;
  const base = write.base - bias;
  const bound = consumer.bound + bias;
  const [owner, ...other] = functions.filter(
    ({ sourceFunction }) => sourceFunction === consumer.function.id,
  );
  const setup = owner?.blocks.find(({ label }) => label === consumer.preheader.id);
  const body = owner?.blocks.find(({ label }) => label === consumer.body.id);
  const [store, step, limit] = body?.instructions ?? [];
  if (
    bias <= 0 ||
    base < 0 ||
    bound > 0xff ||
    owner === undefined ||
    other.length !== 0 ||
    setup?.instructions.length !== 1 ||
    !plainImmediate(setup.instructions[0], "ldx", consumer.initial.value) ||
    body?.instructions.length !== 3 ||
    store?.opcode !== "sta" ||
    store.mode !== "absolute-x" ||
    store.operand?.kind !== "absolute" ||
    store.operand.value !== write.base ||
    store.source !== write.operation.span ||
    step?.opcode !== "inx" ||
    step.mode !== "implied" ||
    !plainImmediate(limit, "cpx", consumer.bound)
  )
    return undefined;
  const nextSetup = Object.freeze({ ...setup, instructions: Object.freeze([]) });
  const nextBody = Object.freeze({
    ...body,
    instructions: Object.freeze([
      machineInstruction(
        cpu,
        "sta",
        "absolute-x",
        { kind: "absolute", value: base },
        [absoluteEffect("write", base, 0)],
        write.operation.span,
      ),
      step,
      machineInstruction(
        cpu,
        "cpx",
        "immediate",
        { kind: "immediate", value: bound },
        [],
        limit?.source,
      ),
    ]),
  });
  const drawing = Object.freeze({
    ...owner,
    blocks: Object.freeze(
      owner.blocks.map((block) => {
        if (block === setup) return nextSetup;
        return block === body ? nextBody : block;
      }),
    ),
  });
  return Object.freeze(functions.map((fn) => (fn === owner ? drawing : fn)));
}

/**
 * Apply the carried index and shared fill advance as one drawing choice.
 * Refuse the whole choice if either exact predecessor shape is unavailable.
 */
export function combineDrawingLoops(
  functions: readonly MachineFunction[],
  rows: readonly FixedLoopFacts[],
  fills: readonly OrderedScreenFill[],
  cpu: CpuFacts,
): readonly MachineFunction[] | undefined {
  const indexed = reuseHeldDrawingIndex(functions, rows, cpu);
  return indexed === undefined ? undefined : shareScreenFillAdvance(indexed, fills, cpu);
}

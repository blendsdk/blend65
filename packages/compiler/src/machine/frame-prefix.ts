import { directCallSites } from "./call-site-facts.js";
import { BYTE_WINDOW_CHANGED, machineInstruction, machineSuccessors } from "./lower-control.js";
import type { Continuation } from "./byte-update-continuations.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineSourceFacts,
} from "./machine-types.js";
import type { CpuFacts } from "../target/nmos6510.js";

/** Match an immediate instruction that carries no data bus access. */
function immediate(instruction: MachineInstruction | undefined, opcode: string, value: number) {
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value &&
    instruction.memory.length === 0
  );
}

/** The destination must have no other incoming transfer that could supply a different value. */
function onlyPredecessor(fn: MachineFunction, block: MachineBlock, predecessor: MachineBlock) {
  return (
    block !== fn.blocks[0] &&
    fn.blocks.filter((other) => machineSuccessors(other).includes(block.label)).length === 1 &&
    machineSuccessors(predecessor).includes(block.label)
  );
}

/** Ordinary, unindexed module access, with no attributed I/O effect. */
function moduleByte(instruction: MachineInstruction | undefined, opcode: string) {
  const operand = instruction?.operand;
  return instruction?.opcode === opcode &&
    instruction.mode === "absolute" &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined &&
    operand?.kind === "label" &&
    operand.label.startsWith("global.") &&
    (operand.offset ?? 0) === 0 &&
    operand.addressByte === undefined &&
    operand.transform === undefined &&
    operand.addressTransform === undefined
    ? operand.label
    : undefined;
}

/** Share one zero between consecutive straight-line stores and the pointer-loop index. */
function clearPrefix(draw: MachineFunction, facts: MachineSourceFacts, cpu: CpuFacts) {
  const fill = facts.orderedScreenFills?.find(
    ({ loop }) => loop.function.id === draw.sourceFunction,
  );
  if (fill === undefined) return;
  const mapped = new Map(draw.observerBlocks);
  const before = mapped.get(fill.loop.preheader)?.at(-1);
  const into = mapped.get(fill.loop.header)?.[0];
  if (before === undefined || into === undefined) return;
  const preheader = draw.blocks.find(({ label }) => label === before);
  const setup = draw.blocks.find(({ label }) => label === into);
  const edge = preheader?.terminator;
  if (
    preheader === undefined ||
    setup === undefined ||
    (edge?.kind !== "jump" && edge?.kind !== "fallthrough") ||
    edge.target !== setup.label ||
    !onlyPredecessor(draw, setup, preheader) ||
    !immediate(setup.instructions[0], "ldy", 0)
  )
    return;
  const { instructions, endsWithZero } = shareFrameClearZero(preheader.instructions);
  if (!endsWithZero || instructions.length === preheader.instructions.length) return;
  const index = machineInstruction(cpu, "tay", "implied", null, [], setup.instructions[0]!.source);
  return [
    Object.freeze({ ...preheader, instructions }),
    Object.freeze({
      ...setup,
      instructions: Object.freeze([index, ...setup.instructions.slice(1)]),
    }),
  ];
}

/** Reuse zero within the clear preheader, preserving each raw store's complete template. */
export function shareFrameClearZero(original: readonly MachineInstruction[]) {
  const instructions: MachineInstruction[] = [];
  let zero: number | undefined;
  for (const instruction of original) {
    if (immediate(instruction, "lda", 0)) {
      const producer = zero === undefined ? undefined : instructions[zero];
      // One instruction cannot own two positions of the same raw template.
      // Keep word and computed-address setup independent of the shared load.
      const associations = [
        ...(producer?.observerOrigins ?? []),
        ...(instruction.observerOrigins ?? []),
      ];
      if (
        zero !== undefined &&
        producer !== undefined &&
        associations.every(
          ({ kind, recipe, operation, position, length, byte }) =>
            position === 0 &&
            length === 2 &&
            byte === null &&
            ((kind === "raw" &&
              recipe === "raw-fixed" &&
              operation.kind === "memory-write" &&
              operation.width === 1) ||
              (kind === "platform" &&
                recipe === "platform" &&
                operation.kind === "platform" &&
                operation.capability === "c64.vic.setBorderColor")),
        ) &&
        new Set(associations.map(({ operation }) => operation)).size === associations.length
      ) {
        // Keep each raw store's original setup association at the instruction
        // that actually supplies its value. No bus access is moved.
        instructions[zero] = Object.freeze({
          ...producer,
          observerOrigins: Object.freeze(associations),
        });
        continue;
      }
      zero = instructions.length;
    } else if (instruction.opcode !== "sta") {
      zero = undefined;
    }
    instructions.push(instruction);
  }
  return { instructions: Object.freeze(instructions), endsWithZero: zero !== undefined };
}

/** The original unsigned `0 < byte` and BNE take the same edge for every byte. */
function nonzeroTest(player: MachineFunction, cpu: CpuFacts) {
  const matching = player.blocks.filter((block) => {
    const [zero, compare] = block.instructions.slice(-2);
    return (
      block.terminator.kind === "branch" &&
      block.terminator.opcode === "bcc" &&
      immediate(zero, "lda", 0) &&
      zero?.observerOrigins === undefined &&
      moduleByte(compare, "cmp") !== undefined
    );
  });
  const [block] = matching;
  const edge = block?.terminator;
  const compare = block?.instructions.at(-1);
  if (
    matching.length !== 1 ||
    block === undefined ||
    edge?.kind !== "branch" ||
    compare === undefined
  )
    return;
  const load = machineInstruction(cpu, "lda", compare.mode, compare.operand, [], compare.source);
  return Object.freeze({
    ...block,
    instructions: Object.freeze([...block.instructions.slice(0, -2), load]),
    terminator: Object.freeze({
      ...edge,
      opcode: "bne",
      uses: Object.freeze({ ...edge.uses, flags: Object.freeze(["z"] as const) }),
    }),
  });
}

/** A taken machine equality after EOR leaves an actual zero in A. */
function equalityStores(enemy: MachineFunction, cpu: CpuFacts) {
  const replacements: MachineBlock[] = [];
  const starts: Continuation[] = [];
  for (const test of enemy.blocks) {
    const last = test.instructions.at(-1);
    const edge = test.terminator;
    if (
      edge.kind !== "branch" ||
      edge.opcode !== "beq" ||
      edge.target === edge.fallthrough ||
      last?.opcode !== "eor"
    )
      continue;
    const target = enemy.blocks.find(({ label }) => label === edge.target);
    if (target === undefined || !onlyPredecessor(enemy, target, test)) continue;
    const [first, store, zero, clear] = target.instructions;
    if (
      target.instructions.length === 2 &&
      last.mode === "immediate" &&
      immediate(first, "lda", 0) &&
      first?.observerOrigins === undefined &&
      moduleByte(store, "sta") !== undefined
    ) {
      replacements.push(Object.freeze({ ...target, instructions: Object.freeze([store!]) }));
    } else if (
      target.instructions.length === 4 &&
      moduleByte(last, "eor") !== undefined &&
      first?.opcode === "lda" &&
      first.mode === "immediate" &&
      first.operand?.kind === "immediate" &&
      first.observerOrigins === undefined &&
      moduleByte(store, "sta") !== undefined &&
      immediate(zero, "lda", 0) &&
      zero?.observerOrigins === undefined &&
      moduleByte(clear, "sta") !== undefined
    ) {
      const load = machineInstruction(cpu, "ldx", first.mode, first.operand, [], first.source);
      const write = machineInstruction(cpu, "stx", store!.mode, store!.operand, [], store!.source);
      const block = Object.freeze({
        ...target,
        instructions: Object.freeze([load, write, clear!]),
      });
      replacements.push(block);
      const { x, n, z } = BYTE_WINDOW_CHANGED;
      starts.push({ block, index: 3, changed: x | n | z });
    }
  }
  return replacements.length === 2 && starts.length === 1 ? { replacements, starts } : undefined;
}

/**
 * Try the smaller drawing, nonzero and equality forms together. The normal
 * first-fit placer can price them in source order or with frame and actor swapped.
 */
export function compactFramePrefix(
  program: Pick<MachineProgram, "functions" | "startup">,
  frameId: string,
  facts: MachineSourceFacts,
  cpu: CpuFacts,
  swapBodies: boolean,
) {
  if (facts.orderedScreenFillUsesPointers !== true) return;
  const frame = program.functions.find(({ id }) => id === frameId);
  const draw = program.functions.find(({ sourceFunction }) =>
    facts.orderedScreenFills?.some(({ loop }) => loop.function.id === sourceFunction),
  );
  const actor = program.functions.find(
    ({ sourceFunction }) => sourceFunction === facts.actorPublication?.id,
  );
  const byEntry = new Map(program.functions.map((fn) => [fn.id, fn]));
  const callTarget = (instruction: MachineInstruction | undefined) =>
    instruction?.opcode === "jsr" && instruction.operand?.kind === "label"
      ? byEntry.get(instruction.operand.label)
      : undefined;
  const player = callTarget(frame?.blocks[0]?.instructions[4]);
  const enemy = callTarget(frame?.blocks[0]?.instructions[5]);
  if (
    frame === undefined ||
    draw === undefined ||
    actor === undefined ||
    player === undefined ||
    enemy === undefined
  )
    return;
  const owners = [frame, draw, actor, player, enemy];
  if (
    new Set(owners).size !== owners.length ||
    owners.some(
      (fn) =>
        fn.placement?.at != null ||
        directCallSites([...program.functions, program.startup], fn) === null,
    )
  )
    return;
  const drawing = clearPrefix(draw, facts, cpu);
  const jump = nonzeroTest(player, cpu);
  const patrol = equalityStores(enemy, cpu);
  if (drawing === undefined || jump === undefined || patrol === undefined) return;
  const replacements = new Map(
    [...drawing, jump, ...patrol.replacements].map((block) => [block.label, block]),
  );
  const functions = Object.freeze(
    program.functions.map((fn) => {
      if (swapBodies && fn === frame) return actor;
      if (swapBodies && fn === actor) return frame;
      if (!owners.includes(fn)) return fn;
      return Object.freeze({
        ...fn,
        blocks: Object.freeze(fn.blocks.map((block) => replacements.get(block.label) ?? block)),
      });
    }),
  );
  const { a, n, c } = BYTE_WINDOW_CHANGED;
  const starts = [
    ...patrol.starts,
    { block: jump, index: jump.instructions.length, changed: a | n | c },
  ];
  return { functions, starts };
}

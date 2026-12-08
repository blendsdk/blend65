import type { CompleteC64Layout } from "../artifacts/acme-validate.js";
import { comparisonTailReturnSchedule } from "../machine/comparison-tail-return.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineFunction, MachineInstruction } from "../machine/machine-types.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import type { SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import { admittedRawRam } from "./size-observer-raw-layout.js";

/**
 * Accept the control shape for literal byte reads that directly feed an
 * unchanged comparison in a selected short-circuit arm. The arm is still
 * reached by the same predicate. The normal raw observer separately checks
 * each actual instruction, address, ownership and effect in both layouts.
 * @param fn Exact checked source selected for comparison-tail lowering.
 * @returns Whether every raw operation in the body fits this narrow class.
 */
export function comparisonTailRawReads(fn: SemanticFunction): boolean {
  const projection = comparisonTailReturnSchedule(fn);
  if (projection === undefined) return false;
  const blocks = new Map(projection.blocks.map((block) => [block.id, block]));
  const literal = literalResolver(valueDefinitions(fn.blocks));
  return fn.blocks.every((source) => {
    const raw = source.operations.filter(
      (op) => op.kind === "memory-read" || op.kind === "memory-write",
    );
    if (raw.length === 0) return true;
    const selected = blocks.get(source.id);
    const comparison = source.operations.at(-1);
    if (
      selected?.terminator.kind !== "branch" ||
      source.terminator.kind !== "jump" ||
      selected.operations !== source.operations ||
      comparison?.kind !== "binary" ||
      selected.terminator.condition !== comparison.result
    )
      return false;
    return raw.every((operation) => {
      if (
        operation.kind !== "memory-read" ||
        operation.width !== 1 ||
        (operation.result !== comparison.left && operation.result !== comparison.right)
      )
        return false;
      const address = literal(operation.address);
      if (address === undefined || address < 0n || address > 0xffffn) return false;
      const byte = Number(address);
      return admittedRawRam({ start: byte, end: byte });
    });
  });
}

/** Whether this instruction uses the exact immediate byte as its second operand. */
function immediateByte(instruction: MachineInstruction | undefined, byte: number): boolean {
  return (
    instruction?.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === byte
  );
}

/**
 * Check which value each actual branch polarity selects. A final short
 * branch may exchange taken and fallthrough; a long branch jumps on the
 * inverse of its encoded skip. Neither change may exchange source outcomes.
 * The bounded shape uses an ordinary Boolean load, byte equality tests, and
 * two immediate returns. Other machine shapes keep their ordinary recipe.
 * @param fn Exact checked source whose two return paths were projected.
 * @param machine Actual placed function after all branch shaping.
 * @param intervals Actual placement of named source objects in this image.
 * @returns Whether the final returns and every changed edge correspond.
 */
export function comparisonTailEdgesMatch(
  fn: SemanticFunction,
  machine: MachineFunction,
  intervals: CompleteC64Layout["intervals"],
): boolean {
  const schedule = comparisonTailReturnSchedule(fn);
  if (schedule === undefined || machine.observerBlocks === undefined) return false;
  const labels = new Map(machine.blocks.map((block) => [block.label, block]));
  const sourceIds = new Map(machine.observerBlocks.map(([block, names]) => [block.id, names]));
  const definitions = valueDefinitions(fn.blocks);
  const literal = literalResolver(definitions);
  const homes = new Map(intervals.map(({ id, start }) => [id, start]));
  const guard = schedule.guard.terminator;
  const guardLoad = guard.kind === "branch" ? definitions.get(guard.condition) : undefined;
  if (guardLoad?.kind !== "load") return false;

  /** Match the actual direct load into A to one original byte, after placement. */
  const loadMatches = (
    instruction: MachineInstruction | undefined,
    source: SemanticOperation | undefined,
  ): boolean => {
    if (
      instruction?.opcode !== "lda" ||
      (instruction.mode !== "absolute" && instruction.mode !== "zero-page")
    )
      return false;
    const operand = instruction.operand;
    let address: number | undefined;
    if (operand?.kind === "absolute") address = operand.value;
    else if (
      operand?.kind === "label" &&
      operand.addressByte === undefined &&
      operand.transform === undefined &&
      operand.addressTransform === undefined
    ) {
      const base = homes.get(operand.label);
      if (base !== undefined) address = base + (operand.offset ?? 0);
    }
    if (address === undefined) return false;
    if (source?.kind === "memory-read")
      return source.width === 1 && literal(source.address) === BigInt(address);
    return (
      source?.kind === "load" &&
      source.place.path.length === 0 &&
      homes.get(bindingLabel("global", source.place.root)) === address
    );
  };

  /** Collapse only empty, in-body transfers. Never bypass an operation or loop. */
  const endpoint = (start: string | undefined): string | undefined => {
    const visited = new Set<string>();
    while (start !== undefined && !visited.has(start)) {
      visited.add(start);
      const block = labels.get(start);
      if (block === undefined) return;
      const edge = block.terminator;
      if (block.instructions.length > 0 || (edge.kind !== "jump" && edge.kind !== "fallthrough"))
        return start;
      start = edge.target;
    }
    return undefined;
  };
  const associatedBlock = (id: string) => {
    const names = sourceIds.get(id);
    return names?.length === 1 ? labels.get(names[0]!) : undefined;
  };

  const tests = new Map(schedule.comparisons.map((comparison) => [comparison.result, comparison]));
  let proved = 0;
  for (const source of schedule.blocks) {
    const branch = source.terminator;
    if (branch.kind !== "branch") continue;
    const comparison = tests.get(branch.condition);
    if (source.id !== schedule.guard.id && comparison === undefined) continue;
    const block = associatedBlock(source.id);
    const edge = block?.terminator;
    if (
      block === undefined ||
      (edge?.kind !== "branch" && edge?.kind !== "long-branch") ||
      (edge.opcode !== "beq" && edge.opcode !== "bne")
    )
      return false;
    const producer = block.instructions.at(-1);
    let zeroIsTrue = false;
    if (comparison === undefined) {
      if (!loadMatches(producer, guardLoad)) return false;
    } else {
      const left = definitions.get(comparison.left);
      const right = literal(comparison.right);
      if (
        (comparison.operator !== "==" && comparison.operator !== "!=") ||
        left === undefined ||
        !("type" in left) ||
        left.type.kind !== "scalar" ||
        left.type.name !== "byte" ||
        right === undefined ||
        right < 0n ||
        right > 255n
      )
        return false;
      const testsLoadDirectly = right === 0n && block.instructions.length === 1;
      if (
        testsLoadDirectly
          ? !loadMatches(producer, left)
          : block.instructions.length !== 2 ||
            !loadMatches(block.instructions[0], left) ||
            (producer?.opcode !== "cmp" && producer?.opcode !== "eor") ||
            !immediateByte(producer, Number(right))
      )
        return false;
      zeroIsTrue = comparison.operator === "==";
    }
    const takenOnZero = edge.kind === "branch" ? edge.opcode === "beq" : edge.opcode === "bne";
    const taken = edge.kind === "branch" ? edge.target : edge.jump.target;
    const success = endpoint(associatedBlock(branch.whenTrue)?.label);
    const failure = endpoint(associatedBlock(branch.whenFalse)?.label);
    if (
      success === undefined ||
      failure === undefined ||
      success === failure ||
      endpoint(takenOnZero === zeroIsTrue ? taken : edge.fallthrough) !== success ||
      endpoint(takenOnZero === zeroIsTrue ? edge.fallthrough : taken) !== failure
    )
      return false;
    proved += 1;
  }
  if (proved !== tests.size + 1) return false;
  return ([schedule.zero, schedule.one] as const).every((id, byte) => {
    const block = associatedBlock(id);
    return (
      block?.terminator.kind === "return" &&
      block.instructions.length === 1 &&
      block.instructions[0]?.opcode === "lda" &&
      immediateByte(block.instructions[0], byte)
    );
  });
}

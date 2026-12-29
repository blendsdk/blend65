import { machineSuccessors } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";
import { RAW_TRANSFERS } from "./raw-transfers.js";

/** A physical direct call or tail must name the complete entry, not a byte or offset. */
export function storedTransferLabel(instruction: MachineInstruction): string | undefined {
  const operand = instruction.operand;
  return (instruction.opcode === "jsr" || instruction.opcode === "jmp") &&
    instruction.mode === "absolute" &&
    operand?.kind === "label" &&
    operand.addressByte === undefined &&
    operand.transform === undefined &&
    operand.addressTransform === undefined &&
    (operand.offset ?? 0) === 0
    ? operand.label
    : undefined;
}

/** Names of the places one call or jump can go to; none when the code does not tell. */
export function transferLabels(i: MachineInstruction, block: MachineBlock): readonly string[] {
  const label = storedTransferLabel(i);
  if (label !== undefined) return [label];
  return i.opcode === "jmp" && i.mode === "indirect" ? (block.indirectTargets ?? []) : [];
}

/** The blocks of some functions under every name that a transfer can use. */
export function blocksByName(
  functions: readonly MachineFunction[],
): ReadonlyMap<string, MachineBlock> {
  return new Map(
    functions.flatMap((fn) => [
      ...fn.blocks.slice(0, 1).map((block) => [fn.id, block] as const),
      ...fn.blocks.map((block) => [block.label, block] as const),
    ]),
  );
}

/**
 * The blocks a function can go on to when it ends with a jump out of itself, by name.
 * @param program Program with its start-up code, which has the exit of the entry function.
 * @returns None for a program with a handler: that can look at any byte between two instructions.
 * @example const exit = blocksOutside(program).get("startup.restore");
 */
export function blocksOutside(program: MachineProgram): ReadonlyMap<string, MachineBlock> {
  const all = [program.startup, ...program.functions];
  const interrupted = all.some(({ executionContext: at }) => (at?.domain ?? "main") !== "main");
  return blocksByName(interrupted ? [] : all);
}

/**
 * Collect some places and all that follow from them.
 * @example const all = reachableFrom([entry], (block) => flow.get(block)!.next);
 */
export function reachableFrom<Place>(
  from: Iterable<Place>,
  next: (place: Place) => Iterable<Place>,
): ReadonlySet<Place> {
  // A set also visits what is added while it is walked.
  const all = new Set(from);
  for (const place of all) for (const other of next(place)) all.add(other);
  return all;
}

/** Where control goes from one block. */
export interface BlockFlow {
  /** Routines it calls. */
  readonly calls: readonly MachineBlock[];
  /** Blocks it goes on to. */
  readonly next: readonly MachineBlock[];
  /** How many of its instructions control arrives at; one more when it arrives at the exit. */
  readonly to: number;
}

/**
 * Follow control from some blocks, as far as the code itself tells.
 *
 * Code after a call is reached only when the called routine can return. Nothing behind an endless
 * loop is reached, in the same routine or in the one that called it. A destination that is not
 * told adds nothing, so the answer can be too small, never too large.
 * @param entries Blocks where control starts.
 * @param named Every block of the program by name.
 * @param comesBack Whether a call to something outside the program returns.
 * @returns The reached blocks, and all blocks from which their routine can return.
 * @example const { reached } = walkControl([entry], blocksByName(functions));
 */
export function walkControl(
  entries: readonly MachineBlock[],
  named: ReadonlyMap<string, MachineBlock>,
  comesBack: (call: MachineInstruction) => boolean = () => false,
): {
  readonly reached: ReadonlyMap<MachineBlock, BlockFlow>;
  readonly returning: ReadonlySet<MachineBlock>;
} {
  const returning = new Set<MachineBlock>();
  const known = (labels: readonly string[]) => labels.flatMap((label) => named.get(label) ?? []);
  const follow = (block: MachineBlock): BlockFlow => {
    const calls: MachineBlock[] = [];
    for (const [at, i] of block.instructions.entries()) {
      if (i.opcode !== "jsr" && !RAW_TRANSFERS.has(i.opcode)) continue;
      const targets = known(transferLabels(i, block));
      if (i.opcode !== "jsr") return { calls, next: targets, to: at + 1 };
      calls.push(...targets);
      const [called] = targets;
      if (!(called === undefined ? comesBack(i) : returning.has(called)))
        return { calls, next: [], to: at + 1 };
    }
    return { calls, next: known(machineSuccessors(block)), to: block.instructions.length + 1 };
  };
  // Start from "no routine returns" and add what is shown to return, until nothing changes.
  const blocks = [...new Set(named.values())].reverse();
  for (let size = -1; size !== returning.size; ) {
    size = returning.size;
    for (const block of blocks) {
      const { next, to } = follow(block);
      const leaves = to > block.instructions.length && block.terminator.kind === "return";
      if (leaves || next.some((other) => returning.has(other))) returning.add(block);
    }
  }
  const reached = new Map<MachineBlock, BlockFlow>();
  reachableFrom(entries, (block) => {
    const flow = follow(block);
    reached.set(block, flow);
    return [...flow.calls, ...flow.next];
  });
  return { reached, returning };
}

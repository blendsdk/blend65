import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";

/** One block and the only predecessor whose completed facts may be carried into it. */
export interface WriteBlockEntry {
  /** Actual immutable block identity. */
  readonly block: MachineBlock;
  /** A unique already-visited predecessor in this body, absent at unresolved boundaries. */
  readonly predecessor: MachineBlock | undefined;
  /** A join, cycle, external ingress or unreachable block lost its incoming facts. */
  readonly unresolved: boolean;
}

/** Enumerate the represented outgoing transfers; calls are separate external ingresses. */
function targets(block: MachineBlock): readonly string[] {
  const end = block.terminator;
  return end.kind === "branch"
    ? [end.target, end.fallthrough]
    : end.kind === "long-branch"
      ? [end.jump.target, end.fallthrough]
      : end.kind === "jump" || end.kind === "fallthrough"
        ? [end.target]
        : [];
}

/**
 * Order unique predecessor chains without treating joins or cycles as empty
 * machine state. Interior calls/dispatches and cross-body transfers are external
 * ingresses, even when a local predecessor also reaches that label.
 *
 * @param program Complete emitted program, including callers and dispatches.
 * @param body Body whose write facts are being scanned.
 * @param charge Existing finite proof budget.
 * @returns A bounded scan order, or null when the budget is exhausted.
 */
export function writeBlockEntries(
  program: MachineProgram,
  body: MachineFunction,
  charge: (amount: number) => boolean,
): readonly WriteBlockEntry[] | null {
  if (!charge(body.blocks.length)) return null;
  const blocks = new Map(body.blocks.map((block) => [block.label, block]));
  const incoming = new Map<MachineBlock, Set<MachineBlock>>();
  const external = new Set<string>();
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length + (block.indirectTargets?.length ?? 0)))
        return null;
      for (const label of targets(block)) {
        const target = blocks.get(label);
        if (!target) continue;
        if (fn !== body) external.add(label);
        const previous = incoming.get(target) ?? new Set();
        previous.add(block);
        incoming.set(target, previous);
      }
      for (const label of block.indirectTargets ?? []) external.add(label);
      for (const i of block.instructions)
        if (i.opcode === "jsr" && i.operand?.kind === "label") {
          external.add(i.operand.label);
          if (i.operand.label === body.id && body.blocks[0]) external.add(body.blocks[0].label);
        }
    }
  const remaining = new Set(body.blocks);
  const visited = new Set<MachineBlock>();
  const result: WriteBlockEntry[] = [];
  while (remaining.size > 0) {
    if (!charge(remaining.size)) return null;
    let progress = false;
    for (const block of remaining) {
      const previous = incoming.get(block);
      const predecessor = previous?.size === 1 ? [...previous][0] : undefined;
      const boundary =
        block === body.blocks[0] || external.has(block.label) || previous?.size !== 1;
      if (!boundary && predecessor && !visited.has(predecessor)) continue;
      result.push({
        block,
        predecessor: boundary ? undefined : predecessor,
        unresolved:
          external.has(block.label) ||
          (boundary
            ? block !== body.blocks[0] || (previous?.size ?? 0) > 0
            : predecessor === undefined),
      });
      remaining.delete(block);
      visited.add(block);
      progress = true;
    }
    if (!progress) {
      // Break a predecessor cycle at an explicit unknown boundary, never by
      // pretending that no earlier setup exists.
      const block = remaining.values().next().value;
      if (!block) return null;
      result.push({ block, predecessor: undefined, unresolved: true });
      remaining.delete(block);
      visited.add(block);
    }
  }
  return result;
}

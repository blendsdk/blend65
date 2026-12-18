import type { MachineBlock } from "../machine/machine-types.js";

/** Clock cost belongs to this destination, not to the branch as a whole. */
export interface PlacedCycleEdge {
  /** Physical destination label. */
  readonly target: string;
  /** Nominal transfer clocks, including a taken page crossing. */
  readonly clocks: number;
}

/** Resolve the real relative branch or inverse-branch-over-JMP after placement. */
export function placedEdges(
  block: MachineBlock,
  blocks: ReadonlyMap<string, MachineBlock>,
): PlacedCycleEdge[] | null {
  const end = block.terminator;
  if (block.origin === undefined || !Number.isInteger(block.origin) || block.origin < 0)
    return null;
  const pc = block.instructions.reduce(
    (at, i) => (i.cost.bytes > 0 ? at + i.cost.bytes : NaN),
    block.origin,
  );
  if (pc > 0xffff || !Number.isInteger(pc)) return null;
  if (end.kind === "return") return end.opcode === "rts" ? [] : null;
  if (end.kind === "unreachable") return null;
  if (end.kind === "jump")
    return pc <= 0xfffd && blocks.has(end.target) ? [{ target: end.target, clocks: 3 }] : null;
  if (end.kind === "fallthrough")
    return blocks.get(end.target)?.origin === pc ? [{ target: end.target, clocks: 0 }] : null;
  const after = pc + 2;
  const long = end.kind === "long-branch";
  const taken = long ? end.fallthrough : end.target;
  const other = long ? end.jump.target : end.fallthrough;
  const destination = blocks.get(taken)?.origin;
  if (
    destination === undefined ||
    !blocks.has(other) ||
    after + (long ? 3 : 0) > 0xffff ||
    destination < 0 ||
    destination > 0xffff ||
    !Number.isInteger(destination) ||
    blocks.get(end.fallthrough)?.origin !== after + (long ? 3 : 0) ||
    destination - after < -128 ||
    destination - after > 127
  )
    return null;
  return [
    { target: taken, clocks: after >> 8 === destination >> 8 ? 3 : 4 },
    { target: other, clocks: long ? 5 : 2 },
  ];
}

/**
 * Follow only physically proved, instruction-empty, zero-clock aliases.
 *
 * Layout may redirect incoming edges past these labels. Their destination is
 * the same cycle boundary, but an instruction, a JMP or an unproved fallthrough
 * is not free. Missing targets and cyclic alias chains have no proved endpoint.
 *
 * @param start Source-mapped label, possibly absent from an incomplete mapping.
 * @param blocks Actual placed blocks, including retained empty aliases.
 * @returns The first non-alias label, or undefined when resolution is unproved.
 * @example const boundary = zeroClockEndpoint(sourceAnchor, blocks);
 */
export function zeroClockEndpoint(
  start: string | undefined,
  blocks: ReadonlyMap<string, MachineBlock>,
): string | undefined {
  const visited = new Set<string>();
  let label = start;
  while (label !== undefined && !visited.has(label)) {
    visited.add(label);
    const block = blocks.get(label);
    if (!block) return undefined;
    if (block.instructions.length !== 0 || block.terminator.kind !== "fallthrough") return label;
    const edges = placedEdges(block, blocks);
    if (edges?.length !== 1 || edges[0]!.clocks !== 0) return undefined;
    label = edges[0]!.target;
  }
  return undefined;
}

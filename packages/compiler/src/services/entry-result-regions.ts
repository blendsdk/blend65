import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { ResultStoreRegion } from "../machine/result-store-proofs.js";
import { storeFormationMatches } from "./entry-store-formation.js";
import { placedEdges } from "./entry-cycle-edges.js";

/**
 * Empty layout bridges affect clocks, not address formation. A closed empty
 * transfer cycle has one canonical identity even though it has no finite exit.
 */
function endpoint(
  start: string,
  blocks: ReadonlyMap<string, MachineBlock>,
  charge: (amount: number) => boolean,
): string | undefined {
  const seen = new Set<string>();
  let label = start;
  while (!seen.has(label)) {
    if (!charge(1)) return undefined;
    seen.add(label);
    const block = blocks.get(label);
    if (!block) return undefined;
    if (block.instructions.length || !["jump", "fallthrough"].includes(block.terminator.kind))
      return label;
    const edges = placedEdges(block, blocks);
    if (edges?.length !== 1) return undefined;
    label = edges[0]!.target;
  }
  if (!charge(seen.size)) return undefined;
  let inCycle = false;
  let canonical = label;
  for (const member of seen) {
    inCycle ||= member === label;
    if (inCycle && member < canonical) canonical = member;
  }
  return canonical;
}

/** Compare logical control destinations after ordinary branch relaxation and empty-label folding. */
function sameExit(
  expected: MachineBlock,
  actual: MachineBlock,
  blocks: ReadonlyMap<string, MachineBlock>,
  charge: (amount: number) => boolean,
): boolean {
  const left = expected.terminator;
  const right = actual.terminator;
  if (left.kind === "return") return right.kind === "return" && left.opcode === right.opcode;
  if (left.kind === "unreachable") return right.kind === "unreachable";
  const same = (a: string, b: string) => {
    const first = endpoint(a, blocks, charge);
    return first !== undefined && first === endpoint(b, blocks, charge);
  };
  if (left.kind === "fallthrough" || left.kind === "jump")
    return (
      (right.kind === "fallthrough" || right.kind === "jump") && same(left.target, right.target)
    );
  if (
    (left.kind !== "branch" && left.kind !== "long-branch") ||
    (right.kind !== "branch" && right.kind !== "long-branch")
  )
    return false;
  // Either capture may already contain an inverse-branch-over-JMP. Compare
  // destinations selected by the opcode, not the spelling of the long form.
  const leftTarget = left.kind === "branch" ? left.target : left.fallthrough;
  const leftNext = left.kind === "branch" ? left.fallthrough : left.jump.target;
  const target = right.kind === "branch" ? right.target : right.fallthrough;
  const next = right.kind === "branch" ? right.fallthrough : right.jump.target;
  if (left.opcode === right.opcode) return same(leftTarget, target) && same(leftNext, next);
  const inverse = new Map([
    ["beq", "bne"],
    ["bne", "beq"],
    ["bcc", "bcs"],
    ["bcs", "bcc"],
    ["bmi", "bpl"],
    ["bpl", "bmi"],
    ["bvc", "bvs"],
    ["bvs", "bvc"],
  ]);
  return (
    inverse.get(left.opcode) === right.opcode && same(leftTarget, next) && same(leftNext, target)
  );
}

/** Read structured edges without accepting an unmodelled numeric or indirect transfer. */
function targets(block: MachineBlock): readonly string[] {
  const end = block.terminator;
  return end.kind === "branch"
    ? [end.target, end.fallthrough]
    : end.kind === "long-branch"
      ? [end.fallthrough, end.jump.target]
      : "target" in end
        ? [end.target]
        : [];
}

/**
 * Authenticate the emitted counted recipe as a region, not independent matching stores.
 * The complete entry/page/reset sequence must agree, and no outside edge may enter
 * after its initialization. Returned updates belong only to this body's incoming pointer.
 */
export function resultRegionUpdates(
  region: ResultStoreRegion,
  program: MachineProgram,
  charge: (amount: number) => boolean,
): readonly MachineInstruction[] | null {
  const functions = [program.startup, ...program.functions];
  const blocks = new Map(
    functions.flatMap((fn) => fn.blocks.map((block) => [block.label, block] as const)),
  );
  const entry = region.blocks[0]?.label;
  if (
    !entry ||
    blocks.size !== functions.reduce((count, fn) => count + fn.blocks.length, 0) ||
    !charge(blocks.size + region.blocks.length)
  )
    return null;
  const interiors = new Set(region.blocks.slice(1).map((block) => block.label));
  if (region.restoration.length) interiors.add(region.continuation);
  const updates: MachineInstruction[] = [];
  for (const expected of region.blocks) {
    const actual = blocks.get(expected.label);
    if (
      !actual ||
      actual.instructions.length > expected.instructions.length ||
      !sameExit(expected, actual, blocks, charge)
    )
      return null;
    if (expected.instructions.length === 0) {
      if (actual.instructions.length) return null;
    } else if (
      !storeFormationMatches(
        actual.instructions,
        actual.instructions.length - 1,
        expected.instructions,
        charge,
      )
    )
      return null;
    for (const update of region.updates.filter((step) => expected.instructions.includes(step))) {
      const selected = actual.instructions.filter(
        (step) =>
          step.source === update.source &&
          step.opcode === update.opcode &&
          step.mode === update.mode &&
          JSON.stringify(step.operand) === JSON.stringify(update.operand),
      );
      updates.push(...selected);
    }
  }
  if (region.restoration.length) {
    const actual = blocks.get(region.continuation);
    if (
      !actual ||
      !storeFormationMatches(
        actual.instructions,
        region.restoration.length - 1,
        region.restoration,
        charge,
      )
    )
      return null;
    updates.push(
      ...actual.instructions
        .slice(0, region.restoration.length)
        .filter((step) =>
          region.updates.some(
            (update) =>
              region.restoration.includes(update) &&
              update.opcode === step.opcode &&
              update.mode === step.mode &&
              update.source === step.source &&
              JSON.stringify(update.operand) === JSON.stringify(step.operand),
          ),
        ),
    );
  }
  const inside = new Set(region.blocks.map((block) => block.label));
  for (const fn of functions) {
    if (fn.blocks[0] && interiors.has(fn.blocks[0].label)) return null;
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length)) return null;
      if (!inside.has(block.label) && targets(block).some((label) => interiors.has(label)))
        return null;
      if (
        block.indirectTargets?.some((label) => interiors.has(label)) ||
        block.instructions.some(
          (step) => step.operand?.kind === "label" && interiors.has(step.operand.label),
        )
      )
        return null;
    }
  }
  return updates;
}

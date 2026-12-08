import { operationValueUses } from "../semantic/lower-control.js";
import type {
  BinaryOperation,
  ConstantOperation,
  MergeOperation,
  SemanticBlock,
  SemanticFunction,
} from "../semantic/operations.js";
import { semanticSuccessors } from "./lower-control.js";

/** The two incoming arms of a logical value join, with their original shared guard. */
interface ComparisonJoin {
  readonly guard: SemanticBlock;
  readonly selected: SemanticBlock;
  readonly bypass: SemanticBlock;
  readonly comparison: BinaryOperation;
  readonly zero: ConstantOperation;
}

/** Ordinary lowering input and the exact part whose exit routing changed. */
export interface ComparisonTailReturnSchedule {
  /** Body offered to the existing branch and return lowerers. */
  readonly blocks: readonly SemanticBlock[];
  /** The original truth-only guard, before any join is bypassed. */
  readonly guard: SemanticBlock;
  /** Comparisons that now control branches instead of materializing their results. */
  readonly comparisons: readonly BinaryOperation[];
  /** Source block reusing its false constant as an ordinary return. */
  readonly zero: string;
  /** Original join block, now returning true directly. */
  readonly one: string;
}

/**
 * Recover one comparison arm selected by `&&`. The comparison and false value
 * have no other consumers, and the empty bypass and join have no extra entries.
 */
function comparisonJoin(
  end: SemanticBlock,
  merge: MergeOperation,
  predecessors: ReadonlyMap<string, readonly SemanticBlock[]>,
  uses: ReadonlyMap<string, number>,
): ComparisonJoin | undefined {
  const incoming = predecessors.get(end.id) ?? [];
  if (
    !end.id.endsWith(":logical-end") ||
    merge.incoming.length !== 2 ||
    incoming.length !== 2 ||
    uses.get(merge.result) !== 1
  )
    return;
  const selected = incoming.find(({ id }) => id.endsWith(":logical-selected"));
  const bypass = incoming.find(({ id }) => id.endsWith(":logical-bypassed"));
  const comparison = selected?.operations.at(-1);
  const zero = bypass?.operations[0];
  if (
    selected?.terminator.kind !== "jump" ||
    bypass?.terminator.kind !== "jump" ||
    comparison?.kind !== "binary" ||
    comparison.type.kind !== "scalar" ||
    comparison.type.name !== "boolean" ||
    !["==", "!=", "<", "<=", ">", ">="].includes(comparison.operator) ||
    zero?.kind !== "constant" ||
    zero.value !== false ||
    bypass.operations.length !== 1 ||
    uses.get(comparison.result) !== 1 ||
    uses.get(zero.result) !== 1 ||
    !merge.incoming.some(
      ({ block, value }) => block === selected.id && value === comparison.result,
    ) ||
    !merge.incoming.some(({ block, value }) => block === bypass.id && value === zero.result)
  )
    return;

  const selectedPredecessors = predecessors.get(selected.id) ?? [];
  const bypassPredecessors = predecessors.get(bypass.id) ?? [];
  const guard = selectedPredecessors[0];
  if (
    selectedPredecessors.length !== 1 ||
    bypassPredecessors.length !== 1 ||
    guard !== bypassPredecessors[0] ||
    guard?.terminator.kind !== "branch" ||
    guard.terminator.whenTrue !== selected.id ||
    guard.terminator.whenFalse !== bypass.id
  )
    return;
  return { guard, selected, bypass, comparison, zero };
}

/**
 * Branch directly on the compared value of an ordinary one-exit Boolean
 * function instead of copying it through the terminal join. A left-associated
 * comparison can also feed the next guard without materializing its result.
 * The original operand operations and block IDs remain available to observers.
 * @param fn Exact checked source function before any storage selection.
 * @returns A local emission schedule, or undefined for the ordinary value path.
 */
export function comparisonTailReturnSchedule(
  fn: SemanticFunction,
): ComparisonTailReturnSchedule | undefined {
  if (fn.entryKind !== "ordinary" || fn.result.kind !== "scalar" || fn.result.name !== "boolean")
    return;
  const returns = fn.blocks.filter(({ terminator }) => terminator.kind === "return");
  const end = returns[0];
  const merge = end?.operations[0];
  if (
    returns.length !== 1 ||
    end?.terminator.kind !== "return" ||
    end.operations.length !== 1 ||
    merge?.kind !== "merge" ||
    end.terminator.value !== merge.result
  )
    return;

  const predecessors = new Map(fn.blocks.map(({ id }) => [id, [] as SemanticBlock[]]));
  const uses = new Map<string, number>();
  const use = (value: string) => uses.set(value, (uses.get(value) ?? 0) + 1);
  for (const block of fn.blocks) {
    for (const target of semanticSuccessors(block.terminator))
      predecessors.get(target)?.push(block);
    for (const operation of block.operations)
      for (const value of operationValueUses(operation)) use(value);
    const edge = block.terminator;
    if (edge.kind === "return" && edge.value !== null) use(edge.value);
    if (edge.kind === "branch") use(edge.condition);
  }
  const tail = comparisonJoin(end, merge, predecessors, uses);
  if (tail === undefined) return;

  const replacements = new Map<string, SemanticBlock>();
  const replace = (block: SemanticBlock, terminator: SemanticBlock["terminator"]) =>
    replacements.set(block.id, Object.freeze({ ...block, terminator: Object.freeze(terminator) }));
  const branch = (join: ComparisonJoin, whenTrue: string) =>
    replace(join.selected, {
      kind: "branch",
      condition: join.comparison.result,
      whenTrue,
      whenFalse: tail.bypass.id,
    });
  branch(tail, end.id);
  replace(tail.bypass, { kind: "return", value: tail.zero.result });
  const one: ConstantOperation = Object.freeze({
    kind: "constant",
    result: merge.result,
    type: merge.type,
    span: merge.span,
    integer: null,
    value: true,
  });
  replacements.set(end.id, Object.freeze({ ...end, operations: Object.freeze([one]) }));

  // If the left comparison feeds only the next guard, its false arm and
  // empty join can both go straight to the final false return.
  const priorMerge = tail.guard.operations[0];
  const prior =
    tail.guard.operations.length === 1 &&
    tail.guard.terminator.kind === "branch" &&
    priorMerge?.kind === "merge" &&
    tail.guard.terminator.condition === priorMerge.result
      ? comparisonJoin(tail.guard, priorMerge, predecessors, uses)
      : undefined;
  if (prior !== undefined) {
    branch(prior, tail.selected.id);
    if (prior.guard.terminator.kind !== "branch") return;
    replace(prior.guard, { ...prior.guard.terminator, whenFalse: tail.bypass.id });
  }
  return Object.freeze({
    blocks: Object.freeze(
      fn.blocks
        .filter((block) => prior === undefined || (block !== prior.bypass && block !== tail.guard))
        .map((block) => replacements.get(block.id) ?? block),
    ),
    guard: prior?.guard ?? tail.guard,
    comparisons: Object.freeze(
      prior === undefined ? [tail.comparison] : [prior.comparison, tail.comparison],
    ),
    zero: tail.bypass.id,
    one: end.id,
  });
}

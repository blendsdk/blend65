import { identityBoundMachineProgramContent } from "../machine/lowering-provenance.js";
import type { MachineContentObservation } from "../machine/lowering-provenance.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { RouteProofLeaf, RouteProofRecord } from "../machine/route-proof.js";
import { deriveProgramPathCycles, deriveRoutePathDifferences } from "./entry-path-cycles.js";
import type { CycleDifference, EntryCycleDifferences } from "./entry-cycle-differences.js";
import {
  collectRouteSegments,
  routeInstructionIdentity,
  routeSlice,
  sameRoutePenalty,
} from "./route-segments.js";
import type { RouteSegmentTable, RouteSlice } from "./route-segments.js";
import { equivalentInputs, stateNames } from "./route-input-equivalence.js";
import { pairRouteInputs, routeDecisionCorrelated } from "./route-decision-inputs.js";
import { opaqueRouteRegions } from "./route-opaque-regions.js";
import { routeMemoryAddress } from "./route-memory.js";

/** Repeated candidates share only the exact, revalidated direct-build table. */
const directTables = new WeakMap<
  MachineProgram,
  {
    readonly content: MachineContentObservation;
    readonly table: RouteSegmentTable;
  }
>();

/** Mutable nested evidence cannot turn a previous association into a new proof. */
function directTable(program: MachineProgram): RouteSegmentTable | undefined {
  let content: MachineContentObservation;
  try {
    content = identityBoundMachineProgramContent(program);
  } catch {
    return undefined;
  }
  const cached = directTables.get(program);
  if (
    cached !== undefined &&
    cached.content.fingerprint === content.fingerprint &&
    cached.content.references.length === content.references.length &&
    cached.content.references.every((reference, index) => reference === content.references[index])
  )
    return cached.table;
  const table = collectRouteSegments(program);
  if (table !== undefined) directTables.set(program, { content, table });
  return table;
}

/** One occurrence-preserving pairing, independent of physical label spelling. */
export interface SlicePair {
  /** Unpaired input observations or otherwise unproved conditions cannot correlate alternatives. */
  uncorrelated: boolean;
  /** External reads in either side of this fragment, including those without a partner. */
  readonly inputReads: Set<MachineInstruction>;
  /** One-to-one input reads whose complete ordered observation streams matched. */
  readonly inputPairs: Map<MachineInstruction, MachineInstruction>;
  /** Shared matched-input inventories for backward walks across source boundaries. */
  readonly pairedInputs: readonly [Set<MachineInstruction>, Set<MachineInstruction>];
  /** Fragments with complete observation correspondence, including empty streams. */
  readonly pairedBlocks: readonly [Set<MachineBlock>, Set<MachineBlock>];
  /** Actual direct fragment at this source occurrence. */
  readonly baseline: RouteSlice;
  /** Actual challenger fragment at the corresponding occurrence. */
  readonly candidate: RouteSlice;
  /** Matched continuations, including exact taken and untaken clocks. */
  readonly edges: readonly {
    readonly baselineTarget: string;
    readonly candidateTarget: string;
    readonly baselineClocks: number;
    readonly candidateClocks: number;
  }[];
  /** Only predecessor fragments in this same source block supply register state. */
  readonly predecessors: Set<SlicePair>;
  /** Control and call ingresses used only to establish equal hardware-stack depth. */
  readonly stackIngress: {
    readonly pair: SlicePair;
    readonly leftPosition: number;
    readonly rightPosition: number;
  }[];
}

/** All relative dataflow queries debit one finite proof budget, including failed matches. */
export interface RouteWorkBudget {
  /** Remaining backward-dataflow instruction and control work. */
  remaining: number;
}

const zero: CycleDifference = { maximum: 0, leaves: [] };

/** Publish one source-linked priced contribution, even when its difference is zero. */
function contribution(
  pair: SlicePair,
  kind: RouteProofLeaf["kind"],
  delta: number,
): CycleDifference {
  return { maximum: delta, leaves: [{ kind, delta, sourceSites: pair.baseline.segment.sites }] };
}

/** A source call's original occurrence and actual source/ABI callee must both match. */
function calls(slice: RouteSlice, table: RouteSegmentTable): string | undefined {
  const result = [];
  for (const instruction of slice.instructions) {
    if (instruction.opcode !== "jsr") continue;
    const operand = instruction.operand;
    const target = operand?.kind === "label" ? table.functions.get(operand.label) : undefined;
    if (target === undefined || operand?.kind !== "label" || (operand.offset ?? 0) !== 0)
      return undefined;
    result.push([instruction.source, instruction.sourceIteration ?? null, target]);
  }
  return JSON.stringify(result);
}

/** Source block identity of the actual outgoing entry, including function aliases. */
function destination(table: RouteSegmentTable, label: string): string | undefined {
  const block = table.blocks.get(label);
  return block === undefined ? undefined : table.owners.get(block.label)?.key;
}

/**
 * Match source-edge endpoints first. Lowering-internal decisions additionally
 * require the same flag computation; topology or a clock interval alone is not proof.
 * @param baseline Complete direct-build associations.
 * @param candidate Complete challenger associations.
 * @param budget Shared finite correspondence and input-work allowance.
 * @returns One-to-one physical/source occurrences, or no usable pairing.
 */
export function pairSlices(
  baseline: RouteSegmentTable,
  candidate: RouteSegmentTable,
  budget: RouteWorkBudget,
): readonly SlicePair[] | undefined {
  if (baseline.segments.size !== candidate.segments.size) return undefined;
  const pending: [string, string][] = [];
  for (const [key, segment] of baseline.segments) {
    const other = candidate.segments.get(key);
    if (
      other === undefined ||
      JSON.stringify(segment.source?.terminator) !== JSON.stringify(other.source?.terminator)
    )
      return undefined;
  }
  const leftRoot = baseline.program.startup.blocks[0]?.label;
  const rightRoot = candidate.program.startup.blocks[0]?.label;
  if (leftRoot === undefined || rightRoot === undefined) return undefined;
  pending.push([leftRoot, rightRoot]);
  const pairs = new Map<string, SlicePair>();
  const candidateEntries = new Map<string, string>();
  const covered = new Set<string>();
  const candidateCovered = new Set<string>();
  const pairedInputs = [new Set<MachineInstruction>(), new Set<MachineInstruction>()] as const;
  const pairedBlocks = [new Set<MachineBlock>(), new Set<MachineBlock>()] as const;
  let work = 0;
  while (pending.length > 0) {
    const [leftAlias, rightAlias] = pending.pop()!;
    const left = baseline.blocks.get(leftAlias)?.label;
    const right = candidate.blocks.get(rightAlias)?.label;
    if (left === undefined || right === undefined) return undefined;
    if (++work > 200_000) return undefined;
    const old = pairs.get(left);
    if (old !== undefined) {
      if (old.candidate.blocks[0]!.label !== right) return undefined;
      continue;
    }
    if (
      covered.has(left) ||
      candidateCovered.has(right) ||
      (candidateEntries.has(right) && candidateEntries.get(right) !== left)
    )
      return undefined;
    const a = routeSlice(baseline, left);
    const b = routeSlice(candidate, right);
    if (
      a === undefined ||
      b === undefined ||
      a.segment.key !== b.segment.key ||
      a.edges.length !== b.edges.length ||
      calls(a, baseline) === undefined ||
      calls(a, baseline) !== calls(b, candidate)
    )
      return undefined;
    const leftCalls = a.instructions.filter((instruction) => instruction.opcode === "jsr");
    const rightCalls = b.instructions.filter((instruction) => instruction.opcode === "jsr");
    for (const [index, call] of leftCalls.entries()) {
      const left = call.operand;
      const right = rightCalls[index]!.operand;
      if (left?.kind !== "label" || right?.kind !== "label") return undefined;
      pending.push([left.label, right.label]);
    }
    const occurrences = (slice: RouteSlice) =>
      [
        ...new Set(
          slice.instructions.length === 0
            ? [null]
            : slice.instructions.map((instruction) => instruction.sourceIteration ?? null),
        ),
      ].sort((a, b) => (a ?? -1) - (b ?? -1));
    if (JSON.stringify(occurrences(a)) !== JSON.stringify(occurrences(b))) return undefined;
    const sourceDecision =
      a.edges.length === 2 &&
      a.segment.source?.terminator.kind === "branch" &&
      a.edges.every((edge) => destination(baseline, edge.target) !== a.segment.key) &&
      b.edges.every((edge) => destination(candidate, edge.target) !== b.segment.key);
    if (!sourceDecision && a.decision !== b.decision) return undefined;
    const otherEdges = sourceDecision
      ? a.edges.map((edge) => {
          const key = destination(baseline, edge.target);
          const matches = b.edges.filter((other) => destination(candidate, other.target) === key);
          return matches.length === 1 ? matches[0] : undefined;
        })
      : b.edges;
    const edges = [];
    for (const [index, edge] of a.edges.entries()) {
      const other = otherEdges[index];
      if (
        other === undefined ||
        destination(baseline, edge.target) !== destination(candidate, other.target)
      )
        return undefined;
      edges.push({
        baselineTarget: edge.target,
        candidateTarget: other.target,
        baselineClocks: edge.clocks,
        candidateClocks: other.clocks,
      });
      pending.push([edge.target, other.target]);
    }
    const pair: SlicePair = {
      uncorrelated: false,
      inputReads: new Set(),
      inputPairs: new Map(),
      pairedInputs,
      pairedBlocks,
      baseline: a,
      candidate: b,
      edges,
      predecessors: new Set(),
      stackIngress: [],
    };
    pairs.set(left, pair);
    candidateEntries.set(right, left);
    for (const block of a.blocks) {
      if (++work > 200_000 || covered.has(block.label)) return undefined;
      covered.add(block.label);
    }
    for (const block of b.blocks) {
      if (++work > 200_000 || candidateCovered.has(block.label)) return undefined;
      candidateCovered.add(block.label);
    }
  }
  for (const pair of pairs.values()) {
    for (const edge of pair.edges) {
      const target = baseline.blocks.get(edge.baselineTarget)?.label;
      const next = target === undefined ? undefined : pairs.get(target);
      if (next !== undefined) {
        if (next.baseline.segment === pair.baseline.segment) next.predecessors.add(pair);
        next.stackIngress.push({
          pair,
          leftPosition: pair.baseline.instructions.length,
          rightPosition: pair.candidate.instructions.length,
        });
      }
    }
    const leftCalls = pair.baseline.instructions
      .map((instruction, index) => ({ instruction, index }))
      .filter(({ instruction }) => instruction.opcode === "jsr");
    const rightCalls = pair.candidate.instructions
      .map((instruction, index) => ({ instruction, index }))
      .filter(({ instruction }) => instruction.opcode === "jsr");
    for (const [index, call] of leftCalls.entries()) {
      const operand = call.instruction.operand;
      const label =
        operand?.kind === "label" ? baseline.blocks.get(operand.label)?.label : undefined;
      const callee = label === undefined ? undefined : pairs.get(label);
      if (callee === undefined) return undefined;
      callee.stackIngress.push({
        pair,
        leftPosition: call.index,
        rightPosition: rightCalls[index]!.index,
      });
    }
  }
  if (!pairRouteInputs([...pairs.values()], baseline, candidate, budget)) return undefined;
  for (const pair of pairs.values()) {
    pair.uncorrelated =
      pair.edges.length === 2 &&
      (!routeDecisionCorrelated(pair.baseline.blocks.at(-1)!, budget, baseline.inputs) ||
        !routeDecisionCorrelated(pair.candidate.blocks.at(-1)!, budget, candidate.inputs));
    const internalDecision =
      pair.baseline.edges.length === 2 &&
      !(
        pair.baseline.segment.source?.terminator.kind === "branch" &&
        pair.edges.every(
          (edge) => destination(baseline, edge.baselineTarget) !== pair.baseline.segment.key,
        )
      );
    if (internalDecision && !pair.uncorrelated) {
      const end = pair.baseline.blocks.at(-1)!.terminator;
      if (
        (end.kind !== "branch" && end.kind !== "long-branch") ||
        !equivalentInputs(
          pair,
          pair.baseline.instructions.length,
          stateNames(end.uses),
          baseline,
          candidate,
          budget,
        )
      )
        return undefined;
    }
  }
  return [...pairs.values()];
}

/** Complete straight-line CPU bounds; callee bodies remain separate contextual summaries. */
function sliceBounds(
  slice: RouteSlice,
  table: RouteSegmentTable,
): readonly [number, number] | undefined {
  let minimum = slice.clocks;
  let maximum = slice.clocks;
  for (const instruction of slice.instructions) {
    const cost = instruction.cost;
    if (
      !Number.isSafeInteger(cost.minCycles) ||
      !Number.isSafeInteger(cost.maxCycles) ||
      cost.minCycles < 0 ||
      cost.maxCycles < cost.minCycles
    )
      return undefined;
    minimum += cost.minCycles;
    const address = routeMemoryAddress({ ...instruction, mode: "absolute" }, table.program);
    // An eight-bit index cannot leave an aligned page. Keep this tighter envelope
    // local to the relative proof; published instruction costs remain untouched.
    const aligned =
      (instruction.mode === "absolute-x" || instruction.mode === "absolute-y") &&
      address !== undefined &&
      (address & 0xff) === 0 &&
      cost.maxCycles === cost.minCycles + 1;
    maximum += aligned ? cost.minCycles : cost.maxCycles;
  }
  return Number.isSafeInteger(maximum) ? [minimum, maximum] : undefined;
}

/** Exact work is subtracted; identical dynamic penalties cancel only with equal consumed state. */
function instructionDifference(
  pair: SlicePair,
  baseline: RouteSegmentTable,
  candidate: RouteSegmentTable,
  budget: RouteWorkBudget,
): CycleDifference | undefined {
  const a = sliceBounds(pair.baseline, baseline);
  const b = sliceBounds(pair.candidate, candidate);
  if (a === undefined || b === undefined) return undefined;
  if (!pair.baseline.blocks.every((block) => pair.pairedBlocks[0].has(block)))
    return contribution(pair, "opaque", b[1] - a[0]);
  if (a[0] === a[1] && b[0] === b[1]) return contribution(pair, "exact", b[1] - a[0]);
  const left = pair.baseline.instructions;
  const right = pair.candidate.instructions;
  const matched =
    left.length === right.length &&
    left.every((instruction, index) => {
      const other = right[index]!;
      // Exact instruction clocks do not depend on their payload values. For a
      // variable indexed load, correlate its address and index, not its result.
      // A later consumer of that result still needs the stricter input proof.
      if (
        instruction.cost.minCycles === instruction.cost.maxCycles &&
        other.cost.minCycles === other.cost.maxCycles
      )
        return true;
      if (
        instruction.opcode !== other.opcode ||
        instruction.mode !== other.mode ||
        !sameRoutePenalty(instruction, baseline, other, candidate)
      )
        return false;
      const register = instruction.mode === "absolute-x" ? "x" : "y";
      // The paired consumed-state proof already rejects an unpaired input.
      // A second per-build walk cannot strengthen that relative equality.
      return equivalentInputs(pair, index, [`r:${register}`], baseline, candidate, budget);
    });
  return contribution(pair, matched ? "matched" : "opaque", b[1] - (matched ? a[1] : a[0]));
}

/**
 * Attach local prices only after complete correspondence has closed.
 * @param pairs Unique, fully paired source occurrences.
 * @param baseline Actual direct-build table and walker boundaries.
 * @param candidate Actual challenger table and walker boundaries.
 * @param budget Shared finite proof-work allowance.
 * @returns Complete relative prices, or no proof if a boundary or region cannot close.
 */
export function prices(
  pairs: readonly SlicePair[],
  baseline: RouteSegmentTable,
  candidate: RouteSegmentTable,
  budget: RouteWorkBudget,
): EntryCycleDifferences | undefined {
  const instructions = new Map<string, CycleDifference>();
  const edges = new Map<string, CycleDifference>();
  const byBlock = new Map<string, SlicePair>();
  for (const pair of pairs) {
    for (const [slice, table] of [
      [pair.baseline, baseline],
      [pair.candidate, candidate],
    ] as const) {
      if (slice.blocks.slice(1).some((block) => table.loopBoundaries.has(block.label)))
        return undefined;
    }
    const difference = instructionDifference(pair, baseline, candidate, budget);
    if (difference === undefined) return undefined;
    for (const [index, block] of pair.baseline.blocks.entries()) {
      instructions.set(block.label, index === 0 ? difference : zero);
      byBlock.set(block.label, pair);
      if (index + 1 < pair.baseline.blocks.length) {
        const target = pair.baseline.blocks[index + 1]!.label;
        const end = block.terminator;
        if (end.kind !== "jump" && end.kind !== "fallthrough") return undefined;
        edges.set(JSON.stringify([block.label, target, end.kind === "jump" ? 3 : 0]), zero);
      }
    }
    const last = pair.baseline.blocks.at(-1)!;
    for (const edge of pair.edges) {
      const key = JSON.stringify([last.label, edge.baselineTarget, edge.baselineClocks]);
      const price = contribution(pair, "exact", edge.candidateClocks - edge.baselineClocks);
      const previous = edges.get(key);
      if (previous !== undefined && previous.maximum !== price.maximum) return undefined;
      edges.set(key, price);
    }
  }
  const regions = opaqueRouteRegions(pairs, baseline, candidate, budget);
  if (regions === undefined) return undefined;
  return {
    region: (block) => regions.get(block.label),
    instructions: (block) => instructions.get(block.label) ?? null,
    edge: (block, target, clocks) =>
      edges.get(JSON.stringify([block.label, target, clocks])) ?? null,
    returned: (block) => (byBlock.has(block.label) ? zero : null),
    control: (header, control, outcome) => {
      budget.remaining -= pairs.length + (baseline.program.cycleLoops?.length ?? 0);
      if (budget.remaining < 0) return null;
      const pair = byBlock.get(header);
      if (pair === undefined) return null;
      const other = candidate.controls.get(pair.candidate.blocks[0]!.label);
      if (other === undefined || other.trips !== control.trips) return null;
      // The normal completed control is exact. Before an early exit, unrelated
      // endpoint clocks must not be subtracted as if the same iteration chose them.
      // The opaque envelope is deliberately wider unless every control fragment ties.
      if (outcome === "normal") return contribution(pair, "exact", other.normal - control.normal);
      const sourceHeader = pair.baseline.segment.source?.id;
      const fact = baseline.program.cycleLoops?.find((loop) => loop.header.id === sourceHeader);
      const controlGroups = pairs.filter((part) => {
        const source = part.baseline.segment.source?.id;
        return source === sourceHeader || (fact !== undefined && source === fact.update.id);
      });
      const identical =
        fact !== undefined &&
        controlGroups.every(
          (part) =>
            part.baseline.instructions.length === part.candidate.instructions.length &&
            part.baseline.instructions.every((instruction, index) => {
              const otherInstruction = part.candidate.instructions[index]!;
              return (
                routeInstructionIdentity(instruction, baseline) ===
                  routeInstructionIdentity(otherInstruction, candidate) &&
                sameRoutePenalty(instruction, baseline, otherInstruction, candidate)
              );
            }) &&
            part.edges.every((edge) => edge.baselineClocks === edge.candidateClocks),
        );
      if (identical) return contribution(pair, "matched", 0);
      return contribution(pair, "opaque", other.last - control.first);
    },
  };
}

/**
 * Compare final constructions on their shared source routes.
 * Missing correspondence or an unproved positive route difference gives no proof.
 * Semantic preservation must already be closed for this pair. One build can come
 * from the checked program as written, the other from a simpler program that does
 * the same. Functions, contexts and blocks keep their identities and terminators
 * there: simplification only edits operations inside blocks. Blocks behind an
 * endless loop can be missing; then there is no proof, because both sides must
 * have every block. This proof supplies timing correspondence, not a second
 * optimizer or a substitute for the ordinary representation observers.
 * @param baseline Actual published direct construction.
 * @param candidate Final feasible challenger.
 * @returns Complete nonpositive path differences, or no usable route relation.
 * @example const record = proveRouteAdmission(direct.program, challenger.program);
 */
export function proveRouteAdmission(
  baseline: MachineProgram,
  candidate: MachineProgram,
): RouteProofRecord | undefined {
  const leftPaths = deriveProgramPathCycles(baseline);
  const rightPaths = deriveProgramPathCycles(candidate);
  if (
    leftPaths.length !== rightPaths.length ||
    leftPaths.some(
      (path) =>
        path.cycles.kind === "unknown" ||
        !rightPaths.some(
          (other) => other.pathId === path.pathId && other.cycles.kind !== "unknown",
        ),
    )
  )
    return undefined;
  const left = directTable(baseline);
  const right = collectRouteSegments(candidate);
  if (left === undefined || right === undefined) return undefined;
  const budget: RouteWorkBudget = { remaining: 200_000 };
  const paired = pairSlices(left, right, budget);
  if (paired === undefined) return undefined;
  const localPrices = prices(paired, left, right, budget);
  if (localPrices === undefined) return undefined;
  const record = deriveRoutePathDifferences(baseline, localPrices);
  return record === undefined || record.paths.some((path) => path.maxDelta > 0)
    ? undefined
    : record;
}

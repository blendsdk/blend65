import type { SemanticOperation } from "../semantic/operations.js";
import type { StorageRange } from "../storage/storage-types.js";
import { entryGraph } from "./fill-replay.js";
import {
  blockKey,
  construction,
  expectedFills,
  referenceLoopRegion,
  refused,
} from "./size-observer-constant-fills.js";
import type { ExpectedFill, FillRefusal } from "./size-observer-constant-fills.js";
import { proveCandidateFills } from "./size-observer-fill-proof.js";
import type { FinalObserverInput } from "./size-observers.js";

/** A fill proved in the candidate, with the blocks it occupies there. */
interface ProvedFillRegion {
  readonly expected: ExpectedFill;
  /** Comparison key of the block the fill starts at, its loop header's. */
  readonly start: string;
}

/** Every fill proved in the candidate, and every block they occupy. */
export interface ProvedFills {
  readonly regions: readonly ProvedFillRegion[];
  /** Comparison keys of the candidate blocks the fills occupy, each claimed once. */
  readonly claimed: ReadonlySet<string>;
}

/**
 * Prove every fill the candidate claims from its placed code, against the
 * fills the source proves, and with nothing after a fill reading a register
 * or flag it changed. No two fills may claim the same block, so each block
 * is accounted for once.
 * @param input Checked source with its reference and candidate.
 * @param privacy Final label origins and private-range test of the candidate.
 * @returns The proved fills, or the first refusal.
 * @example const fills = provedFillRegions(input, finalPrivacy(input, input.candidate.shared));
 */
export function provedFillRegions(
  input: FinalObserverInput,
  privacy: {
    readonly labels: ReadonlyMap<string, number>;
    readonly isPrivate: (range: StorageRange) => boolean;
  },
): ProvedFills | FillRefusal {
  const fills = expectedFills(input);
  if ("kind" in fills) return fills;
  const claimed = new Set<string>();
  if (fills.length === 0) return { regions: [], claimed };
  const proved = proveCandidateFills(input, fills, privacy.labels, privacy.isPrivate);
  if ("kind" in proved) return proved;
  const regions: ProvedFillRegion[] = [];
  for (const fill of proved) {
    const keys = fill.labels.map((label) => blockKey(fill.owner, label));
    if (keys.some((key) => claimed.has(key)))
      return refused("Two fills claim the same block", fill.expected.fill.store.span);
    for (const key of keys) claimed.add(key);
    regions.push({ expected: fill.expected, start: blockKey(fill.owner, fill.start) });
  }
  return { regions, claimed };
}

/**
 * Put each proved fill and the reference loop it replaces in the comparison
 * as one event at the loop's header. The reference loop must itself be
 * proved (see {@link referenceLoopRegion}) and start at the same block; its
 * blocks leave the comparison, each claimed once. Every other block is
 * compared exactly as it is.
 * @param input Checked source with its reference and candidate.
 * @param fills The candidate's proved fills.
 * @param reference Ordered events per reference block.
 * @param candidate Ordered events per candidate block, without the fills' blocks.
 * @param unknownReads Accesses whose address the source does not prove.
 * @returns The two event maps to compare, or why a fill cannot be compared.
 * @example const { before, after } = replaceFillEvents(input, fills, reference, candidate, reads);
 */
export function replaceFillEvents(
  input: FinalObserverInput,
  fills: ProvedFills,
  reference: ReadonlyMap<string, readonly string[]>,
  candidate: ReadonlyMap<string, readonly string[]>,
  unknownReads: ReadonlySet<SemanticOperation>,
):
  | {
      readonly before: ReadonlyMap<string, readonly string[]>;
      readonly after: ReadonlyMap<string, readonly string[]>;
    }
  | FillRefusal {
  if (fills.regions.length === 0) return { before: reference, after: candidate };
  if (input.reference.kind !== "feasible")
    return refused("A fill needs the reference loop it replaces", null);
  const shared = input.reference.shared;
  const before = new Map(reference);
  const after = new Map(candidate);
  const replaced = new Set<string>();
  const graph = entryGraph(shared.layout.program)!;
  for (const fill of fills.regions) {
    const site = fill.expected.fill.store.span;
    const loop = referenceLoopRegion(fill.expected, shared, reference, unknownReads, graph);
    if ("kind" in loop) return loop;
    const owner = construction(shared, fill.expected.fill)!;
    const start = blockKey(owner, loop.start);
    if (start !== fill.start) return refused("A fill does not start where its loop starts", site);
    for (const label of loop.labels) {
      const key = blockKey(owner, label);
      if (replaced.has(key)) return refused("Two fills claim the same reference block", site);
      replaced.add(key);
      before.delete(key);
    }
    before.set(start, [fill.expected.event]);
    after.set(fill.start, [fill.expected.event]);
  }
  return { before, after };
}

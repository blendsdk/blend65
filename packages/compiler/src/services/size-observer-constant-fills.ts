import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import { passesThrough } from "../machine/lower-constant-fill.js";
import { machineSuccessors } from "../machine/lower-control.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { constantFillLoops } from "../semantic/constant-fill-loops.js";
import type { ConstantFillLoop } from "../semantic/constant-fill-loops.js";
import type { SemanticBlock, SemanticOperation } from "../semantic/operations.js";
import { sourceOwners } from "./fill-replay.js";
import type { EntryGraph } from "./fill-replay.js";
import type { FinalObserverInput } from "./size-observers.js";

/**
 * Refusal of a fill whose biased store operand makes the processor read a
 * device page before writing. No supported profile places memory where this
 * can happen, so the refusal guards against a future layout that could.
 */
export const FILL_DISCARDED_READ_REFUSAL = "A fill's discarded read can reach the I/O pages";

/** One final layout as the observers see it. */
type FinalShared = FinalObserverInput["candidate"]["shared"];

/** A fill the source proves, with the single comparison event that stands for it. */
export interface ExpectedFill {
  /** The fill as the source derives it, never the lowering's own record. */
  readonly fill: ConstantFillLoop;
  /** Layout-free event: the store, the object, the filled range and the value. */
  readonly event: string;
}

/** Why a fill's proof did not close, with the source it concerns. */
export interface FillRefusal {
  readonly kind: "refused";
  readonly detail: string;
  readonly site: SourceSpan | null;
  /** The fill's own pointer lies on the byte of an object, and no other write is wrong. */
  readonly sharedByte?: boolean | undefined;
}

/** The blocks one proved loop or fill occupies in one final layout. */
export interface FillRegion {
  /** Label of the block every path into the region enters. */
  readonly start: string;
  /** Every block of the region, including any jump that branch layout inserted. */
  readonly labels: readonly string[];
}

/** Render a source span as a stable key shared by both layouts. */
function spanKey(span: SourceSpan | null): string {
  return span === null ? "-" : `${span.sourceId}:${span.start}:${span.end}`;
}

/**
 * A fill refusal at a source site.
 * @param detail Why the fill's proof did not close.
 * @param site The source the refusal concerns, if any.
 * @param shared Whether only a byte shared with an object caused it.
 * @returns The frozen refusal.
 * @example refused("A fill leaves its function", fill.store.span)
 */
export function refused(detail: string, site: SourceSpan | null, shared?: boolean): FillRefusal {
  return Object.freeze({ kind: "refused", detail, site, sharedByte: shared });
}

/** The one final construction of a source function, if there is exactly one. */
export function construction(
  shared: FinalShared,
  fill: ConstantFillLoop,
): MachineFunction | undefined {
  const key = bindingIdentityKey(fill.loop.function.id);
  const matches = shared.layout.program.functions.filter(
    (fn) => fn.sourceFunction !== undefined && bindingIdentityKey(fn.sourceFunction) === key,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Re-derive, from the checked source, every fill the candidate claims to have
 * lowered. The lowering's record only says which loops to look at: each must
 * be a loop the source itself proves to be exactly that fill, and the
 * reference must lower no loop as a fill.
 * @param input Checked source with its reference and candidate.
 * @returns The proved fills, or why a record cannot be trusted.
 * @example const fills = expectedFills(input);
 */
export function expectedFills(input: FinalObserverInput): readonly ExpectedFill[] | FillRefusal {
  const reference =
    input.reference.kind === "feasible" ? input.reference.shared.layout.program.functions : [];
  if (reference.some((fn) => (fn.constantFills?.length ?? 0) > 0))
    return refused("The reference build lowers a loop as a fill", null);
  const recorded = input.candidate.shared.layout.program.functions.flatMap(
    (fn) => fn.constantFills ?? [],
  );
  if (recorded.length === 0) return [];
  const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
  const objects = facts === undefined ? undefined : [...facts.functions.values()][0]?.objects;
  if (facts?.program !== input.checked.program || objects === undefined)
    return refused("A fill has no source facts to prove it against", recorded[0]!.store.span);
  const derived = constantFillLoops(input.checked.program, objects);
  const expected: ExpectedFill[] = [];
  for (const record of recorded) {
    const fill = derived.find(({ loop }) => loop.header === record.loop.header);
    if (
      fill === undefined ||
      fill.store !== record.store ||
      bindingIdentityKey(fill.object) !== bindingIdentityKey(record.object) ||
      fill.value !== record.value ||
      fill.firstByte !== record.firstByte ||
      fill.byteCount !== record.byteCount ||
      expected.some((other) => other.fill.loop.header === fill.loop.header)
    )
      return refused(
        "A fill is recorded for a loop the source does not prove to be that fill",
        record.store.span,
      );
    expected.push({
      fill,
      event: `fill:${spanKey(fill.store.span)}:${bindingIdentityKey(fill.object)}:${fill.firstByte}:${fill.byteCount}:${fill.value}`,
    });
  }
  return expected;
}

/**
 * Prove that the reference lowers the same source loop as a loop that does
 * nothing a run-time-address read could tell apart from the fill: its
 * blocks, from the header up to the exit, hold exactly the one object store
 * per element byte and no other protected write, raw access, call or CPU
 * state change, the source loop reads nothing at an unproved address, and
 * the rest of the program enters the loop only at its header. The values,
 * range and trip count are those of the source loop, which the reference
 * lowers like any other loop.
 * @param expected The source-proved fill.
 * @param shared The reference's final layout.
 * @param events The reference's ordered events per block.
 * @param unknownReads Accesses whose address the source does not prove.
 * @param graph Entry graph of the reference program.
 * @returns The loop's blocks, or why the proof did not close.
 * @example const region = referenceLoopRegion(fill, shared, events, unknownReads, graph);
 */
export function referenceLoopRegion(
  expected: ExpectedFill,
  shared: FinalShared,
  events: ReadonlyMap<string, readonly string[]>,
  unknownReads: ReadonlySet<SemanticOperation>,
  graph: EntryGraph,
): FillRegion | FillRefusal {
  const { fill } = expected;
  const { loop, store } = fill;
  const site = store.span;
  const fn = construction(shared, fill);
  if (fn === undefined)
    return refused("The reference loop of a fill has no single construction", site);
  const blocks = new Map(fn.blocks.map((block) => [block.label, block] as const));
  const mapping = new Map(fn.observerBlocks ?? []);
  const start = mapping.get(loop.header)?.[0];
  const exit = mapping.get(loop.exit)?.[0];
  if (start === undefined || exit === undefined || !blocks.has(start))
    return refused("The reference loop of a fill has no placed header or exit", site);
  const owners = sourceOwners(fn);
  const inLoop = (block: SemanticBlock) => block === loop.header || loop.members.has(block.id);
  const region = new Set<string>();
  const pending = [start];
  while (pending.length > 0) {
    const label = pending.pop()!;
    if (region.has(label)) continue;
    const owner = owners.get(label);
    if (owner !== undefined && !inLoop(owner)) {
      if (passesThrough(blocks, exit, (end) => end === label) === undefined)
        return refused("The reference loop of a fill leaves other than through its exit", site);
      continue;
    }
    const block = blocks.get(label);
    if (block === undefined)
      return refused("The reference loop of a fill leaves its function", site);
    region.add(label);
    pending.push(...machineSuccessors(block));
  }
  if (!graph.enteredOnlyAt(region, [start]))
    return refused("The reference loop of a fill can be entered other than at its header", site);
  const sourceBlocks = loop.function.blocks.filter(inLoop);
  if (
    sourceBlocks.some((block) => block.operations.some((operation) => unknownReads.has(operation)))
  )
    return refused("The reference loop of a fill reads an unproved address", site);
  const element = store.place.rootType?.kind === "array" ? store.place.rootType.element : undefined;
  const bytes = element === undefined ? 0 : semanticTypeSize(element);
  const wanted = Array.from(
    { length: bytes },
    (_, byte) => `typed:store:${spanKey(store.span)}:${byte}`,
  );
  const found = [...region].flatMap((label) => events.get(`${fn.id}\0${label}`) ?? []);
  if (
    found.length !== wanted.length ||
    wanted.some((event) => found.filter((other) => other === event).length !== 1)
  )
    return refused("The reference loop of a fill does more than its one object store", site);
  return { start, labels: [...region] };
}

/** Comparison key of a block, as the protected-write comparison uses it. */
export function blockKey(fn: MachineFunction, label: string): string {
  return `${fn.id}\0${label}`;
}

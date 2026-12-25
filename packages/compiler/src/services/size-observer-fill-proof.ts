import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import { passesThrough } from "../machine/lower-constant-fill.js";
import { machineSuccessors } from "../machine/lower-control.js";
import { bindingLabel } from "../machine/lower-state.js";
import type { MachineFunction } from "../machine/machine-types.js";
import type { SemanticBlock } from "../semantic/operations.js";
import type { StorageRange } from "../storage/storage-types.js";
import { C64_IO_WINDOW } from "../target/c64-mmio-mirrors.js";
import { entryGraph, fillChains, fillEntries } from "./fill-replay.js";
import type { FillReplay } from "./fill-replay.js";
import {
  construction,
  FILL_DISCARDED_READ_REFUSAL,
  refused,
} from "./size-observer-constant-fills.js";
import type { ExpectedFill, FillRefusal, FillRegion } from "./size-observer-constant-fills.js";
import type { FinalObserverInput } from "./size-observers.js";

/** One fill proved from the candidate's placed instructions. */
export interface ProvedCandidateFill extends FillRegion {
  readonly expected: ExpectedFill;
  /** Construction that runs it. */
  readonly owner: MachineFunction;
}

/**
 * Check one replayed fill against the fill the source proves. It must
 * continue at its loop's exit, and every edge out of the blocks it ran, also
 * one this run does not take, must stay inside them or reach that exit.
 * Every byte of the filled range in this layout must be written exactly
 * once, upward, with the fill's value; every other write must stay in
 * compiler-private memory; and no discarded read of an indexed store may
 * reach the I/O pages.
 */
function checkFill(
  expected: ExpectedFill,
  fn: MachineFunction,
  replay: FillReplay,
  labels: ReadonlyMap<string, number>,
  isPrivate: (range: StorageRange) => boolean,
): FillRefusal | null {
  const { fill } = expected;
  const site = fill.store.span;
  const blocks = new Map(fn.blocks.map((block) => [block.label, block] as const));
  const exit = new Map(fn.observerBlocks ?? []).get(fill.loop.exit)?.[0];
  const arrives = (from: string) =>
    passesThrough(blocks, from, (label) => label === replay.continuation) !== undefined;
  if (exit === undefined || !arrives(exit))
    return refused("A fill does not continue at its loop's exit", site);
  const inside = new Set(replay.visited);
  if (
    replay.visited.some((label) =>
      machineSuccessors(blocks.get(label)!).some(
        (target) => !inside.has(target) && !arrives(target),
      ),
    )
  )
    return refused("A fill can leave other than at its exit", site);
  const objectStart = labels.get(bindingLabel("global", fill.object));
  if (objectStart === undefined) return refused("A fill's object has no placed address", site);
  const first = objectStart + fill.firstByte;
  const last = first + fill.byteCount - 1;
  const filled = replay.writes.filter(({ address }) => address >= first && address <= last);
  // Outside its range a fill may only set up its own pointer: a bound
  // compiler home in zero page, whose use storage closure has accounted for.
  // Inside it, every store names the array or goes through that pointer.
  const object = `label:${bindingLabel("global", fill.object)}`;
  const pointer = new Set(
    replay.writes.flatMap(({ instruction: { operand }, via }) =>
      via === "pointer" && operand?.kind === "absolute" ? [operand.value, operand.value + 1] : [],
    ),
  );
  if (
    replay.writes.some(
      ({ address, via }) =>
        (address < first || address > last) &&
        (via !== "home" || !isPrivate({ start: address, end: address })),
    )
  )
    return refused(
      "A fill writes outside its range",
      site,
      // Only the pointer did: a build that keeps it off the byte of an object can pass this check.
      replay.writes.every(
        ({ address, via }) =>
          (via === "home" && pointer.has(address)) || (address >= first && address <= last),
      ),
    );
  if (filled.some(({ via }) => via !== object && via !== "pointer"))
    return refused("A fill writes its range through another object's address", site);
  if (
    filled.length !== fill.byteCount ||
    filled.some(({ address, value }, index) => address !== first + index || value !== fill.value)
  )
    return refused(
      "A fill does not write each byte of its range once, upward, with its value",
      site,
    );
  if (
    replay.discardedReads.some(
      (address) => address >= C64_IO_WINDOW.start && address <= C64_IO_WINDOW.end,
    )
  )
    return refused(FILL_DISCARDED_READ_REFUSAL, site);
  return null;
}

/**
 * Prove every fill the candidate claims, from its placed instructions. Fills
 * are replayed in chains: a fill that another fill leads directly into, and
 * that nothing else reaches, starts from that fill's exit state, so
 * consecutive fills may share a loaded value and index; any other fill
 * starts with nothing known. A chain may be entered only at its first
 * fill's start. After a chain's last fill, no code that can run next,
 * callers included, may read a register or flag the chain changed before
 * writing it: a fill leaves A, the index registers and N/Z changed, and the
 * source loop gave that code no value in them. A returning program's exit
 * through the startup's restoration counts as such code; what reaches its
 * return in A, X or Y is not handed back.
 * @param input Checked source with its reference and candidate.
 * @param fills The source-proved fills.
 * @param labels Final code and data origins of the candidate.
 * @param isPrivate Whether a candidate range lies wholly in compiler-private memory.
 * @returns The proved fills, or why one did not close.
 * @example const proved = proveCandidateFills(input, fills, labels, isPrivate);
 */
export function proveCandidateFills(
  input: FinalObserverInput,
  fills: readonly ExpectedFill[],
  labels: ReadonlyMap<string, number>,
  isPrivate: (range: StorageRange) => boolean,
): readonly ProvedCandidateFill[] | FillRefusal {
  const program = input.candidate.shared.layout.program;
  const byHeader = new Map<SemanticBlock, ExpectedFill>();
  for (const expected of fills) {
    const fn = construction(input.candidate.shared, expected.fill);
    const header = expected.fill.loop.header;
    if (fn === undefined || ![...fillEntries(fn).values()].some((entry) => entry.header === header))
      return refused(
        "A fill is not lowered by exactly one construction of its function",
        expected.fill.store.span,
      );
    byHeader.set(header, expected);
  }
  const graph = entryGraph(program)!;
  const chains = fillChains(program, labels, graph)!;
  const proved: ProvedCandidateFill[] = [];
  const site = (header: SemanticBlock) => byHeader.get(header)?.fill.store.span ?? null;
  for (const chain of chains) {
    if (chain.refused !== undefined)
      return refused(chain.refused.detail, site(chain.refused.header));
    const entries = fillEntries(chain.fn);
    for (const replay of chain.fills) {
      const expected = byHeader.get(replay.header);
      if (expected === undefined)
        return refused(
          "A fill is recorded for a loop the source does not prove to be that fill",
          null,
        );
      const failure = checkFill(expected, chain.fn, replay, labels, isPrivate);
      if (failure !== null) return failure;
      const head = [...entries.values()].find(({ header }) => header === replay.header)!;
      proved.push({
        expected,
        owner: chain.fn,
        start: head.head,
        labels: [...new Set([...head.entries, ...replay.visited])],
      });
    }
    if (!graph.enteredOnlyAt(chain.labels, chain.entries))
      return refused("A fill can be entered other than at its start", site(chain.fills[0]!.header));
  }
  if (proved.length !== fills.length)
    return refused("A fill is not lowered by exactly one construction of its function", null);
  for (const chain of chains) {
    const last = chain.fills.at(-1)!;
    const block = chain.fn.blocks.find(({ label }) => label === last.continuation);
    const changed = chain.fills.reduce((mask, replay) => mask | replay.changed, 0);
    if (
      block === undefined ||
      !continuationsIgnoreState(program, [{ block, index: 0, changed }], { programExit: true })
    )
      return refused(
        "Code after a fill reads a register or flag the fill changes",
        site(last.header),
      );
  }
  return proved;
}

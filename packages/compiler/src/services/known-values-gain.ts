import { blocksByName, reachableFrom, walkControl } from "../machine/control-walk.js";
import type { BlockFlow } from "../machine/control-walk.js";
import type { MachineBlock, MachineProgram } from "../machine/machine-types.js";
import { functionOrderObservedLabels } from "../layout/c64-function-order.js";
import { C64_FIRMWARE_EFFECTS } from "../target/c64-firmware-effects.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import { clockReads, slowerFunctions } from "./known-values-timing.js";
import type { FasterPlace } from "./known-values-timing.js";

/** ROM routines from the public jump table that the compiler calls; they come back to the caller. */
const firmware: ReadonlySet<number> = new Set(
  C64_FIRMWARE_EFFECTS.map(({ address }) => address).filter((address) => address >= 0xff81),
);

/** What a loop can do that ends only when something outside the program changes. */
const POLLS: ReadonlySet<string> = new Set("lda ldx ldy bit cmp cpx cpy and ora eor".split(" "));

/**
 * Collect the code of every loop that may wait for something. Such a loop makes more turns when a
 * turn takes less time, so nothing is gained in it.
 *
 * That is every loop that reads something which changes by itself, with the routines it calls,
 * unless every way from its header back to it passes through a whole inner wait. Whether it can be
 * left, and whether that depends on the read, is not looked into. A loop is all code between a
 * block that every way in passes and one jump back to it. Where a loop has a second way in, that
 * code and everything behind it is collected as well.
 */
function waitingBlocks(
  reached: ReadonlyMap<MachineBlock, BlockFlow>,
  entry: MachineBlock,
  program: MachineProgram,
): ReadonlySet<MachineBlock> {
  const clocks = new Set(clockReads(program).map(([block]) => block));
  const entries = new Set([entry, ...[...reached.values()].flatMap(({ calls }) => calls)]);
  const sources = new Map([...reached.keys()].map((block) => [block, [] as MachineBlock[]]));
  for (const [block, { next }] of reached) for (const to of next) sources.get(to)!.push(block);
  const ahead = new Map([...reached.keys()].map((block) => [block, new Set<MachineBlock>()]));
  const polls = new Map<MachineBlock, readonly MachineBlock[]>();
  const loops: { header: MachineBlock; all: ReadonlySet<MachineBlock> }[] = [];
  for (const [header, jumps] of sources)
    for (const jump of jumps) {
      const back = (block: MachineBlock) => (block === header ? [] : sources.get(block)!);
      const loop = new Set([...reachableFrom([jump], back), header]);
      if ([...loop].some((block) => block !== header && entries.has(block))) {
        ahead.get(header)!.add(jump);
        continue;
      }
      const all = reachableFrom(loop, (block) => {
        const { calls, next } = reached.get(block)!;
        return loop.has(block) ? calls : [...calls, ...next];
      });
      if (![...all].some((block) => clocks.has(block))) continue;
      if ([...all].every((block) => block.instructions.every((i) => POLLS.has(i.opcode))))
        polls.set(header, [...(polls.get(header) ?? []), ...loop]);
      else loops.push({ header, all });
    }
  // Blocks that control does not get past without a wait: those of a poll, and every call of a
  // routine that has one on each way through.
  const stops = new Set([...polls.values()].flat());
  const waiting = new Set(stops);
  const onward = (from: MachineBlock, except?: readonly MachineBlock[]) =>
    reachableFrom([from], (block) =>
      stops.has(block) && !except?.includes(block) ? [] : reached.get(block)!.next,
    );
  const waits = (called: MachineBlock) =>
    [...onward(called)].every((block) => stops.has(block) || reached.get(block)!.next.length > 0);
  for (let size = -1; size !== stops.size; ) {
    size = stops.size;
    for (const [block, { calls }] of reached) if (calls.some(waits)) stops.add(block);
  }
  // A loop with a whole wait on every way round does its work once per wait, so fewer cycles in
  // that work are a true gain. A wait where the loop itself starts is an inner one as well, unless
  // it can also be left for something outside the loop: then it is a part of the loop's own test.
  for (const { header, all } of loops) {
    const first = polls.get(header) ?? [];
    const leaves = (block: MachineBlock) =>
      reached.get(block)!.next.some((to) => !all.has(to) && !first.includes(to));
    const own = first.some(leaves) ? first : [];
    const free = onward(header, own);
    const back = sources.get(header)!.filter((jump) => !ahead.get(header)!.has(jump));
    if (back.some((jump) => free.has(jump) && (!stops.has(jump) || own.includes(jump))))
      for (const block of all) waiting.add(block);
  }
  // Without the jumps back, every block has its turn after the ones that lead to it.
  const left = new Set(reached.keys());
  for (let size = 0; size !== left.size; ) {
    size = left.size;
    for (const block of left)
      if (![...ahead.get(block)!].some((from) => left.has(from))) left.delete(block);
  }
  for (const block of left) waiting.add(block);
  return waiting;
}

/**
 * Follow control from start-up through the placed code.
 * @returns The reached blocks, and those of them that may be a part of a wait.
 * @example const { reached, waiting } = findWaits(layout.program);
 */
export function findWaits(program: MachineProgram): {
  readonly reached: ReadonlyMap<MachineBlock, BlockFlow>;
  readonly waiting: ReadonlySet<MachineBlock>;
} {
  const [entry] = program.startup.blocks;
  if (entry === undefined) return { reached: new Map(), waiting: new Set() };
  const { reached } = walkControl(
    [entry],
    blocksByName([program.startup, ...program.functions]),
    ({ operand }) => operand?.kind === "absolute" && firmware.has(operand.value),
  );
  return { reached, waiting: waitingBlocks(reached, entry, program) };
}

/**
 * Prove of a build with known values reused, against the build it was made from: on every route
 * through the program it takes no cycle more, and on at least one route that control can take it
 * takes fewer.
 *
 * Both programs have the same blocks, decisions and exits, so the difference along a route is the
 * sum of the differences on it. Nothing is said about when either program is finished, or about how
 * many turns a wait makes. Therefore the faster place must not be inside something that may be one.
 * @returns One faster place as the evidence, or nothing when the proof does not hold.
 * @example const faster = provedFasterPlace(original.program, image.program, edits);
 */
export function provedFasterPlace(
  before: MachineProgram,
  after: MachineProgram,
  edits: readonly KnownValueEdit[],
): FasterPlace | undefined {
  const old = blocksByName([before.startup, ...before.functions]);
  const now = blocksByName([after.startup, ...after.functions]);
  // A code address that is used as a number is an ordinary value. When it moves, a read that did
  // not change can start to cross a page.
  for (const label of functionOrderObservedLabels(before))
    if (old.get(label)?.origin !== now.get(label)?.origin) return undefined;
  const faster: FasterPlace[] = [];
  const slower = slowerFunctions(before, after, edits, true, faster);
  if (slower.length > 0 || faster.length === 0) return undefined;
  const { reached, waiting } = findWaits(after);
  return faster.find(({ blockLabel, instructionIndex }) => {
    const block = now.get(blockLabel)!;
    return instructionIndex < (reached.get(block)?.to ?? 0) && !waiting.has(block);
  });
}

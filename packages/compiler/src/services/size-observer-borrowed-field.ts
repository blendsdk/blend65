import {
  byteContinuationQuery,
  byteWindowStateMask,
  BYTE_WINDOW_CHANGED,
  machineSuccessors,
} from "../machine/lower-control.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { isTerminalSafetyStop } from "../machine/safety-stop.js";
import { storage } from "./size-observer-complement-field-layout.js";
import type { CpuFacts } from "../target/nmos6510.js";
import type { Body, Item } from "./size-observer-complement-field-layout.js";

/**
 * One borrowed-field read as lowering emits it: the incoming base is staged
 * into a zero-page pointer once, whole pages of the field offset are added to
 * the high byte, and Y selects the remaining byte. Later reads through the
 * same staged pointer, in the same block or a later one, only adjust Y.
 */
export interface BorrowedFieldAccess {
  /** Pointer request the read dereferences. */
  readonly pointer: string;
  /** `LDA base; STA ptr; LDA base+1; [CLC; ADC #pages;] STA ptr+1`, in stream order. */
  readonly stage: readonly Item[];
  /** Whole-page displacement the stage added to the base: `pages * 256`. */
  readonly displacement: number;
  /** Y value selecting the byte within the staged page. */
  readonly y: number;
  /** Y writers this read adds after the previous same-block read through the same stage. */
  readonly select: readonly Item[];
  /**
   * Every occurrence that may observe either staged pointer byte, in stream
   * order; includes this read. Only indirect reads can ever be replaced, so any
   * other consumer keeps the stage.
   */
  readonly reads: readonly Item[];
}

/** A pointer byte of unknown origin: function entry or a write other than a stage store. */
const UNKNOWN = "?";
/** Suffix marking a stage byte whose value crossed a call and is no longer proved. */
const CALLED = "!";
/** Low and high pointer bytes. */
const BYTES = [0, 1] as const;

/** What one occurrence does to the two pointer bytes. */
interface PointerEffect {
  /** Bytes whose current value the occurrence may observe. */
  readonly uses: readonly (0 | 1)[];
  /** Bytes the occurrence certainly overwrites: its own key for a stage store, else unknown. */
  readonly defines: ReadonlyMap<0 | 1, string>;
  /** Bytes the occurrence may overwrite; earlier definitions may survive alongside unknown. */
  readonly possible: readonly (0 | 1)[];
}

const NO_EFFECT: PointerEffect = { uses: [], defines: new Map(), possible: [] };
/** Undecodable access: it may read and may overwrite either byte. */
const OPAQUE: PointerEffect = { uses: [0, 1], defines: new Map(), possible: [0, 1] };
/** Unindexed forms address exactly the byte they name. */
const EXACT_MODES = new Set(["absolute", "zero-page"]);
/** Memory writers whose only effect on a named byte is to replace it. */
const STORES = new Set(["sta", "stx", "sty"]);
/** Read-modify-write forms observe and then replace their byte. */
const RMW = new Set(["inc", "dec", "asl", "lsr", "rol", "ror"]);

/**
 * Classify one occurrence's effect on the two pointer bytes.
 *
 * An unindexed access naming the request is exact. Every other access is
 * decoded at its final address: a decoded write is certain only for an
 * unindexed single-address form and otherwise only possible. An indirect
 * store, even through this pointer, has a target this proof does not bound,
 * so it may overwrite either byte; anything undecodable may read and
 * overwrite both.
 */
function pointerEffect(
  cpu: CpuFacts,
  pair: Body,
  item: Item,
  pointer: string,
  home: number,
): PointerEffect {
  const operand = item.source.operand,
    opcode = item.source.opcode,
    mode = item.instruction.mode;
  if (operand?.kind === "indirect-y" && operand.requestId === pointer)
    return STORES.has(opcode) || RMW.has(opcode)
      ? OPAQUE
      : { uses: [0, 1], defines: new Map(), possible: [] };
  if (operand?.kind === "storage" && operand.requestId === pointer && EXACT_MODES.has(mode)) {
    const byte = operand.offset ?? 0;
    if (byte !== 0 && byte !== 1) return OPAQUE;
    if (opcode === "sta") return { uses: [], defines: new Map([[byte, item.key]]), possible: [] };
    if (STORES.has(opcode)) return { uses: [], defines: new Map([[byte, UNKNOWN]]), possible: [] };
    return RMW.has(opcode)
      ? { uses: [byte], defines: new Map([[byte, UNKNOWN]]), possible: [] }
      : { uses: [byte], defines: new Map(), possible: [] };
  }
  if (opcode === "jsr") return NO_EFFECT;
  if (["implied", "accumulator", "immediate"].includes(mode)) return NO_EFFECT;
  const accesses = instructionAccessEnvelope({
    cpu,
    instruction: item.instruction,
    pc:
      item.block.origin! +
      item.block.instructions
        .slice(0, item.index)
        .reduce((sum, instruction) => sum + instruction.cost.bytes, 0),
    labels: pair.view.labels,
  });
  if (accesses === null) return OPAQUE;
  const uses = new Set<0 | 1>(),
    defines = new Map<0 | 1, string>(),
    possible = new Set<0 | 1>();
  for (const access of accesses)
    for (const byte of BYTES) {
      const address = home + byte;
      if (!access.ranges.some((range) => range.start <= address && range.end >= address)) continue;
      // A discarded dummy read of this RAM pointer observes nothing.
      if (access.kind === "read") {
        if (access.role !== "dummy") uses.add(byte);
      } else if (
        EXACT_MODES.has(mode) &&
        access.ranges.every((range) => range.start === address && range.end === address)
      )
        defines.set(byte, UNKNOWN);
      else possible.add(byte);
    }
  return { uses: [...uses], defines, possible: [...possible] };
}

/** Per-byte sets of definitions that may be live. */
type State = readonly [ReadonlySet<string>, ReadonlySet<string>];

/** Apply one occurrence to the per-byte definition sets. */
function transfer(state: State, item: Item, effect: PointerEffect): State {
  if (item.source.opcode === "jsr") {
    const mark = (values: ReadonlySet<string>) =>
      new Set([...values].map((value) => (value.endsWith(CALLED) ? value : value + CALLED)));
    return [mark(state[0]), mark(state[1])];
  }
  const next = (byte: 0 | 1) =>
    effect.defines.has(byte)
      ? new Set([effect.defines.get(byte)!])
      : effect.possible.includes(byte)
        ? new Set([...state[byte], UNKNOWN])
        : state[byte];
  return [next(0), next(1)];
}

/**
 * For every occurrence that uses a pointer byte, find which definitions of
 * each byte may reach it. A stage byte that crossed a call carries the
 * `CALLED` mark: it still reaches the use, but its value is no longer proved.
 */
function reachingStages(
  cpu: CpuFacts,
  pair: Body,
  pointer: string,
  home: number,
): ReadonlyMap<Item, { readonly state: State; readonly uses: readonly (0 | 1)[] }> {
  const blocks = pair.actual.blocks;
  const items = new Map(
    blocks.map((block) => [block.label, pair.items.filter((item) => item.block === block)]),
  );
  const effects = new Map(
    pair.items.map((item) => [item, pointerEffect(cpu, pair, item, pointer, home)] as const),
  );
  const entries = new Map<string, [Set<string>, Set<string>]>(
    blocks.map((block) => [block.label, [new Set(), new Set()]]),
  );
  entries.get(blocks[0]!.label)!.forEach((byte) => byte.add(UNKNOWN));
  const pending = blocks.map((block) => block.label);
  while (pending.length > 0) {
    const label = pending.pop()!;
    const block = blocks.find((candidate) => candidate.label === label)!;
    let state: State = entries.get(label)!;
    for (const item of items.get(label)!) state = transfer(state, item, effects.get(item)!);
    for (const next of machineSuccessors(block)) {
      const entry = entries.get(next);
      if (entry === undefined) continue;
      const size = entry[0].size + entry[1].size;
      BYTES.forEach((byte) => state[byte].forEach((value) => entry[byte].add(value)));
      if (entry[0].size + entry[1].size !== size) pending.push(next);
    }
  }
  const reaching = new Map<Item, { state: State; uses: readonly (0 | 1)[] }>();
  for (const block of blocks) {
    let state: State = entries.get(block.label)!;
    for (const item of items.get(block.label)!) {
      const effect = effects.get(item)!;
      if (effect.uses.length > 0) reaching.set(item, { state, uses: effect.uses });
      state = transfer(state, item, effect);
    }
  }
  return reaching;
}

/** Match the exact staging that ends at `end` and return its occurrences and page count. */
function matchStage(
  items: readonly Item[],
  end: number,
  base: string,
  pointer: string,
): { readonly stage: readonly Item[]; readonly pages: number } | null {
  const copied = items.slice(end - 3, end + 1);
  if (
    copied.length === 4 &&
    storage(copied[0], "lda", base) &&
    storage(copied[1], "sta", pointer) &&
    storage(copied[2], "lda", base, 1) &&
    storage(copied[3], "sta", pointer, 1) &&
    unindexed(copied)
  )
    return { stage: copied, pages: 0 };
  const paged = items.slice(end - 5, end + 1);
  const add = paged[4]?.source.operand;
  if (
    paged.length === 6 &&
    storage(paged[0], "lda", base) &&
    storage(paged[1], "sta", pointer) &&
    storage(paged[2], "lda", base, 1) &&
    paged[3]?.source.opcode === "clc" &&
    paged[4]?.source.opcode === "adc" &&
    paged[4].source.mode === "immediate" &&
    add?.kind === "immediate" &&
    add.value >= 1 &&
    storage(paged[5], "sta", pointer, 1) &&
    unindexed(paged)
  )
    return { stage: paged, pages: add.value };
  return null;
}

/** Whether every storage byte of a stage is addressed directly, never through an index. */
const unindexed = (stage: readonly Item[]) =>
  stage.every(
    (item) =>
      item.source.operand?.kind !== "storage" ||
      ["absolute", "zero-page"].includes(item.instruction.mode),
  );

/** The Y value after one source instruction, or null once it is not a known byte. */
function stepY(item: Item, before: number | null): number | null {
  const { source } = item;
  if (
    source.opcode === "ldy" &&
    source.mode === "immediate" &&
    source.operand?.kind === "immediate"
  )
    return source.operand.value & 255;
  if (source.opcode === "iny" && source.mode === "implied")
    return before === null ? null : (before + 1) & 255;
  if (source.opcode === "dey" && source.mode === "implied")
    return before === null ? null : (before - 1) & 255;
  return source.opcode === "jsr" || source.defines.registers.includes("y") ? null : before;
}

const entryYs = new WeakMap<Body, ReadonlyMap<string, number | null>>();

/**
 * The Y value on entry to each block of the bound function, proved here rather
 * than taken from any optimizer: known only when every predecessor in the
 * function leaves the same byte. The function's first block, a block with no
 * predecessor, and a block that any routine can reach other than through this
 * function's own branches (a jump from elsewhere, or any operand that resolves to
 * its address) can be entered with any Y.
 */
function blockEntryY(pair: Body): ReadonlyMap<string, number | null> {
  const known = entryYs.get(pair);
  if (known !== undefined) return known;
  const blocks = pair.actual.blocks;
  const labels = new Set(blocks.map(({ label }) => label));
  const program = pair.view.shared.layout.program;
  // Every block that starts at an address something else can name or reach.
  // Operands are resolved to final addresses, so `f+offset`, a numeric address
  // and every alias of the same address are all seen, not just a block's label.
  const atAddress = new Map<number, string[]>();
  for (const block of blocks)
    if (block.origin !== undefined)
      atAddress.set(block.origin, [...(atAddress.get(block.origin) ?? []), block.label]);
  const reachedFromOutside = new Set<string>();
  const mark = (address: number | undefined) => {
    for (const label of address === undefined ? [] : (atAddress.get(address) ?? []))
      reachedFromOutside.add(label);
  };
  for (const fn of [program.startup, ...program.functions]) {
    for (const block of fn.blocks) {
      if (fn.id !== pair.actual.id)
        for (const target of machineSuccessors(block)) mark(pair.view.labels.get(target));
      for (const { operand } of block.instructions) {
        if (operand?.kind === "label") {
          const base = pair.view.labels.get(operand.label);
          mark(base === undefined ? undefined : base + (operand.offset ?? 0));
        } else if (operand?.kind === "absolute") mark(operand.value);
      }
    }
  }
  const predecessors = new Map<string, string[]>();
  for (const block of blocks)
    for (const target of machineSuccessors(block))
      if (labels.has(target))
        predecessors.set(target, [...(predecessors.get(target) ?? []), block.label]);
  const itemsOf = new Map(
    blocks.map(
      (block) => [block.label, pair.items.filter((item) => item.block === block)] as const,
    ),
  );
  const entry = new Map<string, number | null>();
  const exit = new Map<string, number | null>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [index, block] of blocks.entries()) {
      const incoming = predecessors.get(block.label) ?? [];
      let value: number | null | undefined;
      if (index === 0 || incoming.length === 0 || reachedFromOutside.has(block.label)) value = null;
      else
        for (const label of incoming) {
          if (!exit.has(label)) continue;
          const from = exit.get(label)!;
          value = value === undefined ? from : value === from ? value : null;
        }
      // An entry only ever moves from a known byte to unknown, so this settles.
      if (value === undefined || entry.get(block.label) === null) continue;
      if (entry.has(block.label) && entry.get(block.label) === value) continue;
      entry.set(block.label, value);
      exit.set(
        block.label,
        itemsOf.get(block.label)!.reduce((y, item) => stepY(item, y), value),
      );
      changed = true;
    }
  }
  entryYs.set(pair, entry);
  return entry;
}

/**
 * Resolve the Y value reaching `at` from an `LDY #k` followed only by `INY`/`DEY`
 * in the same block, or, when the block selects nothing before the read, from
 * the Y proved on entry to the block. Any other Y definition or a call before
 * the read leaves Y unproved. Only the block's own writers are reported.
 */
function selectedY(
  pair: Body,
  items: readonly Item[],
  at: number,
): { readonly value: number; readonly writers: readonly Item[] } | null {
  let delta = 0;
  const writers: Item[] = [];
  for (let index = at - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.source.opcode === "jsr") return null;
    if (!item.source.defines.registers.includes("y")) continue;
    writers.unshift(item);
    if (item.source.opcode === "iny" && item.source.mode === "implied") delta += 1;
    else if (item.source.opcode === "dey" && item.source.mode === "implied") delta -= 1;
    else {
      const operand = item.source.operand;
      if (
        item.source.opcode !== "ldy" ||
        item.source.mode !== "immediate" ||
        operand?.kind !== "immediate"
      )
        return null;
      return { value: (operand.value + delta) & 255, writers };
    }
  }
  const label = items[0]?.block.label;
  const entry = label === undefined ? null : (blockEntryY(pair).get(label) ?? null);
  return entry === null ? null : { value: (entry + delta) & 255, writers };
}

/**
 * Prove that one indirect read loads byte `offset` of the object whose address is
 * held in `base`, and report what removing it would also have to account for.
 *
 * Exactly one stage, with no call after it, must define both pointer bytes on
 * every path to the read; Y must be selected in the read's own block or proved on
 * entry to it. `reads`
 * lists every consumer either staged byte may reach, including through a call,
 * so a caller removing the stage can require all of them to be replaced.
 * @param cpu Selected processor, used to decode possible pointer aliases.
 * @param pair Bound instruction stream of one construction.
 * @param read The indirect `LDA (ptr),Y` occurrence.
 * @param base Request identity holding the borrowed object's address.
 * @param offset Byte offset of the field within that object.
 * @returns The matched access, or null when any part of the shape is unproved.
 * @example const access = borrowedFieldAccess(cpu, before, load, parameter.id, 4);
 */
export function borrowedFieldAccess(
  cpu: CpuFacts,
  pair: Body,
  read: Item,
  base: string,
  offset: number,
): BorrowedFieldAccess | null {
  const operand = read.source.operand;
  if (
    read.source.mode !== "indirect-indexed-y" ||
    operand?.kind !== "indirect-y" ||
    (operand.offset ?? 0) !== 0
  )
    return null;
  const pointer = operand.requestId,
    home = pair.view.homes.get(pointer);
  if (home === undefined || home.bytes !== 2) return null;
  const reaching = reachingStages(cpu, pair, pointer, home.address);
  const at = reaching.get(read)?.state;
  const low = [...(at?.[0] ?? [])],
    high = [...(at?.[1] ?? [])];
  const end = pair.items.find((item) => item.key === high[0]);
  if (low.length !== 1 || high.length !== 1 || end === undefined) return null;
  const stageItems = pair.items.filter((item) => item.block === end.block);
  const staged = matchStage(stageItems, stageItems.indexOf(end), base, pointer);
  if (staged === null || staged.stage[1]!.key !== low[0]) return null;
  const items = pair.items.filter((item) => item.block === read.block);
  const position = items.indexOf(read);
  const y = selectedY(pair, items, position);
  if (y === null || staged.pages * 256 + y.value !== offset) return null;
  const defines = [staged.stage[1]!.key, end.key] as const;
  const reads: Item[] = [];
  for (const [item, { state, uses }] of reaching)
    if (
      uses.some((byte) => state[byte].has(defines[byte]) || state[byte].has(defines[byte] + CALLED))
    )
      reads.push(item);
  // With Y inherited from the block's entry, everything before the read is in the window.
  const first = y.writers[0];
  const window = items.slice(first === undefined ? 0 : items.indexOf(first) + 1, position);
  const selected = BYTE_WINDOW_CHANGED.y | BYTE_WINDOW_CHANGED.n | BYTE_WINDOW_CHANGED.z;
  if (
    window.some(
      (item) =>
        !y.writers.includes(item) &&
        !reads.includes(item) &&
        (byteWindowStateMask(item.source.uses) & selected) !== 0,
    )
  )
    return null;
  const previous = items
    .slice(0, position)
    .filter((item) => reads.includes(item))
    .at(-1);
  const after = previous === undefined ? -1 : items.indexOf(previous);
  return {
    pointer,
    stage: staged.stage,
    displacement: staged.pages * 256,
    y: y.value,
    select: y.writers.filter((item) => items.indexOf(item) > after),
    reads: pair.items.filter((item) => reads.includes(item)),
  };
}

/**
 * Query whether a state difference introduced at one occurrence is never observed.
 * A generated terminal halt has no register consumer or ordinary return ABI.
 * @param pair Bound instruction stream of one construction.
 * @returns `(block, start, changed) => safe`, sharing one memo across queries.
 * @example observerContinuation(before)(item.block.label, item.index + 1, changed)
 */
export function observerContinuation(pair: Body) {
  const blocks = new Map(
    pair.actual.blocks.map((block) => [
      block.label,
      isTerminalSafetyStop(pair.blocks, block)
        ? { ...block, terminator: { kind: "return" as const } }
        : block,
    ]),
  );
  return byteContinuationQuery(blocks);
}

/**
 * Prove that removing each borrowed-field stage leaves nothing depending on it:
 * every consumer either staged byte may reach is a replaced read, and the
 * accumulator and flags the stage left behind are redefined before anything
 * observes them.
 * @param pair Original bound function the stages were removed from.
 * @param stages Matched accesses whose staging was removed; repeats are harmless.
 * @param replacements Every original-to-selected replacement in that function.
 * @returns Whether all stages are fully discharged.
 * @example stagesClosed(before, [entry, ...changes.stages], replacements)
 */
export function stagesClosed(
  pair: Body,
  stages: readonly BorrowedFieldAccess[],
  replacements: ReadonlyMap<string, string>,
): boolean {
  const safe = observerContinuation(pair);
  return stages.every((access) => {
    const end = access.stage.at(-1)!;
    const changed = access.stage.reduce(
      (mask, item) => mask | byteWindowStateMask(item.source.defines),
      0,
    );
    return (
      access.reads.every(
        (read) =>
          read.source.opcode === "lda" &&
          read.source.mode === "indirect-indexed-y" &&
          replacements.has(read.key),
      ) && safe(end.block.label, end.index + 1, changed)
    );
  });
}

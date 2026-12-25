import type { SourceSpan } from "../project/types.js";
import type { ConstantFillLoop } from "../semantic/constant-fill-loops.js";
import type { SemanticBlock, SemanticFunction } from "../semantic/operations.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { machineCost, machineInstruction, machineState, typeBytes } from "./lower-control.js";
import { loweredPlace, requestStorage } from "./lower-state.js";
import type { FunctionLoweringState } from "./lower-state.js";
import type { FixedLoopRuntime, MachineBlock, MachineInstruction } from "./machine-types.js";

/** One fill this function's lowering will emit, with everything its blocks need. */
export interface SelectedConstantFill {
  readonly fill: ConstantFillLoop;
  readonly form: FillForm;
  readonly target: FillTarget;
  /** Request id of the zero-page pointer, for the page form only. */
  readonly pointer: string | undefined;
}

/**
 * Decide, loop by loop, which recognized fills this function lowers as
 * fills. A loop keeps its ordinary lowering when its array does not lower to
 * a fixed label here, when it sits inside a loop whose counter the fixed-loop
 * selection holds in Y (every form counts in Y; an X counter only rules out
 * the page form), or when the function carries register-held loop state of
 * its own. Whether a store's discarded read stays clear of the I/O pages is
 * proved on the final layout.
 * @param fills Recognized fills of the whole program.
 * @param sourceFunction The function being lowered.
 * @param blocks The blocks being lowered, which must be its own.
 * @param state Lowering state of the function.
 * @param fixedLoops Its fixed-loop selection.
 * @param heldState Whether this function holds loop state in registers across blocks.
 * @returns The fills to emit, in source order.
 */
export function selectConstantFills(
  fills: readonly ConstantFillLoop[],
  sourceFunction: SemanticFunction | undefined,
  blocks: readonly SemanticBlock[],
  state: FunctionLoweringState,
  fixedLoops: FixedLoopRuntime,
  heldState: boolean,
): readonly SelectedConstantFill[] {
  if (sourceFunction === undefined || heldState || blocks !== sourceFunction.blocks) return [];
  return fills.flatMap((fill): SelectedConstantFill[] => {
    const { loop, store } = fill;
    // An enclosing loop whose counter the fixed-loop selection holds in a
    // register keeps it there across the fill: X rules out the page form,
    // which counts pages in X, and Y rules out every form.
    const held = fixedLoops.counterFacts
      .filter((outer) => outer.members.has(loop.header.id) || outer.members.has(loop.preheader.id))
      .map((outer) => fixedLoops.registers.get(outer));
    if (
      loop.function !== sourceFunction ||
      held.includes("y") ||
      store.place.rootType === undefined
    )
      return [];
    const pagesAllowed = !held.includes("x");
    const root = loweredPlace(
      Object.freeze({
        root: store.place.root,
        rootType: store.place.rootType,
        path: Object.freeze([]),
      }),
      typeBytes(store.place.rootType),
      false,
      state,
    );
    if (root.kind !== "label" || root.zeroPage === true) return [];
    const target = { label: root.label, offset: fill.firstByte };
    const form = chooseFillForm(fill.byteCount, fill.value, pagesAllowed);
    const pointer =
      form.kind === "pages"
        ? requestStorage(
            state,
            "aggregate-address",
            "pointer",
            2,
            "zero-page-required",
            store.span,
            "Page-safe packed aggregate address",
          ).id
        : undefined;
    return [{ fill, form, target, pointer }];
  });
}

/**
 * Stores of one index register sweep, in address order. Each run starts its
 * index where the previous one wrapped to zero, so only the first run loads it.
 */
interface FillRun {
  /** Offset, from the first filled byte, that index zero of this run addresses. */
  readonly operandOffset: number;
  /** Bytes the run stores. */
  readonly count: number;
}

/** One way to lower a fill, with its exact code size and cycles. */
export type FillForm =
  | {
      /**
       * `STA base,Y; INY; BNE` per run. A first run shorter than a page starts
       * Y below zero's wrap point against a lowered operand, so every later run
       * covers a whole page with no reload.
       */
      readonly kind: "runs";
      readonly firstIndex: number;
      readonly runs: readonly FillRun[];
      /** Load the value with `TYA` because the first index already equals it. */
      readonly valueFromIndex: boolean;
      readonly bytes: number;
      readonly cycles: number;
    }
  | {
      /**
       * `STA (p),Y; INY; BNE` per page, `INC p+1` between pages and X counting
       * pages. The pointer starts `bias` below the first byte and Y at `bias`,
       * so the first pass stores the partial page and the rest whole pages.
       */
      readonly kind: "pages";
      readonly bias: number;
      readonly pages: number;
      readonly bytes: number;
      readonly cycles: number;
    }
  | {
      /** A loop that runs no trips stores nothing and needs no code. */
      readonly kind: "empty";
      readonly bytes: 0;
      readonly cycles: 0;
    };

/** NMOS costs used to price the forms; a taken branch is assumed not to cross a page. */
const STORE_INDEXED = 5;
const STORE_INDIRECT = 6;
const STEP = 2;
const TAKEN = 3;
const NOT_TAKEN = 2;
const IMMEDIATE = 2;
const ZERO_PAGE_STORE = 3;
const ZERO_PAGE_INCREMENT = 5;

/** Cycles of one counted sweep of `count` stores of `store` cycles each. */
function sweepCycles(count: number, store: number): number {
  return count * (store + STEP) + (count - 1) * TAKEN + NOT_TAKEN;
}

/**
 * The run form. A partial first run starts Y below its wrap point against an
 * operand lowered by the same amount, then whole pages follow, so every run
 * ends when Y wraps to zero.
 */
function runsForm(byteCount: number, value: number): FillForm {
  const partial = byteCount % 256;
  const runs: FillRun[] = [];
  let next = 0;
  const firstIndex = partial === 0 ? 0 : 256 - partial;
  if (partial !== 0) {
    runs.push({ operandOffset: -firstIndex, count: partial });
    next = partial;
  }
  for (; next < byteCount; next += 256) runs.push({ operandOffset: next, count: 256 });
  const valueFromIndex = firstIndex === value;
  // LDY #first, LDA #v (or TYA), then STA abs,Y; INY; BNE per run.
  const setupBytes = (valueFromIndex ? 1 : 2) + 2;
  const setupCycles = 2 + IMMEDIATE;
  return {
    kind: "runs",
    firstIndex,
    runs,
    valueFromIndex,
    bytes: setupBytes + 6 * runs.length,
    cycles:
      setupCycles + runs.reduce((total, run) => total + sweepCycles(run.count, STORE_INDEXED), 0),
  };
}

/**
 * The page form, for fills of more than one page. The pointer starts below
 * the first byte so the first pass stores the partial page and every later
 * pass a whole page.
 */
function pagesForm(byteCount: number): FillForm {
  const bias = (256 - (byteCount % 256)) % 256;
  const pages = Math.ceil(byteCount / 256);
  const firstPass = 256 - bias;
  // Pointer setup (8), LDA #v, LDX #pages, LDY #bias, the page loop (5) and the page step (5).
  const bytes = 8 + 2 + 2 + 2 + 5 + 5;
  const passes =
    sweepCycles(firstPass, STORE_INDIRECT) + (pages - 1) * sweepCycles(256, STORE_INDIRECT);
  const steps = pages * (ZERO_PAGE_INCREMENT + STEP) + (pages - 1) * TAKEN + NOT_TAKEN;
  // Two address-byte loads and the value, page and index loads, plus the two pointer stores.
  const setup = 5 * IMMEDIATE + 2 * ZERO_PAGE_STORE;
  return { kind: "pages", bias, pages, bytes, cycles: setup + passes + steps };
}

/**
 * Choose how to lower one fill: the fewest bytes, then the fewest cycles.
 * Every optimization mode uses this one order, so `speed` also takes the
 * smallest form even where a larger one runs faster (one run per page instead
 * of the page loop, for example). Every form is far faster than the loop it
 * replaces. Every form stores strictly upward.
 * @param byteCount Bytes to fill.
 * @param value Byte stored into each of them.
 * @param pagesAllowed Whether the page form may be used (it needs a pointer).
 * @returns The cheapest form.
 * @example chooseFillForm(256, 7, true) // one run: LDY #0; LDA #7; STA t,Y; INY; BNE
 */
export function chooseFillForm(byteCount: number, value: number, pagesAllowed: boolean): FillForm {
  if (byteCount === 0) return { kind: "empty", bytes: 0, cycles: 0 };
  const forms = [runsForm(byteCount, value)];
  if (pagesAllowed && byteCount > 256 && Math.ceil(byteCount / 256) <= 255)
    forms.push(pagesForm(byteCount));
  return forms.sort((left, right) => left.bytes - right.bytes || left.cycles - right.cycles)[0]!;
}

/** Registers and the zero flag as a fill sees them; undefined means unknown. */
export interface FillState {
  readonly a: number | undefined;
  readonly x: number | undefined;
  readonly y: number | undefined;
  readonly zero: boolean | undefined;
}

/** Nothing known about the machine. */
export const UNKNOWN_FILL_STATE: FillState = Object.freeze({
  a: undefined,
  x: undefined,
  y: undefined,
  zero: undefined,
});

/**
 * What a form leaves for the code after it: A holds the value and Y has
 * wrapped to zero (the page form also counts X down to zero). A loop that
 * runs no trips leaves nothing known.
 * @param form Chosen form.
 * @param value Byte the fill stores.
 * @returns The registers the next fill may rely on.
 */
export function fillExit(form: FillForm, value: number): FillState {
  if (form.kind === "empty") return UNKNOWN_FILL_STATE;
  return Object.freeze({ ...UNKNOWN_FILL_STATE, a: value, y: 0 });
}

/** A fill already emitted in the function being lowered. */
export interface EmittedFill {
  readonly fill: ConstantFillLoop;
  /** Number of blocks the function had right after the fill's blocks. */
  readonly end: number;
  /** Registers it leaves known. */
  readonly exit: FillState;
}

/**
 * Follow control from `from` through blocks that run nothing and pass straight
 * on, until `stop` accepts a label. Branch layout may drop such a block from
 * an edge or insert one into it, so this is how one piece of code "leads
 * directly into" another.
 * @param blocks Blocks by label.
 * @param from Label control goes to.
 * @param stop Whether control has arrived.
 * @returns The empty blocks passed and the label arrived at, or undefined when code runs first.
 * @example passesThrough(blocks, exit, (label) => label === next) // { passed: [exit], end: next }
 */
export function passesThrough(
  blocks: ReadonlyMap<string, MachineBlock>,
  from: string,
  stop: (label: string) => boolean,
): { readonly passed: readonly string[]; readonly end: string } | undefined {
  const passed: string[] = [];
  let label = from;
  for (let hops = 0; hops <= blocks.size; hops += 1) {
    if (stop(label)) return { passed, end: label };
    const block = blocks.get(label);
    if (
      block === undefined ||
      block.instructions.length > 0 ||
      (block.terminator.kind !== "fallthrough" && block.terminator.kind !== "jump")
    )
      return undefined;
    passed.push(label);
    label = block.terminator.target;
  }
  return undefined;
}

/**
 * Whether `next` runs right after `previous` with nothing in between: the
 * earlier loop's exit is the later loop's preheader, reached only from the
 * earlier header, and the blocks emitted since the earlier fill lead
 * directly into the later loop's header.
 * @param previous The fill emitted last.
 * @param next The fill about to be emitted.
 * @param predecessors Source predecessor edges of the function.
 * @param emitted Blocks emitted so far.
 * @returns Whether the later fill may rely on the earlier fill's exit registers.
 */
export function followsDirectly(
  previous: EmittedFill,
  next: ConstantFillLoop,
  predecessors: ReadonlyMap<string, readonly string[]>,
  emitted: readonly MachineBlock[],
): boolean {
  const between = emitted.slice(previous.end);
  const entering = predecessors.get(next.loop.preheader.id) ?? [];
  const header = next.loop.header.id;
  const path = passesThrough(
    new Map(between.map((block) => [block.label, block] as const)),
    between[0]?.label ?? header,
    (label) => label === header,
  );
  return (
    previous.fill.loop.function === next.loop.function &&
    previous.fill.loop.exit === next.loop.preheader &&
    entering.length === 1 &&
    entering[0] === previous.fill.loop.header.id &&
    path?.passed.length === between.length
  );
}

/** Where the filled bytes are: the array's label, plus the first filled byte's offset. */
export interface FillTarget {
  readonly label: string;
  readonly offset: number;
}

/**
 * Emit one fill's blocks. The first block takes `label`, the last falls
 * through to `exit`. A, X and Y and the flags are left changed; the caller
 * guarantees none of them is live across the fill.
 * @param fill The recognized loop.
 * @param form Its chosen form.
 * @param target Filled bytes.
 * @param pointer Request id of the function's zero-page pointer, for the page form.
 * @param label Label of the first block, the loop header's.
 * @param exit Label the fill continues to, the loop's exit.
 * @param cpu Selected processor.
 * @param entry Registers a directly preceding fill left known; their loads are left out.
 * @returns The fill's blocks in order.
 */
export function lowerConstantFill(
  fill: ConstantFillLoop,
  form: FillForm,
  target: FillTarget,
  pointer: string | undefined,
  label: string,
  exit: string,
  cpu: CpuFacts,
  entry: FillState = UNKNOWN_FILL_STATE,
): readonly MachineBlock[] {
  const setupSource: SourceSpan = fill.loop.initialization.span;
  const storeSource: SourceSpan = fill.store.span;
  const stepSource: SourceSpan = fill.loop.updateStore.span;
  const immediate = (opcode: string, value: number, source: SourceSpan) =>
    machineInstruction(
      cpu,
      opcode,
      "immediate",
      Object.freeze({ kind: "immediate", value }),
      [],
      source,
    );
  const implied = (opcode: string, source: SourceSpan) =>
    machineInstruction(cpu, opcode, "implied", null, [], source);
  const block = (
    name: string,
    instructions: readonly MachineInstruction[],
    next: string,
    repeat?: string,
  ): MachineBlock =>
    Object.freeze({
      label: name,
      instructions: Object.freeze(instructions),
      terminator:
        repeat === undefined
          ? Object.freeze({ kind: "fallthrough" as const, target: next })
          : Object.freeze({
              kind: "branch" as const,
              opcode: "bne",
              target: repeat,
              fallthrough: next,
              uses: machineState([], ["z"]),
              cost: machineCost(cpu, "bne", "relative"),
            }),
    });
  if (form.kind === "empty") return [block(label, [], exit)];
  if (form.kind === "runs") {
    const setup: MachineInstruction[] = [];
    if (entry.y !== form.firstIndex) setup.push(immediate("ldy", form.firstIndex, setupSource));
    if (entry.a !== fill.value)
      setup.push(
        form.valueFromIndex
          ? implied("tya", setupSource)
          : immediate("lda", fill.value, setupSource),
      );
    const blocks = [block(label, setup, `${label}.fill.0`)];
    form.runs.forEach((run, index) => {
      const name = `${label}.fill.${index}`;
      const next = index + 1 < form.runs.length ? `${label}.fill.${index + 1}` : exit;
      blocks.push(
        block(
          name,
          [
            machineInstruction(
              cpu,
              "sta",
              "absolute-y",
              Object.freeze({
                kind: "label",
                label: target.label,
                offset: target.offset + run.operandOffset,
              }),
              [],
              storeSource,
            ),
            implied("iny", stepSource),
          ],
          next,
          name,
        ),
      );
    });
    return blocks;
  }
  if (pointer === undefined) throw new Error("The page form needs a pointer request");
  const start = target.offset - form.bias;
  const address = (addressByte: "low" | "high") =>
    machineInstruction(
      cpu,
      "lda",
      "immediate",
      Object.freeze({ kind: "label", label: target.label, offset: start, addressByte }),
      [],
      setupSource,
    );
  const home = (offset: number) =>
    Object.freeze({ kind: "storage" as const, requestId: pointer, offset });
  const setup = [
    address("low"),
    machineInstruction(cpu, "sta", "storage", home(0), [], setupSource),
    address("high"),
    machineInstruction(cpu, "sta", "storage", home(1), [], setupSource),
    immediate("lda", fill.value, setupSource),
    immediate("ldx", form.pages, setupSource),
    ...(entry.y === form.bias ? [] : [immediate("ldy", form.bias, setupSource)]),
  ];
  const page = `${label}.fill.page`;
  const advance = `${label}.fill.advance`;
  return [
    block(label, setup, page),
    block(
      page,
      [
        machineInstruction(
          cpu,
          "sta",
          "indirect-indexed-y",
          Object.freeze({ kind: "indirect-y", requestId: pointer, offset: 0 }),
          [],
          storeSource,
        ),
        implied("iny", stepSource),
      ],
      advance,
      page,
    ),
    block(
      advance,
      [
        machineInstruction(cpu, "inc", "storage", home(1), [], stepSource),
        implied("dex", stepSource),
      ],
      exit,
      page,
    ),
  ];
}

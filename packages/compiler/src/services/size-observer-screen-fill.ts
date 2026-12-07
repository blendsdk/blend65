import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { machineSuccessors } from "../machine/lower-control.js";
import type { MachineBlock, MachineInstruction } from "../machine/machine-types.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { validFixedLoopFacts } from "../semantic/aggregate-place-proof.js";
import type { MemoryWriteOperation, SemanticBlock } from "../semantic/operations.js";
import { orderedScreenFills } from "../semantic/ordered-raw-writes.js";
import type { OrderedScreenFill } from "../semantic/ordered-raw-writes.js";
import { failure } from "./size-observer-raw-layout.js";
import type { ResidualFailure } from "./size-observer-raw-layout.js";
import type { FinalObserverInput } from "./size-observers.js";

/** Source obligations discharged by the independently decoded page chain. */
export interface ScreenFillProof {
  /** Header and body whose ordinary control edges have been replaced. */
  readonly blocks: ReadonlySet<SemanticBlock>;
  /** The paired writes, kept separate from all ordinary raw templates. */
  readonly writes: ReadonlySet<MemoryWriteOperation>;
}

/** The selected opcode and byte immediate must agree with the source value. */
function immediate(instruction: MachineInstruction | undefined, opcode: string, value: number) {
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value
  );
}

/** Follow physical empty transfers introduced by fallthrough and branch placement. */
function reachesLabel(
  from: string,
  to: string,
  blocks: ReadonlyMap<string, MachineBlock>,
): boolean {
  const visited = new Set<string>();
  while (from !== to && !visited.has(from)) {
    visited.add(from);
    const block = blocks.get(from);
    const edge = block?.terminator;
    if (block?.instructions.length !== 0 || (edge?.kind !== "jump" && edge?.kind !== "fallthrough"))
      return false;
    from = edge.target;
  }
  return from === to;
}

/**
 * Validate the actual final page bodies against the source count and pair.
 * The original layout still goes through ordinary raw induction. In the new
 * layout no source counter home supplies the index: the selected chain owns
 * X from its initialization through every full-page wrap and the tail exit.
 */
export function validateScreenFills(
  input: FinalObserverInput,
  fills: readonly OrderedScreenFill[],
  covered: Set<MachineInstruction>,
): ScreenFillProof | ResidualFailure {
  const blocks = new Set<SemanticBlock>();
  const writes = new Set<MemoryWriteOperation>();
  const cpu = input.checked.profile.cpu;
  const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
  if (
    fills.length > 0 &&
    (facts?.loopPolicy !== "original" ||
      facts.startupPolicy !== "full" ||
      asynchronousWritersPossible(input.checked.program))
  )
    return failure("rejected", "Screen fill requires full entry and no asynchronous source writer");
  for (const fill of fills) {
    const { loop } = fill;
    const unsupported = (reason: string) => failure("rejected", reason, loop.comparison.span);
    if (
      input.checked.profile.id !== "c64-pal-prg-kernal-6581" ||
      loop.program !== input.checked.program ||
      !validFixedLoopFacts(loop) ||
      blocks.has(loop.header) ||
      blocks.has(loop.body)
    )
      return failure(
        "error",
        "Screen fill has stale or overlapping source evidence",
        loop.comparison.span,
      );
    const expected = orderedScreenFills(input.checked.program, [loop])[0];
    if (
      expected === undefined ||
      expected.cells !== fill.cells ||
      expected.writes.some(
        (write, index) =>
          write.operation !== fill.writes[index]?.operation ||
          write.base !== fill.writes[index]?.base ||
          write.value !== fill.writes[index]?.value,
      )
    )
      return failure(
        "error",
        "Screen fill does not describe the exact ordered source pair",
        loop.comparison.span,
      );
    const functions = input.candidate.shared.layout.program.functions.filter(
      (fn) => fn.sourceFunction === loop.function.id,
    );
    const fn = functions[0];
    if (
      functions.length !== 1 ||
      fn?.executionContext?.domain !== "main" ||
      fn.executionContext.activationRoot !== undefined
    )
      return unsupported("Screen fill requires one mainline construction");
    const actual = new Map(fn.blocks.map((block) => [block.label, block] as const));
    const source = new Map(fn.observerBlocks ?? []);
    const header = source.get(loop.header);
    const setup = header?.length === 1 ? actual.get(header[0]!) : undefined;
    const preheader = source.get(loop.preheader)?.at(-1);
    const entry = preheader === undefined ? undefined : actual.get(preheader)?.terminator;
    const pages = source.get(loop.body) ?? [];
    const exit = source.get(loop.exit)?.[0];
    if (
      setup?.instructions.length !== 1 ||
      !immediate(setup.instructions[0], "ldx", 0) ||
      (setup.terminator.kind !== "jump" && setup.terminator.kind !== "fallthrough") ||
      (entry?.kind !== "jump" && entry?.kind !== "fallthrough") ||
      !reachesLabel(entry.target, setup.label, actual) ||
      pages.length < Math.ceil(fill.cells / 256) ||
      exit === undefined
    )
      return unsupported("Screen fill has no exact index entry and ordered pages");
    // Branch layout may insert empty jumps for a nonadjacent exit. All work
    // blocks must still belong to this body and be visited in source order.
    const work = pages
      .map((label) => actual.get(label))
      .filter((block): block is MachineBlock => (block?.instructions.length ?? 0) > 0);
    if (
      work.length !== Math.ceil(fill.cells / 256) ||
      !reachesLabel(setup.terminator.target, work[0]!.label, actual)
    )
      return unsupported("Screen fill does not begin at the first page");
    const bodyLabels = new Set(pages);
    for (const block of fn.blocks) {
      if (block === setup || bodyLabels.has(block.label)) continue;
      if (
        machineSuccessors(block).some((target) =>
          work.some((page) => reachesLabel(target, page.label, actual)),
        )
      )
        return unsupported("Screen fill can be entered without initializing its index");
    }
    for (const [page, block] of work.entries()) {
      const count = Math.min(256, fill.cells - 256 * page);
      const edge = block.terminator;
      const next = work[page + 1]?.label ?? exit;
      const [screenValue, screenStore, colorValue, colorStore, step, limit] = block.instructions;
      if (
        block.origin === undefined ||
        block.instructions.length !== (count === 256 ? 5 : 6) ||
        !immediate(screenValue, "lda", 32) ||
        !immediate(colorValue, "lda", 1) ||
        step?.opcode !== "inx" ||
        step.mode !== "implied" ||
        (count < 256 && !immediate(limit, "cpx", count)) ||
        edge.kind !== "branch" ||
        edge.opcode !== "bne" ||
        edge.target !== block.label ||
        !reachesLabel(edge.fallthrough, next, actual)
      )
        return unsupported("Screen fill has an unproved page transfer or tail limit");
      for (const [store, write, offset] of [
        [screenStore, expected.writes[0], 2],
        [colorStore, expected.writes[1], 7],
      ] as const) {
        const base = write.base + 256 * page;
        if (
          store?.opcode !== "sta" ||
          store.mode !== "absolute-x" ||
          store.operand?.kind !== "absolute" ||
          store.operand.value !== base
        )
          return unsupported("Screen fill changes a page's destination");
        const access = instructionAccessEnvelope({
          cpu,
          instruction: store,
          pc: block.origin + offset,
          index: { start: 0, end: count - 1 },
        });
        const effects = access?.filter(({ role }) => role === "dummy" || role === "data") ?? [];
        if (
          effects.length !== 2 ||
          effects[0]?.kind !== "read" ||
          effects[0].role !== "dummy" ||
          effects[1]?.kind !== "write" ||
          effects[1].role !== "data" ||
          effects.some(
            ({ ranges }) =>
              ranges.length !== 1 ||
              ranges[0]?.start !== base ||
              ranges[0].end !== base + count - 1,
          )
        )
          return unsupported("Screen fill has a different discarded read or effective write");
        covered.add(store);
      }
    }
    blocks.add(loop.header);
    blocks.add(loop.body);
    for (const write of expected.writes) writes.add(write.operation);
  }
  return { blocks, writes };
}

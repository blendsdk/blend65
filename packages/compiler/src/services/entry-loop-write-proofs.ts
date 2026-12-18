import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { plainEntryLabel } from "../machine/call-site-facts.js";
import { placedEdges } from "./entry-cycle-edges.js";
import { directByte, loopRamVisible } from "./entry-loop-state.js";
import { loopBodyDisjoint, placedWriteDisjoint } from "./entry-loop-memory.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { LOOP_INTERRUPT_VECTORS } from "./entry-loop-environment.js";
import { loopBorrows } from "./entry-loop-borrows.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";

/** Conditional object writers plus the placed code which establishes their range guards. */
export interface GuardedLoopWrites {
  /** Actual store instructions, never opcode/operand lookalikes elsewhere in the program. */
  readonly writes: ReadonlyMap<MachineInstruction, LoopWriteRange>;
  /** Headers and bodies which every program writer must leave unchanged. */
  readonly code: readonly LoopWriteRange[];
  /** Caller setup must remain encoded, but its ordinary function entry stays callable. */
  readonly setupCode: readonly LoopWriteRange[];
  /** Incoming pointer slots authenticated separately for each emitted body. */
  readonly borrows: ReadonlyMap<string, ReadonlyMap<number, LoopBorrow>>;
}

/** Read actual control-flow destinations, including the inverse branch of a long transfer. */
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
 * Authenticate object stores in other counted regions without assuming their
 * trip counts. The actual unsigned header bounds every entry to the body, and
 * the body cannot change those counter bytes before forming the pointer.
 * The caller must protect every returned guard/body byte from all writers.
 * Together these are an inductive memory invariant, not a guessed loop bound.
 * @param mapping Proved stable CPU-port pins; unknown banking cannot support banked proof reads.
 */
export function guardedLoopWrites(
  program: MachineProgram,
  blocks: ReadonlyMap<string, MachineBlock>,
  charge: (amount: number) => boolean,
  mapping?: number,
): GuardedLoopWrites | null {
  const writes = new Map<MachineInstruction, LoopWriteRange>();
  const code: LoopWriteRange[] = [];
  const setupCode: LoopWriteRange[] = [];
  const borrows = new Map<string, ReadonlyMap<number, LoopBorrow>>();
  const protectedBodies = new Set<(typeof program.functions)[number]>();
  for (const fn of program.functions) {
    const source = program.cycleLoops?.find(
      (fact) => fact.function.id === fn.sourceFunction,
    )?.program;
    const borrowed =
      source === undefined
        ? new Map<number, LoopBorrow>()
        : loopBorrows(program, fn, source, charge);
    borrows.set(fn.id, borrowed);
    const sourceMapping = fn.cycleBlocks ?? fn.observerBlocks;
    const mapped = new Map(sourceMapping?.map(([source, labels]) => [source.id, labels] as const));
    if (mapped.size !== (sourceMapping?.length ?? 0)) continue;
    const labels = (id: string) => mapped.get(id) ?? [id];
    for (const fact of program.cycleLoops ?? []) {
      if (!charge(1)) return null;
      if (fact.function.id !== fn.sourceFunction) continue;
      const headers = labels(fact.header.id);
      if (headers.length !== 1) continue;
      const header = blocks.get(headers[0]!);
      const end = header?.terminator;
      if (!header || (end?.kind !== "branch" && end?.kind !== "long-branch")) continue;
      const low = directByte(header.instructions[0]);
      const width = fact.type.kind === "scalar" && fact.type.name === "byte" ? 1 : 2;
      const immediate = (i: MachineInstruction | undefined, opcode: string, value: number) =>
        i?.opcode === opcode &&
        i.mode === "immediate" &&
        i.operand?.kind === "immediate" &&
        i.operand.value === value;
      if (
        low === undefined ||
        !loopRamVisible(low, mapping) ||
        !loopRamVisible(low + width - 1, mapping) ||
        header.instructions[0]?.opcode !== "lda" ||
        !immediate(header.instructions[1], "cmp", fact.bound & 255) ||
        header.instructions.length !== (width === 1 ? 2 : 4) ||
        (width === 2 &&
          (header.instructions[2]?.opcode !== "lda" ||
            directByte(header.instructions[2]) !== low + 1 ||
            !immediate(header.instructions[3], "sbc", fact.bound >> 8)))
      )
        continue;
      const endpoint = (start: string | undefined) => {
        let label = start;
        const seen = new Set<string>();
        while (label !== undefined && !seen.has(label)) {
          if (!charge(1)) return undefined;
          seen.add(label);
          const block = blocks.get(label);
          if (!block || block.instructions.length || block.terminator.kind !== "fallthrough") break;
          label = block.terminator.target;
        }
        return label;
      };
      const bodyEntry = endpoint(labels(fact.body.id)[0]);
      const exit = endpoint(labels(fact.exit.id)[0]);
      const edges = placedEdges(header, blocks);
      const success =
        end.opcode === "bcc" ? edges?.[0] : end.opcode === "bcs" ? edges?.[1] : undefined;
      const failure =
        end.opcode === "bcc" ? edges?.[1] : end.opcode === "bcs" ? edges?.[0] : undefined;
      if (!bodyEntry || !exit || success?.target !== bodyEntry || failure?.target !== exit)
        continue;
      const update = new Set(labels(fact.update.id));
      const body = new Set([...fact.members].flatMap(labels).filter((label) => !update.has(label)));
      if (!body.has(bodyEntry)) continue;
      let closed = true;
      for (const owner of [program.startup, ...program.functions]) {
        if (owner.blocks[0] && body.has(owner.blocks[0].label)) closed = false;
        for (const block of owner.blocks) {
          if (!charge(1 + block.instructions.length)) return null;
          if (
            targets(block).some(
              (target) =>
                body.has(target) &&
                !body.has(block.label) &&
                !(block === header && target === bodyEntry),
            )
          )
            closed = false;
        }
      }
      if (!closed) continue;
      const guardedCode: LoopWriteRange[] = [];
      for (const label of new Set([...headers, ...body])) {
        const block = blocks.get(label);
        if (!block || block.origin === undefined) {
          closed = false;
          break;
        }
        const length =
          block.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
          ("cost" in block.terminator ? block.terminator.cost.bytes : 0);
        if (
          !Number.isSafeInteger(block.origin) ||
          block.origin < 0 ||
          !Number.isSafeInteger(length) ||
          length < 0 ||
          block.origin + length > 65536
        ) {
          closed = false;
          break;
        }
        guardedCode.push({ start: block.origin, length });
      }
      if (!closed) continue;
      if (
        !charge(
          [...body].reduce((n, label) => n + (blocks.get(label)?.instructions.length ?? 1), 0) *
            (guardedCode.length + LOOP_INTERRUPT_VECTORS.length + 2),
        )
      )
        return null;
      const candidate = new Map<MachineInstruction, LoopWriteRange>();
      const disjoint = loopBodyDisjoint(
        body,
        blocks,
        program,
        low,
        width,
        fact.bound,
        [...guardedCode, { start: low, length: width }, ...LOOP_INTERRUPT_VECTORS],
        candidate,
        mapping,
        borrowed,
      );
      if (disjoint && candidate.size) {
        for (const [instruction, range] of candidate) writes.set(instruction, range);
        code.push(...guardedCode);
        if (borrowed.size) {
          protectedBodies.add(fn);
          for (const borrow of borrowed.values()) setupCode.push(...borrow.setupCode);
        }
      }
    }
  }
  // The range/guard proof and immutable incoming slots are one memory invariant.
  // A helper reached before the loop can rewrite its caller's incoming slots too.
  if (!charge(program.functions.reduce((count, fn) => count + 1 + fn.blocks.length, 0)))
    return null;
  /** Resolve both direct calls and structured transfers without guessing a numeric destination. */
  const owners = new Map(
    program.functions.flatMap((fn) =>
      [fn.id, ...fn.blocks.map((block) => block.label)].map((label) => [label, fn] as const),
    ),
  );
  for (const root of protectedBodies) {
    const pending = [root];
    const seen = new Set([root]);
    for (let at = 0; at < pending.length; at++) {
      /** Visit each reachable body once, including tail transfers and cyclic malformed graphs. */
      const enqueue = (label: string | undefined) => {
        const owner = label === undefined ? undefined : owners.get(label);
        if (!owner) return false;
        if (!seen.has(owner)) {
          seen.add(owner);
          pending.push(owner);
        }
        return true;
      };
      for (const block of pending[at]!.blocks) {
        if (!charge(1 + block.instructions.length)) return null;
        for (const i of block.instructions) {
          for (const borrow of borrows.get(root.id)!.values())
            if (!charge(1) || !placedWriteDisjoint(i, borrow.home, 2, program, writes)) return null;
          if (i.opcode === "jsr" && !enqueue(plainEntryLabel(i))) return null;
        }
        for (const target of targets(block)) if (!enqueue(target)) return null;
      }
    }
  }
  // Incoming values are only usable after their writers and pointer homes close
  // together. A skipped guard shape must not leak provisional borrow facts.
  const closedBorrows = new Map([...protectedBodies].map((fn) => [fn.id, borrows.get(fn.id)!]));
  return { writes, code, setupCode, borrows: closedBorrows };
}

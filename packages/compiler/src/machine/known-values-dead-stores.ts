import { machineSuccessors } from "./lower-control.js";
import { READ_OPCODES } from "./nmos6510-access.js";
import type { KnownValueEdit, KnownValueMemory } from "./known-values.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";

const STORES = new Set(["sta", "stx", "sty"]);
const RMW = new Set(["inc", "dec", "asl", "lsr", "rol", "ror"]);
const direct = (i: MachineInstruction) =>
  ["absolute", "zero-page"].includes(i.mode) && i.operand?.kind === "absolute"
    ? i.operand.value
    : undefined;

/** Search every continuation until an overwrite or the owning temporary's lifetime ends. */
function unread(fn: MachineFunction, block: MachineBlock, index: number, byte: number): boolean {
  const blocks = new Map(fn.blocks.map((b) => [b.label, b]));
  const pending = [{ block, index }];
  const seen = new Set<string>();
  while (pending.length !== 0) {
    const point = pending.pop()!;
    const key = `${point.block.label}:${point.index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let overwritten = false;
    for (const i of point.block.instructions.slice(point.index)) {
      if (["jsr", "brk", "rti", "plp", "jmp", "rts"].includes(i.opcode)) return false;
      if (
        (READ_OPCODES.has(i.opcode) || RMW.has(i.opcode)) &&
        !["immediate", "accumulator"].includes(i.mode) &&
        (direct(i) === undefined || direct(i) === byte)
      )
        return false;
      if (
        i.memory.some(
          (m) =>
            m.kind === "read" &&
            (m.address.kind !== "absolute" ||
              (m.address.value <= byte && byte < m.address.value + m.width)),
        )
      )
        return false;
      if (STORES.has(i.opcode)) {
        const target = direct(i);
        if (target === undefined) return false;
        if (target === byte) {
          overwritten = true;
          break;
        }
      } else if (i.memory.some((m) => m.kind === "write" && m.address.kind !== "absolute"))
        return false;
    }
    if (overwritten || point.block.terminator.kind === "return") continue;
    const successors = machineSuccessors(point.block);
    if (successors.length === 0) return false;
    for (const label of successors) {
      const next = blocks.get(label);
      if (next === undefined) return false;
      pending.push({ block: next, index: 0 });
    }
  }
  return true;
}

/**
 * Remove only writes to certified compiler temporaries that have become unread.
 * Recompose original-index edit windows so the independent check can authenticate
 * the complete image, including stores inside a spare-register replacement.
 * @example const final = pruneKnownValueStores(before, proposed, memory);
 */
export function pruneKnownValueStores(
  before: MachineProgram,
  proposed: {
    readonly program: MachineProgram;
    readonly edits: readonly KnownValueEdit[];
  },
  memory: KnownValueMemory,
): {
  readonly program: MachineProgram;
  readonly edits: readonly KnownValueEdit[];
} {
  const edits: KnownValueEdit[] = [];
  const oldFunctions = new Map(before.functions.map((fn) => [fn.id, fn]));
  const editMap = new Map(
    proposed.edits.map((e) => [`${e.functionId}\0${e.block}\0${e.index}`, e]),
  );
  const functions = proposed.program.functions.map((fn) => {
    const old = oldFunctions.get(fn.id)!;
    const oldBlocks = new Map(old.blocks.map((block) => [block.label, block]));
    const blocks = fn.blocks.map((block) => {
      const original = oldBlocks.get(block.label)!;
      const removed = new Set(
        block.instructions.flatMap((i, index) => {
          const byte = direct(i);
          return STORES.has(i.opcode) &&
            byte !== undefined &&
            memory.privateBytes.get(fn.id)?.has(byte) &&
            !i.memory.some((m) => m.volatile) &&
            !i.observerOrigins?.some((o) => o.kind === "raw") &&
            unread(fn, block, index + 1, byte)
            ? [index]
            : [];
        }),
      );
      const instructions: MachineInstruction[] = [];
      let out = 0;
      for (let at = 0; at < original.instructions.length; ) {
        const previous = editMap.get(`${fn.id}\0${block.label}\0${at}`);
        const count = previous?.before.length ?? 1;
        const width = previous?.after.length ?? 1;
        const span = block.instructions.slice(out, out + width);
        const after = span.filter((_, offset) => !removed.has(out + offset));
        if (previous !== undefined || after.length !== span.length)
          edits.push({
            functionId: fn.id,
            block: block.label,
            index: at,
            before: original.instructions.slice(at, at + count),
            after,
          });
        instructions.push(...after);
        at += count;
        out += width;
      }
      return { ...block, instructions };
    });
    return { ...fn, blocks };
  });
  return { program: { ...proposed.program, functions }, edits };
}

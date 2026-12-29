import { blocksOutside } from "./control-walk.js";
import { machineSuccessors } from "./lower-control.js";
import { READ_OPCODES } from "./nmos6510-access.js";
import { knownValueSite } from "./known-values.js";
import type { KnownValueEdit, KnownValueMemory } from "./known-values.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";

const STORES = new Set(["sta", "stx", "sty"]);
const RMW = new Set(["inc", "dec", "asl", "lsr", "rol", "ror"]);

/** First and last address an operand can mean; undefined when the code does not tell. */
type Reach = (i: MachineInstruction) => readonly [first: number, last: number] | undefined;

/** Read operands with the addresses of the program's data. An index can add up to 255. */
function reachIn(program: MachineProgram): Reach {
  const labels = new Map(program.cycleData);
  return ({ mode, operand }) => {
    const plain =
      operand?.kind === "label" &&
      (operand.addressByte ?? operand.transform ?? operand.addressTransform) === undefined;
    const base = plain ? labels.get(operand.label) : undefined;
    const at =
      operand?.kind === "absolute"
        ? operand.value
        : base && base + (plain ? (operand.offset ?? 0) : 0);
    if (at === undefined || at > 0xff00) return undefined;
    if (mode === "absolute" || mode === "zero-page") return [at, at];
    return mode === "absolute-x" || mode === "absolute-y" ? [at & 0xff00, at + 0xff] : undefined;
  };
}

/**
 * Search every continuation until an overwrite or the owning temporary's lifetime ends. That is a
 * return, also one in the code outside the function that it ends by jumping to.
 * @param fn The function that owns the byte.
 * @param outside Blocks of the program by name. Without them nothing is known after a jump out.
 */
function unread(
  fn: MachineFunction,
  outside: ReadonlyMap<string, MachineBlock>,
  reach: Reach,
  block: MachineBlock,
  index: number,
  byte: number,
): boolean {
  const own = new Map(fn.blocks.map((b) => [b.label, b]));
  const pending = [{ block, index }];
  const seen = new Set<string>();
  while (pending.length !== 0) {
    const point = pending.pop()!;
    const key = `${point.block.label}:${point.index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let overwritten = false;
    for (const i of point.block.instructions.slice(point.index)) {
      if (["jsr", "brk", "rti", "jmp", "rts"].includes(i.opcode) || i.mode === "relative")
        return false;
      // The exit code gives the caller's flags back. No handler of the program is there to look.
      if (i.opcode === "plp" && own.has(point.block.label)) return false;
      const store = STORES.has(i.opcode);
      const reads = (READ_OPCODES.has(i.opcode) || RMW.has(i.opcode)) && i.mode !== "immediate";
      if (!store && !(reads && i.mode !== "accumulator")) {
        if (i.memory.length > 0) return false;
        continue;
      }
      const span = reach(i);
      if (span === undefined || (!store && span[0] <= byte && byte <= span[1])) return false;
      if (store && span[0] === byte && span[1] === byte) {
        overwritten = true;
        break;
      }
    }
    if (overwritten || point.block.terminator.kind === "return") continue;
    const successors = machineSuccessors(point.block);
    if (successors.length === 0) return false;
    for (const label of successors) {
      const next = own.get(label) ?? outside.get(label);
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
 * A store at a `withheld` place stays, even when nothing reads it any more.
 * @example const final = pruneKnownValueStores(before, proposed, memory);
 */
export function pruneKnownValueStores(
  before: MachineProgram,
  proposed: {
    readonly program: MachineProgram;
    readonly edits: readonly KnownValueEdit[];
  },
  memory: KnownValueMemory,
  withheld: ReadonlySet<string> = new Set(),
): {
  readonly program: MachineProgram;
  readonly edits: readonly KnownValueEdit[];
} {
  const edits: KnownValueEdit[] = [];
  const oldFunctions = new Map(before.functions.map((fn) => [fn.id, fn]));
  const editMap = new Map(
    proposed.edits.map((e) => [`${e.functionId}\0${e.block}\0${e.index}`, e]),
  );
  const outside = blocksOutside(proposed.program);
  const reach = reachIn(proposed.program);
  const functions = proposed.program.functions.map((fn) => {
    const old = oldFunctions.get(fn.id)!;
    const oldBlocks = new Map(old.blocks.map((block) => [block.label, block]));
    const blocks = fn.blocks.map((block) => {
      const original = oldBlocks.get(block.label)!;
      const removed = new Set(
        block.instructions.flatMap((i, index) => {
          const [byte, last] = reach(i) ?? [];
          return STORES.has(i.opcode) &&
            byte !== undefined &&
            byte === last &&
            memory.privateBytes.get(fn.id)?.has(byte) &&
            !i.memory.some((m) => m.volatile) &&
            !i.observerOrigins?.some((o) => o.kind === "raw") &&
            unread(fn, outside, reach, block, index + 1, byte)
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
        const kept = withheld.has(knownValueSite(fn.id, block.label, at));
        const after = span.filter((_, offset) => kept || !removed.has(out + offset));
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

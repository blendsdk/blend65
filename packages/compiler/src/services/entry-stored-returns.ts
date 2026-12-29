import { storedTransferLabel } from "../machine/control-walk.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import type { StoredByteBounds, StoredByteState } from "./entry-stored-byte-state.js";
import { joinStoredBytes } from "./entry-stored-byte-state.js";
import { storedFunctionEntries } from "./entry-stored-writers.js";

/** Actual low/high result registers; missing facts never mean zero. */
export interface StoredReturnValue {
  /** Byte result, or the low byte of a word. */
  readonly a?: StoredByteBounds;
  /** High byte of a word result. */
  readonly x?: StoredByteBounds;
}

/**
 * Join every reachable return, including direct and finite indirect tail
 * transfers. A physical exit not explained by the graph denies the summary.
 */
export function storedReturnValue(
  program: MachineProgram,
  fn: MachineFunction,
  prefix: (fn: MachineFunction, block: MachineBlock, count: number) => StoredByteState,
  returned: (fn: MachineFunction) => StoredReturnValue | undefined,
  charge: (amount: number) => boolean,
): StoredReturnValue | undefined {
  const entry = fn.blocks[0];
  if (!entry) return undefined;
  const local = new Map(fn.blocks.map((b) => [b.label, b]));
  const entries = storedFunctionEntries(program);
  const pending = [entry];
  const seen = new Set<MachineBlock>();
  const states: (StoredReturnValue | undefined)[] = [];
  const follow = (label: string): boolean => {
    const block = local.get(label);
    if (block) {
      pending.push(block);
      return true;
    }
    const body = entries.get(label);
    if (!body) return false;
    states.push(returned(body));
    return true;
  };
  while (pending.length) {
    const block = pending.pop()!;
    if (seen.has(block)) continue;
    seen.add(block);
    if (!charge(1 + block.instructions.length)) return undefined;
    const exits = block.instructions.filter((i) => ["rts", "rti", "brk", "jmp"].includes(i.opcode));
    if (block.indirectTargets !== undefined) {
      if (
        !block.indirectTargets.length ||
        exits.length !== 1 ||
        exits[0] !== block.instructions.at(-1) ||
        exits[0]?.opcode !== "jmp" ||
        exits[0].mode !== "indirect" ||
        !block.indirectTargets.every(follow)
      )
        return undefined;
      continue;
    }
    if (
      exits.length === 1 &&
      exits[0] === block.instructions.at(-1) &&
      exits[0]?.opcode === "jmp"
    ) {
      const target = storedTransferLabel(exits[0]);
      if (target === undefined || !follow(target)) return undefined;
      continue;
    }
    if (exits.length) return undefined;
    const end = block.terminator;
    if (end.kind === "return") {
      const state = prefix(fn, block, block.instructions.length);
      states.push({
        ...(state.a === undefined ? {} : { a: state.a }),
        ...(state.x === undefined ? {} : { x: state.x }),
      });
    } else if (end.kind === "jump" || end.kind === "fallthrough") {
      if (!follow(end.target)) return undefined;
    } else if (end.kind === "branch") {
      if (!follow(end.target) || !follow(end.fallthrough)) return undefined;
    } else if (end.kind === "long-branch") {
      if (!follow(end.jump.target) || !follow(end.fallthrough)) return undefined;
    }
  }
  if (!states.length || states.some((s) => s === undefined)) return undefined;
  const a = joinStoredBytes(states.map((s) => s?.a));
  const x = joinStoredBytes(states.map((s) => s?.x));
  return { ...(a ? { a } : {}), ...(x ? { x } : {}) };
}

import type {
  MachineDataObject,
  MachineFunction,
  MachineInstruction,
} from "../machine/machine-types.js";
import { C64_STARTUP_STATE_ID } from "./startup-status.js";

/** The save-area byte an instruction names, or undefined when it names something else. */
export function startupStateByte({ operand }: MachineInstruction): number | undefined {
  return operand?.kind === "label" && operand.label === C64_STARTUP_STATE_ID
    ? (operand.offset ?? 0)
    : undefined;
}

/** Each instruction that can fetch a value for a save, with the store that saves its register. */
const CAPTURES: ReadonlyMap<string, string> = new Map([
  ["lda", "sta"],
  ["pla", "sta"],
  ["ldx", "stx"],
  ["tsx", "stx"],
  ["ldy", "sty"],
]);

/**
 * Remove each save whose byte the entry never reads, and each capture that only fed it.
 *
 * A capture goes only when the very next instruction was a removed save of its register, and
 * nothing after it needs that register or its flags. Any other load stays, even with an unused
 * result: reading a device can be the reason it is there, as with an interrupt flag that a read
 * clears. Every register and flag counts as needed at the end, so whatever runs next starts with
 * the same values. Loads that set-up still consumes, such as the processor port, stay as well.
 * @param entry Complete straight-line entry of a startup that has no restoration.
 * @returns The same entry without unread saves.
 */
export function withoutUnreadSaves(
  entry: readonly MachineInstruction[],
): readonly MachineInstruction[] {
  const isStore = ({ opcode }: MachineInstruction) => opcode.startsWith("st");
  const read = new Set(entry.filter((item) => !isStore(item)).map(startupStateByte));
  const kept: MachineInstruction[] = [];
  const live = new Set<string>(["a", "x", "y", "n", "v", "d", "i", "z", "c"]);
  // The store of the next instruction, when that was a save which has just been removed.
  let removed: string | undefined;
  for (let index = entry.length - 1; index >= 0; index -= 1) {
    const item = entry[index]!;
    const byte = startupStateByte(item);
    if (byte !== undefined && isStore(item) && !read.has(byte)) {
      removed = item.opcode;
      continue;
    }
    const fed = removed !== undefined && CAPTURES.get(item.opcode) === removed;
    removed = undefined;
    const results = [...item.defines.registers, ...item.defines.flags].filter((r) => r !== "s");
    if (fed && results.every((result) => !live.has(result))) {
      if (item.opcode !== "pla") continue;
      // The status capture is a push and a pull; they balance the stack only together.
      if (entry[index - 1]?.opcode === "php") {
        index -= 1;
        continue;
      }
    }
    for (const result of results) live.delete(result);
    for (const used of [...item.uses.registers, ...item.uses.flags]) live.add(used);
    kept.push(item);
  }
  return kept.reverse();
}

/**
 * End the save area at the last byte startup still names. Nothing left to name means no object.
 * @param full Save area of the ordinary construction.
 * @param startup Actual startup code after unread saves were removed.
 * @returns No object, or the one shortened object.
 */
export function usedStartupState(
  full: MachineDataObject,
  startup: MachineFunction,
): readonly MachineDataObject[] {
  const named = startup.blocks.flatMap(({ instructions }) => instructions.map(startupStateByte));
  const bytes = Math.max(0, ...named.map((byte) => (byte === undefined ? 0 : byte + 1)));
  return bytes === 0 ? [] : [Object.freeze({ ...full, bytes: full.bytes.slice(0, bytes) })];
}

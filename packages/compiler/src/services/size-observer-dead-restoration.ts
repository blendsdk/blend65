import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { C64_STARTUP_STATE_ID } from "../layout/startup-status.js";
import { machineSuccessors } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
} from "../machine/machine-types.js";
import { RAW_TRANSFERS } from "../machine/raw-transfers.js";
import type { FinalObserverInput } from "./size-observers.js";

/** Whether a label belongs to the restoration that follows a returning main. */
function namesRestoration(label: string): boolean {
  return label === "startup.restore" || label.startsWith("startup.restore.");
}

/** Whether a startup block belongs to the restoration that follows a returning main. */
export function isRestoration({ label }: MachineBlock): boolean {
  return namesRestoration(label);
}

/** Whether a block leads into the restoration or holds its address, whoever may run the block. */
function reachesRestoration(block: MachineBlock): boolean {
  return (
    machineSuccessors(block).some(namesRestoration) ||
    block.instructions.some(
      ({ operand }) => operand?.kind === "label" && namesRestoration(operand.label),
    )
  );
}

/**
 * Whether the final code can never come back from main, so that no restoration runs.
 *
 * The source must say so, and the candidate's finished machine code must show it again: this
 * follows that code from its first instruction and ignores what the candidate claims. A call
 * goes on unless its callee was found never to return. Any end, unknown target or transfer
 * outside the block structure counts as coming back. That includes a block end marked
 * unreachable: startup writes that mark itself when it leaves the restoration out. The walk
 * sees main and its calls only, so no other block, an interrupt handler's included, may lead
 * into the restoration or name it either.
 * @param input Checked source with its reference and final candidate.
 * @returns Whether both the source and the final machine code exclude a return from main.
 * @example const unreachable = neverRestores(input);
 */
export function neverRestores(input: FinalObserverInput): boolean {
  const { semantic, interruptOwnership } = input.checked.program;
  if (interruptOwnership?.returningBodies?.get(bindingIdentityKey(semantic.main)) !== false)
    return false;
  const { startup, functions } = input.candidate.shared.layout.program;
  const code = [startup, ...functions];
  if (
    code.some(({ blocks }) =>
      blocks.some((block) => !isRestoration(block) && reachesRestoration(block)),
    )
  )
    return false;
  const bodies = new Map(code.map((fn) => [fn.id, fn]));
  const returning = new Set<string>();
  /** Whether a label starts a body that is not known to return. */
  const endless = (label: string) => bodies.has(label) && !returning.has(label);
  const comesBack = ({ blocks }: MachineFunction): boolean => {
    const own = new Map(blocks.map((block) => [block.label, block]));
    // The set grows while it is walked, so every reachable block is visited once.
    const reached = new Set(blocks.slice(0, 1).map(({ label }) => label));
    for (const label of reached) {
      const block = own.get(label);
      if (block === undefined) {
        if (endless(label)) continue;
        return true;
      }
      const leaves = block.instructions.some(
        ({ mode, opcode }) => mode === "relative" || RAW_TRANSFERS.has(opcode),
      );
      if (leaves) return true;
      const stops = block.instructions.some(
        ({ opcode, operand }) =>
          opcode === "jsr" &&
          operand?.kind === "label" &&
          (operand.offset ?? 0) === 0 &&
          endless(operand.label),
      );
      if (stops) continue;
      const next = machineSuccessors(block);
      if (next.length === 0) return true;
      for (const target of next) reached.add(target);
    }
    return reached.size === 0;
  };
  // One returning body can make its callers return, so repeat until nothing changes.
  for (let known = -1; known !== returning.size; ) {
    known = returning.size;
    for (const fn of bodies.values()) if (comesBack(fn)) returning.add(fn.id);
  }
  return !returning.has(startup.id);
}

/**
 * Whether a generated `PHP` is directly followed by its `PLA`, which copies the status into A.
 * @param push Instruction that may push the status.
 * @param pull The next instruction of the same block.
 * @returns Whether the two form one generated copy.
 */
export function isStatusCopy(
  push: MachineInstruction | undefined,
  pull: MachineInstruction | undefined,
): boolean {
  return (
    push?.opcode === "php" && push.source === null && pull?.opcode === "pla" && pull.source === null
  );
}

/** Whether an instruction names a byte of the startup save area. */
function namesSaveArea({ operand }: MachineInstruction): boolean {
  return operand?.kind === "label" && operand.label === C64_STARTUP_STATE_ID;
}

/** Whether A, N and Z are each replaced before anything uses them. */
function replacesPulledStatus(instructions: readonly MachineInstruction[]): boolean {
  return ["a", "n", "z"].every((name) => {
    const names = ({ registers, flags }: MachineInstruction["uses"]) =>
      [...registers, ...flags].some((item) => item === name);
    const next = instructions.find(({ uses, defines }) => names(uses) || names(defines));
    return next !== undefined && !names(next.uses);
  });
}

/**
 * The one `PHP` a candidate may lack: startup's copy of the status for a restoration that never
 * runs. Only ask this when {@link neverRestores} holds.
 *
 * The original entry must save it with a generated `PHP`, `PLA` and store. The selected entry must
 * have neither half. The selected program must have no save area and name none of its bytes, so
 * nothing can read the status. In both entries, what `PLA` leaves in A, N and Z must be replaced
 * before use.
 * @param input Checked source with its reference and final candidate.
 * @returns That exact instruction of the reference, or undefined when nothing may be missing.
 * @example const omitted = neverRestores(input) ? omittedStatusCopy(input) : undefined;
 */
export function omittedStatusCopy(input: FinalObserverInput): MachineInstruction | undefined {
  if (input.reference.kind !== "feasible") return undefined;
  const [original] = input.reference.shared.layout.program.startup.blocks;
  const { startup, functions, data } = input.candidate.shared.layout.program;
  const [selected] = startup.blocks;
  if (original?.label !== "startup.entry" || selected?.label !== original.label) return undefined;
  const items = original.instructions;
  const at = items.findIndex(({ opcode }) => opcode === "php");
  const save = items[at + 2];
  const named = [startup, ...functions].some(({ blocks }) =>
    blocks.some(({ instructions }) => instructions.some(namesSaveArea)),
  );
  return isStatusCopy(items[at], items[at + 1]) &&
    save?.opcode === "sta" &&
    namesSaveArea(save) &&
    !selected.instructions.some(({ opcode }) => opcode === "php" || opcode === "pla") &&
    !named &&
    !data.some(({ id }) => id === C64_STARTUP_STATE_ID) &&
    replacesPulledStatus(items.slice(at + 3)) &&
    replacesPulledStatus(selected.instructions)
    ? items[at]
    : undefined;
}

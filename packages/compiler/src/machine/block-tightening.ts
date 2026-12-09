import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { repairMachineBranches } from "./block-layout.js";
import { BYTE_WINDOW_CHANGED, byteWindowStateMask, machineCost } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";
import { reachablePredecessors } from "./register-carries.js";
import type { StorageInventory } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";

/** Match an immediate instruction with no bus access or source association. */
export function plainImmediate(
  instruction: MachineInstruction | undefined,
  opcode: string,
  value?: number,
) {
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    (value === undefined || instruction.operand.value === value) &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined
  );
}

/** Follow empty jumps and fallthroughs, which emit no instruction, to their real destination. */
function resolve(blocks: ReadonlyMap<string, MachineBlock>, label: string) {
  const seen = new Set<string>();
  let block = blocks.get(label);
  while (
    block !== undefined &&
    block.instructions.length === 0 &&
    (block.terminator.kind === "jump" || block.terminator.kind === "fallthrough") &&
    !seen.has(block.label)
  ) {
    seen.add(block.label);
    block = blocks.get(block.terminator.target);
  }
  return block;
}

/**
 * Remove an immediate load that repeats the value already in A on the only
 * edge into a block. The predecessor's last A definition is the same
 * immediate and nothing after it writes A; only N and Z can differ.
 */
export function repeatedLoads(fn: MachineFunction) {
  const parents = reachablePredecessors(fn);
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  const replaced = new Map<string, MachineBlock>();
  for (const block of fn.blocks) {
    const [first] = block.instructions;
    const from = parents.get(block.label) ?? [];
    const parent = from.length === 1 ? blocks.get(from[0]!) : undefined;
    if (block === fn.blocks[0] || parent === undefined || !plainImmediate(first, "lda")) continue;
    const last = parent.instructions.findLastIndex(
      ({ defines }) => (byteWindowStateMask(defines) & BYTE_WINDOW_CHANGED.a) !== 0,
    );
    const producer = parent.instructions[last];
    // A call's state summary does not name the registers its body changes.
    const transfers = parent.instructions
      .slice(last + 1)
      .some(({ opcode }) => ["jsr", "jmp", "rts", "rti", "brk"].includes(opcode));
    if (
      transfers ||
      !plainImmediate(producer, "lda") ||
      producer?.operand?.kind !== "immediate" ||
      first?.operand?.kind !== "immediate" ||
      producer.operand.value !== first.operand.value
    )
      continue;
    replaced.set(
      block.label,
      Object.freeze({ ...block, instructions: Object.freeze(block.instructions.slice(1)) }),
    );
  }
  return replaced;
}

/** A bare return that no reachable block enters emits a byte that can never execute. */
function withoutDeadReturns(fn: MachineFunction): MachineFunction {
  const parents = reachablePredecessors(fn);
  let changed = false;
  const blocks = fn.blocks.map((block) => {
    if (
      block === fn.blocks[0] ||
      block.instructions.length !== 0 ||
      block.terminator.kind !== "return" ||
      (parents.get(block.label) ?? []).length !== 0
    )
      return block;
    changed = true;
    return Object.freeze({ ...block, terminator: Object.freeze({ kind: "unreachable" as const }) });
  });
  return changed ? Object.freeze({ ...fn, blocks: Object.freeze(blocks) }) : fn;
}

/** Exact body size from the same block placer and branch repair the final layout uses. */
function placedBytes(fn: MachineFunction): number {
  const placed = repairMachineBranches(fn, 0);
  return placed.kind === "complete" ? placed.byteLength : Number.POSITIVE_INFINITY;
}

/**
 * Return directly instead of jumping to a bare return, one site at a time,
 * and keep a change only when the placed body gets smaller. A jump that the
 * placer would turn into a free fallthrough stays as it is.
 */
export function tightenReturns(fn: MachineFunction): MachineFunction {
  let current = withoutDeadReturns(fn);
  for (const { label } of fn.blocks) {
    const blocks = new Map(current.blocks.map((block) => [block.label, block]));
    const block = blocks.get(label);
    if (block?.terminator.kind !== "jump" || block.instructions.length === 0) continue;
    const target = resolve(blocks, block.terminator.target);
    if (target?.instructions.length !== 0 || target.terminator.kind !== "return") continue;
    const trial = withoutDeadReturns(
      Object.freeze({
        ...current,
        blocks: Object.freeze(
          current.blocks.map((other) =>
            other === block ? Object.freeze({ ...block, terminator: target.terminator }) : other,
          ),
        ),
      }),
    );
    if (placedBytes(trial) < placedBytes(current)) current = trial;
  }
  return current;
}

/**
 * Let a returning block fall into a shared bare return instead of ending in
 * its own RTS, one site at a time, and keep a change only when the placed
 * body gets smaller. Both paths execute the same single RTS, so registers,
 * flags, stack and cycles on every path stay the same.
 */
export function shareReturns(fn: MachineFunction, cpu: CpuFacts): MachineFunction {
  let current = fn;
  for (const { label } of fn.blocks) {
    const block = current.blocks.find((other) => other.label === label);
    if (block?.terminator.kind !== "return" || block.instructions.length === 0) continue;
    const shared = current.blocks.find(
      (other) =>
        other !== block &&
        other !== current.blocks[0] &&
        other.instructions.length === 0 &&
        other.terminator.kind === "return",
    );
    if (shared === undefined) continue;
    const trial = Object.freeze({
      ...current,
      blocks: Object.freeze(
        current.blocks.map((other) =>
          other === block
            ? Object.freeze({
                ...block,
                terminator: Object.freeze({
                  kind: "jump" as const,
                  opcode: "jmp",
                  target: shared.label,
                  cost: machineCost(cpu, "jmp", "absolute"),
                }),
              })
            : other,
        ),
      ),
    });
    if (placedBytes(trial) < placedBytes(current)) current = trial;
  }
  return current;
}

/** Return the home written by a plain direct store with no attributed effect. */
function plainHomeStore({ opcode, mode, operand, memory, observerOrigins }: MachineInstruction) {
  return ["sta", "stx", "sty"].includes(opcode) &&
    mode === "storage" &&
    operand?.kind === "storage" &&
    operand.addressByte === undefined &&
    memory.length === 0 &&
    observerOrigins === undefined
    ? operand.requestId
    : undefined;
}

/** Every request named by an instruction operand, whatever the addressing mode. */
function mentionedRequest({ operand }: MachineInstruction) {
  return operand?.kind === "storage" || operand?.kind === "indirect-y"
    ? operand.requestId
    : undefined;
}

/** Any recorded observer, retention or proof could depend on a home's contents. */
function carriesHomeEvidence(fn: MachineFunction): boolean {
  return (
    [
      fn.observerCaptures,
      fn.byteAvailabilityProofs,
      fn.nativeStoreProofs,
      fn.byteComplementProofs,
      fn.booleanCallProofs,
      fn.fixedLoopProofs,
      fn.fixedCounterProofs,
    ].some((items) => (items?.length ?? 0) > 0) ||
    fn.retainedIndexLocal !== undefined ||
    fn.retainedByteCapture !== undefined
  );
}

/**
 * Drop stores to function-private locals that nothing ever reads. A home
 * qualifies only when every mention in the whole program is a plain store
 * from its owner, and the owner records no evidence that could inspect it.
 * The certified slot stays reserved; only its writes go. Blocks in `keep`
 * hold proved positions and are never shortened.
 * @returns Rewritten bodies; each lists the homes that no longer receive values.
 */
export function dropUnreadHomeStores(
  program: Pick<MachineProgram, "functions" | "startup">,
  inventory: Pick<StorageInventory, "requests">,
  keep: ReadonlySet<string>,
) {
  const bodies = [...program.functions, program.startup];
  const mentions = new Map<string, MachineInstruction[]>();
  for (const { blocks } of bodies)
    for (const { instructions } of blocks)
      for (const instruction of instructions) {
        const id = mentionedRequest(instruction);
        if (id !== undefined) mentions.set(id, [...(mentions.get(id) ?? []), instruction]);
      }
  return program.functions.map((fn) => {
    if (fn.sourceFunction === undefined || carriesHomeEvidence(fn)) return fn;
    const owner = bindingIdentityKey(fn.sourceFunction);
    const own = new Set(fn.blocks.flatMap(({ instructions }) => instructions));
    const unread = (id: string) => {
      const request = inventory.requests.find((row) => row.id === id);
      return (
        request !== undefined &&
        bindingIdentityKey(request.owner) === owner &&
        request.storageClass === "local" &&
        request.persistent !== true &&
        fn.unmaterializedHomes?.includes(id) !== true &&
        (mentions.get(id) ?? []).every(
          (instruction) => own.has(instruction) && plainHomeStore(instruction) === id,
        )
      );
    };
    const homes = new Set<string>();
    const blocks = fn.blocks.map((block) => {
      if (keep.has(block.label)) return block;
      const instructions = block.instructions.filter((instruction) => {
        const id = plainHomeStore(instruction);
        if (id === undefined || !unread(id)) return true;
        homes.add(id);
        return false;
      });
      return instructions.length === block.instructions.length
        ? block
        : Object.freeze({ ...block, instructions: Object.freeze(instructions) });
    });
    if (homes.size === 0) return fn;
    return Object.freeze({
      ...fn,
      blocks: Object.freeze(blocks),
      unmaterializedHomes: Object.freeze([...(fn.unmaterializedHomes ?? []), ...homes]),
    });
  });
}

/**
 * Drop unread private home stores, then share bare returns, in every body.
 * The same inputs always give the same bodies, so the selection can rebuild
 * the expected program independently of lowering.
 * @param program Bodies after the register-held frame state.
 * @param inventory Storage requests of the closed source program.
 * @param cpu Selected CPU facts for the jump that reaches a shared return.
 * @param keep Labels of blocks that hold proved register positions.
 */
export function tightenBodies(
  program: Pick<MachineProgram, "functions" | "startup">,
  inventory: Pick<StorageInventory, "requests">,
  cpu: CpuFacts,
  keep: ReadonlySet<string>,
): readonly MachineFunction[] {
  return Object.freeze(
    dropUnreadHomeStores(program, inventory, keep).map((fn) => shareReturns(fn, cpu)),
  );
}

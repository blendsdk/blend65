import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { closedLoopInterrupts, loopMemoryMapping } from "./entry-loop-environment.js";
import { placedWriteDisjoint } from "./entry-loop-memory.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import type { GuardedLoopWrites } from "./entry-loop-write-proofs.js";
import { cycleWriteProofWork } from "./entry-write-address.js";
import { machineProgramContent } from "../machine/lowering-provenance.js";
import type { MachineContentObservation } from "../machine/lowering-provenance.js";
import { validResultBackingCertificate } from "../storage/result-backings.js";

/** Separate obligations: a return needs intact stack bytes; flag pruning also needs stable code. */
export interface ClosedExecutionContext {
  /** Source-root, external-call and vector-publication closure; missing source is not proof. */
  readonly interruptsClosed: boolean;
  /** Every explicit writer, including authenticated borrowed stores, leaves encoded code alone. */
  readonly codeStable: boolean;
  /** Explicit RAM-addressed writers cannot overwrite any possible active hardware-stack byte. */
  readonly stackSafe: boolean;
  /** Stable CPU-port pins; absence permits fetch proofs only in unbanked RAM. */
  readonly mapping: number | undefined;
  /** Complete encoded byte ranges, including return instructions and relaxed transfers. */
  readonly code: readonly LoopWriteRange[];
  /** Closed conditional object envelopes and incoming pointer homes. */
  readonly guarded: GuardedLoopWrites;
}

/** Cached work is charged again to each caller's own finite evaluation budget. */
interface ContextProof {
  /** Source-associated result proofs require both nested machine content and identity to remain exact. */
  readonly content?: MachineContentObservation;
  /** Exact source identity used for the cached interrupt proof. */
  readonly source: WholeProgram | undefined;
  /** Structural work spent, including a failed proof. */
  readonly work: number;
  /** Independent obligations, or no usable proof. */
  readonly context: ClosedExecutionContext | null;
}

const contexts = new WeakMap<MachineProgram, ContextProof>();
/** Host analysis cannot run without a bound even when a caller supplies no budget. */
const MAX_CONTEXT_WORK = 2_000_000;

/** Build facts from the complete placed program, never just the branch or call being priced. */
function proveContext(program: MachineProgram, source: WholeProgram | undefined): ContextProof {
  let work = 0;
  const charge = (amount: number) => {
    work += amount;
    return work <= MAX_CONTEXT_WORK;
  };
  const prove = (): ClosedExecutionContext | null => {
    if (!charge(cycleWriteProofWork(program))) return null;
    const blocks = new Map<string, MachineBlock>();
    for (const fn of [program.startup, ...program.functions])
      for (const block of fn.blocks) {
        if (!charge(1) || blocks.has(block.label)) return null;
        blocks.set(block.label, block);
      }
    let guarded = guardedLoopWrites(program, blocks, charge);
    if (!guarded) return null;
    let mapping = loopMemoryMapping(program, new Set(), charge, guarded.writes);
    if (mapping === undefined) {
      // Some pointer additions read temporary homes under ROM. Bootstrap only
      // from startup with counted regions omitted, then recheck those actual
      // writers and require the complete program to preserve the same pins.
      // No provisional mapping or writer envelope escapes this joint closure.
      const omitted = new Set<string>();
      for (const fn of program.functions) {
        const labels = new Map(
          (fn.cycleBlocks ?? fn.observerBlocks)?.map(([source, labels]) => [source.id, labels]),
        );
        for (const fact of program.cycleLoops ?? []) {
          if (!charge(1 + fact.members.size)) return null;
          if (fact.function.id !== fn.sourceFunction) continue;
          for (const member of fact.members)
            for (const label of labels.get(member) ?? [member]) omitted.add(label);
        }
      }
      const provisional = loopMemoryMapping(program, omitted, charge, guarded.writes);
      if (provisional !== undefined) {
        const refined = guardedLoopWrites(program, blocks, charge, provisional);
        if (!refined) return null;
        const confirmed = loopMemoryMapping(program, new Set(), charge, refined.writes);
        if (confirmed !== provisional) return null;
        guarded = refined;
        mapping = confirmed;
      }
    }
    const code: LoopWriteRange[] = [];
    const instructions: MachineInstruction[] = [];
    for (const block of blocks.values()) {
      if (!charge(1 + block.instructions.length)) return null;
      const end = block.terminator;
      const transfer =
        end.kind === "return"
          ? 1
          : end.kind === "branch"
            ? 2
            : end.kind === "long-branch"
              ? 5
              : end.kind === "jump"
                ? 3
                : 0;
      const length = block.instructions.reduce((sum, i) => sum + i.cost.bytes, transfer);
      const start = block.origin;
      if (
        start === undefined ||
        !Number.isSafeInteger(start) ||
        start < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        start + length > 65536
      )
        return null;
      if (length !== 0) code.push({ start, length });
      for (const instruction of block.instructions) instructions.push(instruction);
    }
    let stackSafe = true;
    let codeStable = true;
    for (const i of instructions) {
      if (!charge(1)) return null;
      // JSR/RTS and compiler-owned pushes use the normal ABI. Raw addressing of
      // this page is different: no value of SP makes a whole-page erase safe.
      if (!placedWriteDisjoint(i, 0x0100, 0x0100, program, guarded.writes)) stackSafe = false;
      for (const { start, length } of code) {
        if (!charge(1)) return null;
        if (!placedWriteDisjoint(i, start, length, program, guarded.writes)) codeStable = false;
      }
    }
    const interruptsClosed =
      source !== undefined && closedLoopInterrupts(source, program, charge, guarded.writes);
    if (work > MAX_CONTEXT_WORK) return null;
    // The address of a writer is itself an encoded operand. A patched operand
    // can redirect an apparently disjoint store into a live return address.
    return {
      interruptsClosed,
      codeStable,
      stackSafe: stackSafe && codeStable,
      mapping,
      code,
      guarded,
    };
  };
  const context = prove();
  return {
    source,
    work,
    context,
    ...(program.cycleStorage?.resultBackings === undefined
      ? {}
      : { content: machineProgramContent(program) }),
  };
}

/**
 * Share bounded code, interrupt, mapping and return-storage facts between cycle
 * consumers. These facts do not refuse source or change instructions. Each
 * consumer still requires its own relevant obligations and fetch visibility.
 *
 * Missing source deliberately leaves interrupt closure false. Standalone machine
 * fixtures can still prove explicit stack-page separation without inventing roots.
 * The cache owns no runtime storage and cannot make a smaller caller budget pass.
 *
 * @param program Complete immutable placed program.
 * @param charge Optional caller-owned work budget, including reused proof work.
 * @param source Exact checked source; loop facts may supply it independently.
 * @returns Closed facts, or null for malformed placement, missing writer closure or exhausted work.
 * @example const context = closedExecutionContext(program);
 */
export function closedExecutionContext(
  program: MachineProgram,
  charge: (amount: number) => boolean = () => true,
  source = program.cycleSource,
): ClosedExecutionContext | null {
  if (
    program.cycleStorage?.resultBackings !== undefined &&
    (!source || !validResultBackingCertificate(program.cycleStorage, source))
  )
    return null;
  let proof = contexts.get(program);
  if (proof === undefined || proof.source !== source) {
    proof = proveContext(program, source);
    contexts.set(program, proof);
  }
  if (proof.content !== undefined) {
    const current = machineProgramContent(program);
    if (
      proof.content.fingerprint !== current.fingerprint ||
      proof.content.references.length !== current.references.length ||
      proof.content.references.some((reference, index) => reference !== current.references[index])
    )
      return null;
  }
  return charge(proof.work) ? proof.context : null;
}

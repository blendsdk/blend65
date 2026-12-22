import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import {
  closedLoopInterrupts,
  codeInterruptsClosed,
  loopMemoryMapping,
} from "./entry-loop-environment.js";
import { placedWriteDisjoint } from "./entry-loop-memory.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import type { GuardedLoopWrites } from "./entry-loop-write-proofs.js";
import { cycleWriteProofWork } from "./entry-write-address.js";
import { identityBoundMachineProgramContent } from "../machine/lowering-provenance.js";
import type { MachineContentObservation } from "../machine/lowering-provenance.js";
import {
  resultBackingCertificateIdentity,
  validResultBackingCertificate,
} from "../storage/result-backings.js";
import { isSealedData } from "../internal/sealed-data.js";
import { captureContextReuse } from "./entry-context-reuse.js";
import type { ContextReuseCheck } from "./entry-context-reuse.js";
import type { StorageClosureCertificate } from "../storage/storage-types.js";
import { storedWritesMemory } from "./entry-stored-writers.js";

/** Separate obligations: a return needs intact stack bytes; flag pruning also needs stable code. */
export interface ClosedExecutionContext {
  /** Source-root, external-call and vector-publication closure; missing source is not proof. */
  readonly interruptsClosed: boolean;
  /** All interrupt destinations preserve code, including authenticated generated handler routes. */
  readonly interruptCodeStable: boolean;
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

/** A recovered proof remains subject to fresh content and certificate checks on every use. */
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
/** Debit one caller-owned proof budget. */
type ContextCharge = (amount: number) => boolean;

/** Recovery payments are private to the exact budget, machine program and source identities. */
const payments = new WeakMap<
  object,
  WeakMap<MachineProgram, Map<WholeProgram | undefined, ContextProof>>
>();
/** Host analysis cannot run without a bound even when a caller supplies no budget. */
const MAX_CONTEXT_WORK = 2_000_000;

/** Only this analysis budget can reuse the already paid complete context validation. */
interface LoopContextReuse {
  /** Exact closure-owned certificate that passed its full validator. */
  readonly certificate: StorageClosureCertificate;
  /** Private association version, distinct from certificate content. */
  readonly association: object;
  /** Every still-mutable edge of that full input observation. */
  readonly matches: ContextReuseCheck;
  /** Independent obligations proved from those unchanged inputs. */
  readonly context: ClosedExecutionContext;
}

/** Reuse cannot cross an analysis's budget lifetime or either input identity. */
const loopContexts = new WeakMap<
  object,
  WeakMap<MachineProgram, Map<WholeProgram, LoopContextReuse>>
>();

/** The first validated use retains dependencies; unsupported snapshots keep full validation. */
interface AnalysisContextSource {
  /** Initial authority must not change between full validations. */
  readonly certificate: StorageClosureCertificate | undefined;
  /** Opaque original certificate/source association, when one exists. */
  readonly association: object | undefined;
  /** Complete dependencies whose result-boundary check has already been paid. */
  cached?: LoopContextReuse;
}

/** Unpublished loop proofs belong to exactly one program and finite analysis allowance. */
interface LoopContextAnalysis {
  /** Actual placed input, not a shallow copy or another build's program. */
  readonly program: MachineProgram;
  /** Separate source-associated dependencies under this same analysis. */
  readonly sources: Map<WholeProgram, AnalysisContextSource>;
  /** Changed inputs or authority poison every dependent result, unlike loop-work exhaustion. */
  failed: boolean;
  /** A completed analysis cannot start another unpublished reuse interval. */
  finalized?: boolean;
}

const loopAnalyses = new WeakMap<object, LoopContextAnalysis>();

/** Build facts from the complete placed program, never just the branch or call being priced. */
function proveContext(
  program: MachineProgram,
  source: WholeProgram | undefined,
  content: MachineContentObservation | undefined,
): ContextProof {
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
      // Non-writers cannot corrupt any code span. Retain the complete block
      // inventory above, but do not compare a pure load/NOP with every fragment.
      for (const instruction of block.instructions)
        if (storedWritesMemory(instruction)) instructions.push(instruction);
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
    const interruptCodeStable =
      interruptsClosed || codeInterruptsClosed(source, program, charge, guarded.writes, mapping);
    if (work > MAX_CONTEXT_WORK) return null;
    // The address of a writer is itself an encoded operand. A patched operand
    // can redirect an apparently disjoint store into a live return address.
    return {
      interruptsClosed,
      interruptCodeStable,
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
    ...(content === undefined ? {} : { content }),
  };
}

/**
 * Count deterministic observation markers and this reference-size scan. Every
 * root and child emits one marker; a visited container also emits an end marker
 * and plain records emit one key marker per field. Identity-bound sealed members
 * emit only their incoming marker. Full-mode observations never use that cut-off.
 * The scan itself costs one visit per reference and per enumerated record key.
 */
function revalidationWork(
  content: MachineContentObservation,
  identityBound: boolean,
  roots: number,
): number {
  let work = roots + content.references.length;
  for (const reference of content.references) {
    if (typeof reference === "function" || (identityBound && isSealedData(reference))) continue;
    const members =
      reference instanceof Map
        ? 2 * reference.size
        : reference instanceof Set
          ? reference.size
          : Array.isArray(reference)
            ? reference.length
            : 3 * Object.keys(reference).length;
    work += 1 + members;
  }
  return work;
}

/**
 * Share bounded code, interrupt, mapping and return-storage facts between cycle
 * consumers. These facts do not refuse source or change instructions. Each
 * consumer still requires its own relevant obligations and fetch visibility.
 *
 * Missing source deliberately leaves interrupt closure false. Standalone machine
 * fixtures can still prove explicit stack-page separation without inventing roots.
 * The cache owns no runtime storage. An explicit budget identity pays an
 * identical recovery once, but still pays every per-use revalidation. A different
 * budget object, program or source must pay its own recovery.
 *
 * @param program Complete immutable placed program.
 * @param charge Optional debit function for the caller-owned work budget.
 * @param source Exact checked source; loop facts may supply it independently.
 * @param budgetIdentity Actual budget object; omission pays recovery independently on each call.
 * @returns Closed facts, or null for malformed placement, missing writer closure or exhausted work.
 * @example const context = closedExecutionContext(program);
 */
export function closedExecutionContext(
  program: MachineProgram,
  charge: ContextCharge = () => true,
  source = program.cycleSource,
  budgetIdentity?: object,
): ClosedExecutionContext | null {
  if (!charge(1)) return null;
  let current: MachineContentObservation | undefined;
  if (program.cycleStorage?.resultBackings !== undefined) {
    try {
      current = identityBoundMachineProgramContent(program);
      let work = revalidationWork(current, true, 1);
      // The source-identity scan costs work even when no reference matches.
      // The validator below debits its actual full walk; a copied source fails
      // its identity check without a walk of that source graph.
      if (source !== undefined) {
        const index = current.references.indexOf(source);
        work += index < 0 ? current.references.length : index + 1;
      }
      if (!charge(work)) return null;
    } catch {
      // Malformed mutable evidence has no smaller trusted validation extent.
      // Saturate the same caller cap rather than making failed work free.
      charge(MAX_CONTEXT_WORK);
      return null;
    }
  }
  if (
    program.cycleStorage?.resultBackings !== undefined &&
    (!source ||
      !validResultBackingCertificate(program.cycleStorage, source, (content) =>
        charge(revalidationWork(content, false, 2) + 1 + content.references.length),
      ))
  )
    return null;
  const paid =
    budgetIdentity === undefined
      ? undefined
      : payments.get(budgetIdentity)?.get(program)?.get(source);
  let proof = paid ?? contexts.get(program);
  if (proof === undefined || proof.source !== source) {
    proof = proveContext(program, source, current);
    contexts.set(program, proof);
  }
  if (proof.content !== undefined) {
    if (!charge(1 + proof.content.references.length)) return null;
    if (
      current === undefined ||
      proof.content.fingerprint !== current.fingerprint ||
      proof.content.references.length !== current.references.length ||
      proof.content.references.some((reference, index) => reference !== current.references[index])
    )
      return null;
  } else if (current !== undefined) {
    return null;
  }
  if (paid === undefined) {
    if (!charge(proof.work)) return null;
    if (budgetIdentity !== undefined) {
      let programs = payments.get(budgetIdentity);
      if (programs === undefined) {
        programs = new WeakMap();
        payments.set(budgetIdentity, programs);
      }
      let sources = programs.get(program);
      if (sources === undefined) {
        sources = new Map();
        programs.set(program, sources);
      }
      sources.set(source, proof);
    }
  }
  return proof.context;
}

/**
 * Reuse a context within one actual loop-analysis budget. Standalone callers
 * revalidate on each use. An explicit analysis keeps reused results provisional
 * until its final mutable-input and private-association check succeeds.
 * Other budgets, programs and sources pay their own complete validation.
 * @param program Exact placed machine program.
 * @param charge Work reservation owned by the loop evaluator.
 * @param source Actual source supplying the loop fact.
 * @param budgetIdentity Actual finite analysis budget, never a shared debit callback.
 * @returns The unchanged closed context, or no proof after a failed check or debit.
 */
export function closedLoopExecutionContext(
  program: MachineProgram,
  charge: ContextCharge,
  source: WholeProgram,
  budgetIdentity: object,
): ClosedExecutionContext | null {
  const analysis = loopAnalyses.get(budgetIdentity);
  if (analysis !== undefined) {
    if (analysis.program !== program || analysis.failed || analysis.finalized !== undefined)
      return null;
    let exhausted = false;
    const reserve = (amount: number) => {
      const paid = charge(amount);
      exhausted ||= !paid;
      return paid;
    };
    const previous = analysis.sources.get(source);
    if (previous?.cached !== undefined) {
      // These costs are provisional until the owning analysis's final check.
      // No mutable frontier is walked for each successive loop registration.
      return reserve(1) ? previous.cached.context : null;
    }
    const context = closedExecutionContext(program, reserve, source, budgetIdentity);
    if (context === null) {
      analysis.failed ||= !exhausted;
      return null;
    }
    const certificate = program.cycleStorage;
    const association =
      certificate === undefined ? undefined : resultBackingCertificateIdentity(certificate, source);
    if (
      previous !== undefined &&
      (certificate !== previous.certificate || association !== previous.association)
    ) {
      analysis.failed = true;
      return null;
    }
    if (previous === undefined) {
      const cached = captureLoopContext(program, reserve, source, budgetIdentity, context);
      if (cached === null) return null;
      // Protect final validation before a later loop can exhaust the allowance.
      // A refused registration never consumes an earlier loop's validation.
      if (cached !== undefined && !reserve(1 + cached.matches.work)) return null;
      analysis.sources.set(source, {
        certificate,
        association,
        ...(cached === undefined ? {} : { cached }),
      });
    }
    return context;
  }
  const cached = loopContexts.get(budgetIdentity)?.get(program)?.get(source);
  if (cached !== undefined) {
    if (!charge(1)) return null;
    if (
      program.cycleStorage !== cached.certificate ||
      resultBackingCertificateIdentity(cached.certificate, source) !== cached.association ||
      !cached.matches(charge)
    )
      return null;
    return cached.context;
  }
  const context = closedExecutionContext(program, charge, source, budgetIdentity);
  if (context === null) return null;
  const retained = captureLoopContext(program, charge, source, budgetIdentity, context);
  if (retained === null) return null;
  if (retained === undefined) return context;
  let programs = loopContexts.get(budgetIdentity);
  if (programs === undefined) {
    programs = new WeakMap();
    loopContexts.set(budgetIdentity, programs);
  }
  let sources = programs.get(program);
  if (sources === undefined) {
    sources = new Map();
    programs.set(program, sources);
  }
  sources.set(source, retained);
  return context;
}

/**
 * Capture only after full validation. Structural inability keeps the valid
 * context uncached; an unpaid reservation must still refuse it.
 */
function captureLoopContext(
  program: MachineProgram,
  charge: ContextCharge,
  source: WholeProgram,
  budgetIdentity: object,
  context: ClosedExecutionContext,
): LoopContextReuse | null | undefined {
  if (program.cycleStorage === undefined) return undefined;
  const proof = payments.get(budgetIdentity)?.get(program)?.get(source);
  const content = proof?.content;
  if (content === undefined) return undefined;
  if (!charge(1 + content.references.length)) return null;
  // A fallback source outside the machine observation still needs its full
  // separate certificate walk. It cannot borrow this smaller validation scope.
  if (!content.references.includes(source)) return undefined;
  const association = resultBackingCertificateIdentity(program.cycleStorage, source);
  if (association === undefined) return undefined;
  let exhausted = false;
  const matches = captureContextReuse(content, (amount) => {
    const paid = charge(amount);
    exhausted ||= !paid;
    return paid;
  });
  if (matches === null) return exhausted ? null : undefined;
  return { certificate: program.cycleStorage, association, matches, context };
}

/**
 * Start one unpublished loop-analysis interval. The first use validates and
 * captures complete dependencies and reserves their final validation; later
 * loops share those context dependencies without repeating the full observation.
 * @param program Exact placed input owned by this analysis.
 * @param budgetIdentity Actual finite allowance, shared by every registration.
 * @example beginLoopContextAnalysis(program, budget); // validate before publishing
 */
export function beginLoopContextAnalysis(program: MachineProgram, budgetIdentity: object): void {
  loopAnalyses.set(budgetIdentity, { program, sources: new Map(), failed: false });
}

/**
 * Validate shared mutable dependencies once at each result boundary, never for
 * each loop, within the bound prepaid during capture. Failure invalidates every
 * provisional reused proof. Later reads recheck; an earlier success cannot hide edits.
 * @param budgetIdentity The same allowance used for the unpublished registrations.
 * @returns Whether every shared proof still has its exact inputs and authority.
 * @example if (!validateLoopContextAnalysis(budget)) discardAllProvisionalResults();
 */
export function validateLoopContextAnalysis(budgetIdentity: object): boolean {
  const analysis = loopAnalyses.get(budgetIdentity);
  if (analysis === undefined) return true;
  if (analysis.finalized === false) return false;
  let valid = !analysis.failed;
  for (const [source, entry] of analysis.sources) {
    if (!valid) break;
    const cached = entry.cached;
    if (cached === undefined) continue;
    // This bounded validation was paid when the snapshot was retained. Each
    // public read rechecks that snapshot within the same finite bound; it must
    // not borrow from an allowance that later loop proofs may have exhausted.
    let remaining = 1 + cached.matches.work;
    const charge = (amount: number) => {
      remaining -= amount;
      return remaining >= 0;
    };
    valid =
      charge(1) &&
      analysis.program.cycleStorage === cached.certificate &&
      resultBackingCertificateIdentity(cached.certificate, source) === cached.association &&
      cached.matches(charge);
  }
  analysis.failed = !valid;
  analysis.finalized = valid;
  return valid;
}

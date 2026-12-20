import { createHash } from "node:crypto";
import {
  canCutOffSealedData,
  installSealedDataTestObserver,
  noteSealedDataObservation,
} from "../internal/sealed-data.js";
import type { StorageClosureCertificate } from "../storage/storage-types.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { storageInventoryHash } from "../storage/closure.js";
import type { StorageBinder, StorageInventory } from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";
import { validateMachineSourceFacts } from "./lower-state.js";
import { validFixedLoopFacts } from "../semantic/aggregate-place-proof.js";
import { validByteComplementFacts } from "./byte-value-availability.js";
import type {
  MachineLoweringInput,
  MachineLoweringResult,
  MachineProgram,
} from "./machine-types.js";

/** Private evidence is not a serialized program field or a public source contract. */
const LOWERING_EVIDENCE = Symbol("lowering-producer-evidence");

/** Content equality plus exact object membership; neither field confers producer authority. */
export interface MachineContentObservation {
  /** Streaming digest of the observed values, including Map and Set entries. */
  readonly fingerprint: string;
  /** Original objects/functions in traversal order, never copied machine graphs. */
  readonly references: readonly object[];
}

/**
 * An independent machine owner compared after the original lowering receipt passes.
 * Callers must compare the fingerprint, reference-array length and every reference
 * in traversal order against their original capture. A fingerprint alone is not enough.
 */
export interface RelatedMachineCheck {
  /** Actual bound and placed roots appended after the lowering receipt's original roots. */
  readonly programs: readonly [MachineProgram, MachineProgram];
  /** Compare the joint observation with this owner's original capture; it grants no authority. */
  readonly matches: (content: MachineContentObservation) => boolean;
}

/** One direct-lowering implementation with the compiler's existing call signature. */
type LoweringImplementation = (input: MachineLoweringInput) => MachineLoweringResult;

/** A real lowering producer and the only read-only checker accepting its private authority. */
export interface LoweringProducer {
  /** Run the captured implementation once and attach evidence only to a complete result. */
  readonly produce: LoweringImplementation;
  /** Check unchanged symbolic/binder/demand content and the permitted target-profile derivation. */
  readonly matches: (
    program: MachineProgram,
    binder: StorageBinder,
    inventory: StorageInventory,
    target: TargetProfile,
    related?: RelatedMachineCheck,
  ) => boolean;
}

/** Work is iterative because legal source/conversion chains need not fit the host call stack. */
type ContentWork =
  | { readonly kind: "value"; readonly value: unknown }
  | { readonly kind: "marker"; readonly value: string }
  | { readonly kind: "checkpoint" };

/** Flush small markers together after this many UTF-16 code units; never split a marker. */
const CONTENT_HASH_BATCH_UNITS = 64 * 1024;

/** Compare a complete receipt prefix synchronously, before later roots extend its references. */
interface ContentCheckpoint {
  readonly rootCount: number;
  readonly compare: (fingerprint: string, references: readonly object[]) => void;
}

/** Only an exact-reference comparison may replace an immutable subtree with its identity. */
type ContentObservationMode = "full" | "identity-bound";

/**
 * Observe only data supplied by the typed producer boundaries. This is comparison,
 * not semantic analysis, serialization, or a general sealing API. Maps/Sets and
 * object identity are explicit so empty JSON objects cannot hide changed evidence.
 * Private symbol fields are excluded: their owning validators retain authority.
 */
function observe(
  values: readonly unknown[],
  checkpoint?: ContentCheckpoint,
  mode: ContentObservationMode = "full",
): MachineContentObservation {
  const hash = createHash("sha256");
  const references: object[] = [];
  const seen = new Map<object, number>();
  const work: ContentWork[] = values
    .map((value): ContentWork => ({ kind: "value", value }))
    .reverse();
  if (checkpoint !== undefined) {
    if (values.length < checkpoint.rootCount)
      throw new Error("Incomplete lowering content observation");
    work.splice(values.length - checkpoint.rootCount, 0, { kind: "checkpoint" });
  }
  let pending = "";
  const marker = (value: string): void => {
    // An already large marker goes directly to the hash. Appending a
    // delimiter to a near-limit string must not introduce a string-size error.
    if (value.length >= CONTENT_HASH_BATCH_UNITS) {
      if (pending.length > 0) hash.update(pending);
      hash.update(value);
      hash.update(";");
      pending = "";
      return;
    }
    // JSON escapes lone surrogates in strings and keys. Preserve each complete
    // marker and its ASCII delimiter when combining the original UTF-8 updates.
    pending += `${value};`;
    if (pending.length >= CONTENT_HASH_BATCH_UNITS) {
      hash.update(pending);
      pending = "";
    }
  };
  try {
    while (work.length > 0) {
      const item = work.pop()!;
      if (item.kind === "checkpoint") {
        // Copy the streaming state, not the graph. The original receipt keeps
        // its exact digest and reference numbering while the joint walk continues.
        const prefix = hash.copy();
        if (pending.length > 0) prefix.update(pending);
        // The private comparison finishes before this array grows again. Its
        // current length is the exact receipt prefix, so no reference copy escapes.
        checkpoint?.compare(prefix.digest("hex"), references);
        continue;
      }
      if (item.kind === "marker") {
        marker(item.value);
        continue;
      }
      const value = item.value;
      if (value === null) {
        marker("null");
        continue;
      }
      if (typeof value === "undefined") {
        marker("undefined");
        continue;
      }
      if (typeof value === "string") {
        marker(`string:${JSON.stringify(value)}`);
        continue;
      }
      if (typeof value === "boolean") {
        marker(`boolean:${value}`);
        continue;
      }
      if (typeof value === "number") {
        marker(`number:${Object.is(value, -0) ? "-0" : String(value)}`);
        continue;
      }
      if (typeof value === "bigint") {
        marker(`bigint:${value.toString()}`);
        continue;
      }
      if (typeof value !== "object" && typeof value !== "function")
        throw new Error("Unsupported selected-machine evidence member");
      const known = seen.get(value);
      if (known !== undefined) {
        marker(`reference:${known}`);
        continue;
      }
      const index = references.length;
      seen.set(value, index);
      references.push(value);
      if (typeof value === "function") {
        marker(`function:${index}`);
        continue;
      }
      if (mode === "identity-bound" && canCutOffSealedData(value)) {
        // The reference was numbered above, before stopping. Parent digests
        // therefore retain their normal alias handling and exact identity check.
        marker(`sealed:${index}`);
        continue;
      }
      if (value instanceof Map) {
        const entries: readonly (readonly [unknown, unknown])[] = [...value.entries()];
        marker(`map:${index}:${entries.length}`);
        work.push({ kind: "marker", value: "end-map" });
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          work.push({ kind: "value", value: entries[i]![1] });
          work.push({ kind: "value", value: entries[i]![0] });
        }
        continue;
      }
      if (value instanceof Set) {
        const entries: readonly unknown[] = [...value.values()];
        marker(`set:${index}:${entries.length}`);
        work.push({ kind: "marker", value: "end-set" });
        for (let i = entries.length - 1; i >= 0; i -= 1)
          work.push({ kind: "value", value: entries[i] });
        continue;
      }
      if (Array.isArray(value)) {
        marker(`array:${index}:${value.length}`);
        work.push({ kind: "marker", value: "end-array" });
        for (let i = value.length - 1; i >= 0; i -= 1)
          work.push({ kind: "value", value: value[i] });
        continue;
      }
      const keys = Object.keys(value).sort();
      marker(`object:${index}:${keys.length}`);
      work.push({ kind: "marker", value: "end-object" });
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i]!;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (
          descriptor === undefined ||
          descriptor.get !== undefined ||
          descriptor.set !== undefined
        )
          throw new Error("Selected-machine evidence must contain data properties");
        const member: unknown = descriptor.value;
        work.push({ kind: "value", value: member });
        work.push({ kind: "marker", value: `key:${JSON.stringify(key)}` });
      }
    }
  } finally {
    // Track the unique original identities once per walk, including failed walks.
    // Ordinary tests and production have no per-object tracking call or insertion.
    if (process.env.NODE_ENV === "test") noteSealedDataObservation(references);
  }
  if (pending.length > 0) hash.update(pending);
  return Object.freeze({
    fingerprint: hash.digest("hex"),
    references: Object.freeze(references),
  });
}

// Registration audits use this same full walker, with first-consumer tracking
// suspended by the test guard. No backend dependency is introduced into the sealer.
installSealedDataTestObserver((value) => observe([value]));

/** Compare content and identity; same-size object/Set substitutions must not become a tie. */
function sameContent(left: MachineContentObservation, right: MachineContentObservation): boolean {
  return (
    left.fingerprint === right.fingerprint &&
    left.references.length === right.references.length &&
    left.references.every((reference, index) => reference === right.references[index])
  );
}

/**
 * Observe selected machine data, including nested operands and proof collections.
 * Ordinary reads remain full. A related receipt capture may use immutable leaves;
 * its paired owner must compare exact references as well as the content digest.
 * No source rule is inferred here; existing source/recipe/lifetime validators still govern it.
 * @param program Actual symbolic, bound or final machine object to observe without mutation.
 * @param secondProgram Optional related root sharing the same reference numbering and membership.
 * @param loweringProgram Original producer root whose receipt inputs lead a cross-owner observation.
 * @returns A bounded digest and identity membership, not an authority to accept a candidate.
 * @example const content = machineProgramContent(program);
 */
export function machineProgramContent(
  program: MachineProgram,
  secondProgram?: MachineProgram,
  loweringProgram?: MachineProgram,
): MachineContentObservation {
  if (loweringProgram !== undefined) {
    const evidence: unknown = Reflect.get(loweringProgram, LOWERING_EVIDENCE);
    if (!(evidence instanceof LoweringEvidence) || secondProgram === undefined)
      throw new Error("Missing lowering evidence for related machine observation");
    return evidence.observeWithMachines(loweringProgram, program, secondProgram);
  }
  return observe(secondProgram === undefined ? [program] : [program, secondProgram]);
}

/**
 * Observe a machine root with construction-sealed members represented by identity.
 * The owner must use this mode for both capture and checking, and compare the
 * fingerprint, reference count and every ordered reference. Unsealed children
 * remain fully observed; this supplies no producer or storage authority.
 * @param program Actual machine root whose current visible contents are checked.
 * @returns Identity-bound content for a paired exact-reference comparison.
 * @example const content = identityBoundMachineProgramContent(program);
 */
export function identityBoundMachineProgramContent(
  program: MachineProgram,
): MachineContentObservation {
  return observe([program], undefined, "identity-bound");
}

/** The allocation profile may reserve source ZP, but must retain all other target facts. */
function compatibleProfile(input: MachineLoweringInput, target: TargetProfile): boolean {
  const selected = input.profile;
  const { zeroPage: selectedZp, ram: selectedRam, ...selectedBudget } = selected.storage;
  const { zeroPage: targetZp, ram: targetRam, ...targetBudget } = target.storage;
  const members = ["id", "cpu", "machine", "serializer", "packager", "interrupts"] as const;
  // Shared members are already the same value. Different objects still need
  // their complete content compared: this boundary does not compare references.
  if (
    !members.every(
      (member) =>
        selected[member] === target[member] ||
        observe([selected[member]]).fingerprint === observe([target[member]]).fingerprint,
    ) ||
    JSON.stringify(selectedBudget) !== JSON.stringify(targetBudget) ||
    JSON.stringify(selectedRam) !== JSON.stringify(targetRam)
  )
    return false;
  return selectedZp.every((range) =>
    targetZp.some((outer) => range.start >= outer.start && range.end <= outer.end),
  );
}

/** Retain the same existing producer seals instead of creating another semantic authority. */
function validSourceEvidence(input: MachineLoweringInput): boolean {
  validateMachineSourceFacts(input);
  for (const [fn, facts] of input.sourceFacts?.functions ?? []) {
    if (
      facts.loops.some((loop) => !validFixedLoopFacts(loop)) ||
      facts.objects.rangeObservers.some((loop) => !validFixedLoopFacts(loop)) ||
      (facts.complements !== undefined &&
        !validByteComplementFacts(facts.complements, facts, input.profile.id)) ||
      facts.function !== fn
    )
      return false;
  }
  return true;
}

/** Object-local receipt; a private per-factory authority cannot be transplanted between producers. */
class LoweringEvidence {
  readonly #authority: object;
  readonly #input: MachineLoweringInput;
  readonly #inventory: StorageInventory;
  readonly #binder: StorageBinder;
  readonly #program: MachineProgram;
  readonly #content: MachineContentObservation;
  readonly #inventoryHash: string;

  /** Capture before exposing the returned root; no serialized candidate copy is retained. */
  constructor(
    authority: object,
    input: MachineLoweringInput,
    inventory: StorageInventory,
    binder: StorageBinder,
    program: MachineProgram,
  ) {
    this.#authority = authority;
    this.#input = input;
    this.#inventory = inventory;
    this.#binder = binder;
    this.#program = program;
    this.#inventoryHash = storageInventoryHash(inventory);
    this.#content = observe(this.#roots(), undefined, "identity-bound");
    Object.freeze(this);
  }

  /** One canonical root order defines both the original receipt and every later prefix check. */
  #roots() {
    return [this.#input, this.#inventory, this.#binder, this.#program] as const;
  }

  /** Capture comparison data only; the paired checker must still validate its original receipt. */
  observeWithMachines(
    symbolic: MachineProgram,
    bound: MachineProgram,
    placed: MachineProgram,
  ): MachineContentObservation {
    if (symbolic !== this.#program)
      throw new Error("Related machine observation belongs to another symbolic program");
    return observe([...this.#roots(), bound, placed], undefined, "identity-bound");
  }

  /** Only the paired checker has the original authority; copied markers fail root/content checks. */
  matches(
    authority: object,
    program: MachineProgram,
    binder: StorageBinder,
    inventory: StorageInventory,
    target: TargetProfile,
    related?: RelatedMachineCheck,
  ): boolean {
    const originalMembersMatch =
      authority === this.#authority &&
      program === this.#program &&
      binder === this.#binder &&
      inventory.program === this.#inventory.program &&
      storageInventoryHash(inventory) === this.#inventoryHash &&
      compatibleProfile(this.#input, target) &&
      validSourceEvidence(this.#input);
    if (!originalMembersMatch) return false;
    const roots = this.#roots();
    if (related === undefined)
      return sameContent(this.#content, observe(roots, undefined, "identity-bound"));
    let originalReceiptMatches = false;
    const content = observe(
      [...roots, ...related.programs],
      {
        rootCount: roots.length,
        compare: (fingerprint, references) => {
          originalReceiptMatches = sameContent(this.#content, { fingerprint, references });
        },
      },
      "identity-bound",
    );
    return originalReceiptMatches && related.matches(content);
  }
}

/**
 * Pair one actual lowering implementation with its private, read-only evidence checker.
 * Every invocation of this factory has different authority. Wrapping a forged implementation
 * cannot produce evidence accepted by the real compiler's separately captured checker.
 * Failures pass through unchanged; success replaces shallow roots only, never the nested graph.
 * @param implementation Existing synchronous direct-lowering implementation.
 * @returns Its producer and paired checker; receipt construction and authority stay private.
 * @example const pair = createLoweringProducer(lowerImplementation);
 */
export function createLoweringProducer(implementation: LoweringImplementation): LoweringProducer {
  const authority = Object.freeze({});
  const produce: LoweringImplementation = (input) => {
    const result = implementation(input);
    if (result.kind !== "complete") return result;
    try {
      const program: MachineProgram = { ...result.program };
      const evidence = new LoweringEvidence(
        authority,
        input,
        result.inventory,
        result.binder,
        program,
      );
      Object.defineProperty(program, LOWERING_EVIDENCE, { value: evidence });
      Object.freeze(program);
      return Object.freeze({ ...result, program });
    } catch {
      return Object.freeze({
        kind: "error",
        reason: "Selected lowering evidence could not be closed",
        source: null,
      });
    }
  };
  const matches: LoweringProducer["matches"] = (program, binder, inventory, target, related) => {
    try {
      const evidence: unknown = Reflect.get(program, LOWERING_EVIDENCE);
      return (
        evidence instanceof LoweringEvidence &&
        evidence.matches(authority, program, binder, inventory, target, related)
      );
    } catch {
      return false;
    }
  };
  return Object.freeze({ produce, matches });
}

/**
 * Observe a storage certificate together with the original source owning its proof records.
 * The existing observer covers nested Maps/Sets and exact object membership; this function
 * supplies comparison data only and cannot create producer authority or certify a relation.
 * @param certificate Actual provisional or final certificate, without copying its source graph.
 * @param source Original closed source used to validate the retained call occurrences.
 * @returns Content and identity observations using the same walker as machine provenance.
 * @example const content = storageProofContent(certificate, source);
 */
export function storageProofContent(
  certificate: StorageClosureCertificate,
  source: WholeProgram,
): MachineContentObservation {
  return observe([certificate, source]);
}

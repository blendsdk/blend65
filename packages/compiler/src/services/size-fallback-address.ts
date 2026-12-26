import { isDeepStrictEqual } from "node:util";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { retainFixedHighAddress } from "../machine/fixed-address-retention.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { OptimizationFacts } from "../machine/optimization-facts.js";
import { projectDiagnostic } from "../project/diagnostics.js";
import {
  literalResolver,
  ordinalBoundResolver,
  placeMayEscapeRoot,
  placeUses,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import type { SemanticOperation } from "../semantic/operations.js";
import { isPalKernalPrg } from "../target/profile.js";
import { sizeCostVector } from "./evidence.js";
import { closeCanonicalReference, closeCanonicalStorage } from "./size-selection.js";
import type { CanonicalReferenceOutcome, CheckedSourceInput } from "./size-selection.js";
import { validateSizeObservers } from "./size-observers.js";

/** An independently placed ordinary RAM byte is the only admitted raw observation. */
interface FixedInput {
  readonly operation: Extract<SemanticOperation, { kind: "memory-read" }>;
  readonly address: number;
  readonly object: string;
}

type Feasible = Extract<CanonicalReferenceOutcome, { kind: "feasible" }>;
/** Certification failures stay visible; an unproved or more expensive trial is declined. */
type Trial = Feasible | Extract<CanonicalReferenceOutcome, { kind: "failure" }> | null;

/** Contain every source path whose machine state or address could observe the rewrite. */
function fixedInput(checked: CheckedSourceInput): FixedInput | null {
  const { profile, program } = checked;
  if (
    !isPalKernalPrg(profile) ||
    (program.interruptRoutes?.length ?? 0) !== 0 ||
    program.roots.some(({ kind }) => kind === "interrupt" || kind === "callable")
  )
    return null;

  let result: FixedInput | null = null;
  const reached = new Set(program.reachableFunctions.map(bindingIdentityKey));
  const bodies = [
    ...program.semantic.globals,
    ...program.semantic.functions.filter(({ id }) => reached.has(bindingIdentityKey(id))),
  ];
  for (const body of bodies) {
    const definitions = valueDefinitions(body.blocks);
    const literal = literalResolver(definitions);
    const bound = ordinalBoundResolver(definitions, literal);
    for (const block of body.blocks)
      for (const operation of block.operations) {
        if (
          operation.kind === "memory-write" ||
          operation.kind === "cpu-control" ||
          operation.kind === "platform" ||
          operation.kind === "function-address" ||
          operation.kind === "embedded-address" ||
          operation.kind === "indirect-call" ||
          placeUses(operation).some((use) => placeMayEscapeRoot(use, bound))
        )
          return null;
        if (operation.kind !== "memory-read") continue;
        if (
          result !== null ||
          body.id !== program.semantic.main ||
          body.blocks.length !== 1 ||
          operation.width !== 1 ||
          !operation.volatile
        )
          return null;
        const value = literal(operation.address);
        if (value === undefined || value < 0x200n || value > BigInt(profile.packager.residentEnd))
          return null;
        const address = Number(value);
        const objects = program.semantic.globals.filter(
          ({ placement, type, storage, entry }) =>
            placement?.at === address &&
            type.kind === "scalar" &&
            type.name === "byte" &&
            storage === "module" &&
            entry === null,
        );
        if (objects.length !== 1) return null;
        result = { operation, address, object: bindingLabel("global", objects[0]!.id) };
      }
  }
  return result;
}

/** Check the actual raw byte and its one-byte object in each separately certified layout. */
function boundInput({ shared }: Feasible, { address, object, operation }: FixedInput): boolean {
  const { intervals, program } = shared.layout;
  const owners = intervals.filter(({ start, end }) => start <= address && end >= address);
  const [owner] = owners;
  if (
    owners.length !== 1 ||
    owner?.kind !== "bss" ||
    owner.id !== object ||
    owner.start !== address ||
    owner.end !== address
  )
    return false;
  const accesses = program.functions.flatMap((fn) =>
    fn.blocks.flatMap(({ instructions }) =>
      instructions.filter(({ observerOrigins }) =>
        observerOrigins?.some((origin) => origin.kind === "raw" && origin.operation === operation),
      ),
    ),
  );
  const [read] = accesses;
  return (
    accesses.length === 1 &&
    read?.opcode === "lda" &&
    read.mode === "absolute" &&
    read.operand?.kind === "absolute" &&
    read.operand.value === address
  );
}

/**
 * Try one X-retaining sibling when no transformed recipe already qualifies.
 * The baseline stays independently closed. The normal assembly and storage
 * handoffs run again, then the complete symbolic product must differ only by
 * the proved rewrite. In particular the fixed input cannot inspect moved code
 * or allocated storage in either layout.
 * @param checked Real checked input for both candidates.
 * @param reference Unmodified feasible fallback.
 * @param facts Optimization facts used to produce the reference.
 * @returns The smaller tuple, a terminal invariant failure, or null for a declined trial.
 * @example const candidate = tryRetainedAddressFallback(checked, reference, facts);
 */
export function tryRetainedAddressFallback(
  checked: CheckedSourceInput,
  reference: Feasible,
  facts: OptimizationFacts,
): Trial {
  const read = fixedInput(checked);
  if (read === null || !boundInput(reference, read)) return null;
  const original = reference.checked.lowered;
  const { startup, functions } = original.program;
  const expected = retainFixedHighAddress(
    functions,
    startup,
    original.inventory.requests,
    checked.profile.cpu,
    bindingIdentityKey(checked.program.semantic.main),
  );
  if (expected === functions) return null;
  const lowered = closeCanonicalStorage(checked, { ...facts, retainFixedHighAddress: true });
  if (lowered.kind === "failure") return lowered;
  if (lowered.kind !== "complete") return null;
  const next = lowered.value.lowered.program;
  if (
    !isDeepStrictEqual(next.functions, expected) ||
    !isDeepStrictEqual(next.startup, startup) ||
    !isDeepStrictEqual(next.data, original.program.data) ||
    !isDeepStrictEqual(next.certifiedStorage, original.program.certifiedStorage)
  )
    return null;
  const candidate = closeCanonicalReference(lowered.value, true);
  if (candidate.kind === "failure") return candidate;
  if (candidate.kind !== "feasible" || !boundInput(candidate, read)) return null;
  const observers = validateSizeObservers({
    checked,
    reference: candidate,
    candidate: { lowered: candidate.checked.lowered, shared: candidate.shared },
  });
  if (observers.kind === "error")
    return {
      kind: "failure",
      failure: {
        kind: "failure",
        category: "compiler",
        diagnostics: [projectDiagnostic("COMPILER_INCOMPLETE", observers.reason, observers.source)],
      },
    };
  if (observers.kind !== "complete") return null;
  const cost = ({ shared }: Feasible) =>
    sizeCostVector(shared.layout, shared.certificate.certificate);
  const before = cost(reference);
  const after = cost(candidate);
  return after.programBytes < before.programBytes &&
    after.resources.every(({ id, value }) =>
      before.resources.some((resource) => resource.id === id && resource.value >= value),
    )
    ? candidate
    : null;
}

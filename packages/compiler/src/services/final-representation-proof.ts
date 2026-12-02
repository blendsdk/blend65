import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { C64LayoutResult } from "../layout/c64-layout.js";
import { C64_STARTUP_STATE_ID } from "../layout/startup.js";
import { bindingLabel } from "../machine/lower-control.js";
import { projectDiagnostic } from "../project/diagnostics.js";
import type { ProjectDiagnostic } from "../project/types.js";
import { valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { terminalBooleanArguments, terminalRamBranches } from "../semantic/block-index-terminal.js";
import type { FinalPlacementProof } from "../semantic/final-placement-proof.js";
import { interruptRetainedBlocks } from "../semantic/interrupt-context-walk.js";
import type {
  CallOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticGlobal,
  SemanticOperation,
  TerminalRamPlacementCheck,
  ValueId,
} from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageClosureResult } from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";
import { validateFinalCallableProof } from "./final-callable-proof.js";

type CompleteLayout = Extract<C64LayoutResult, { readonly kind: "complete" }>;
type ClosedStorage = Extract<StorageClosureResult, { readonly kind: "complete" }>;
type SourceBody = SemanticFunction | SemanticGlobal;

/** A source root or one exact direct call whose literal arguments are known. */
interface SourceEntry {
  readonly key: string;
  readonly call?: CallOperation;
  readonly inputs?: readonly (boolean | undefined)[];
}

/** Source refusal specific to a representation whose generated memory overlaps a raw store. */
interface TerminalRamOverlap {
  /** Distinguish an occupied-address conflict from a lost callable proof. */
  readonly kind: "terminal-ram-overlap";
  /** Selected generated interval covering the literal destination. */
  readonly objectId: string;
  /** Source error at the raw store. */
  readonly diagnostics: readonly ProjectDiagnostic[];
}

/**
 * Find the recorded writes reached from the source roots. A write belongs to
 * the call that supplied the selector, even if other calls use the same code.
 */
function reachableTerminalWrites(
  program: WholeProgram,
  bodies: ReadonlyMap<string, SourceBody>,
  recorded: readonly TerminalRamPlacementCheck[],
): ReadonlySet<TerminalRamPlacementCheck> {
  const { semantic } = program;
  const selectors = new Set(recorded.map(({ selector }) => selector));
  const byCall = new Map<CallOperation, TerminalRamPlacementCheck[]>();
  for (const check of recorded) {
    const calls = byCall.get(check.call);
    if (calls === undefined) byCall.set(check.call, [check]);
    else calls.push(check);
  }
  const pending: SourceEntry[] = program.roots
    .filter((root) => root.kind === "callable" || root.kind === "interrupt")
    .map((root) => ({ key: bindingIdentityKey(root.function) }));
  // A nonreturning initializer stops startup before later initializers or main.
  for (const binding of [...semantic.initializerOrder, semantic.main]) {
    const key = bindingIdentityKey(binding);
    pending.push({ key });
    if (program.interruptOwnership?.returningBodies?.get(key) === false) break;
  }
  const visited = new Map<string | CallOperation, Set<string>>();
  const activeSelectors = new Set<SemanticOperation>();
  const reachedWrites = new Set<TerminalRamPlacementCheck>();
  // Per call site, literals never change and at most one copied guard varies.
  // This keeps the walk bounded even when several callers share the same body.
  while (pending.length > 0) {
    const { key, call, inputs = [] } = pending.pop()!;
    const entry = call ?? key;
    const signature = inputs
      .map((value) => (value === undefined ? "?" : value ? "1" : "0"))
      .join("");
    const seen = visited.get(entry);
    if (seen?.has(signature)) continue;
    if (seen === undefined) visited.set(entry, new Set([signature]));
    else seen.add(signature);
    const body = bodies.get(key);
    if (body === undefined) continue;
    const definitions = valueDefinitions(body.blocks);
    const parameters =
      "parameters" in body ? body.parameters.map(({ id }) => bindingIdentityKey(id)) : [];
    const { choices } = terminalRamBranches(body.blocks, definitions, parameters, inputs);
    const stores = (call === undefined ? undefined : byCall.get(call)) ?? [];
    for (const choice of choices) {
      for (const block of executableBlocks(program, body, choice.branches)) {
        for (const operation of block.operations) {
          if (selectors.has(operation)) activeSelectors.add(operation);
          if (operation.kind === "memory-write")
            for (const check of stores) if (operation === check.write) reachedWrites.add(check);
          if (operation.kind === "call") {
            pending.push({
              key: bindingIdentityKey(operation.callee),
              call: operation,
              inputs: terminalBooleanArguments(operation, definitions, choice.parameters),
            });
          } else if (operation.kind === "indirect-call") {
            for (const target of program.indirectTargets?.get(operation) ?? [])
              pending.push({ key: bindingIdentityKey(target) });
          }
        }
      }
    }
  }
  return new Set([...reachedWrites].filter(({ selector }) => activeSelectors.has(selector)));
}

/**
 * Project proved guard edges for validation, then reuse nonreturning-call
 * trimming. Published machine code never sees the projected blocks.
 */
function executableBlocks(
  program: WholeProgram,
  body: SourceBody,
  conditions: ReadonlyMap<ValueId, boolean>,
): readonly SemanticBlock[] {
  if (conditions.size === 0) return interruptRetainedBlocks(body, program);
  const blocks = body.blocks.map((block): SemanticBlock => {
    const end = block.terminator;
    if (end.kind !== "branch") return block;
    const selected = conditions.get(end.condition);
    if (selected === undefined) return block;
    return {
      ...block,
      terminator: { kind: "jump", target: selected ? end.whenTrue : end.whenFalse },
    };
  });
  return interruptRetainedBlocks({ ...body, blocks }, program);
}

/** Check the selected ownership map, where even generated return code can observe a raw store. */
function terminalRamOverlap(
  program: WholeProgram,
  layout: CompleteLayout,
): TerminalRamOverlap | null {
  const writes = program.semantic.terminalRamWrites;
  if (writes === undefined || writes.length === 0) return null;
  const globals = new Set(program.semantic.globals.map(({ id }) => bindingLabel("global", id)));
  const generated = new Set(
    layout.program.data
      .filter(({ id, kind }) => kind !== "asset" && !globals.has(id))
      .map(({ id }) => id),
  );
  const owned = layout.intervals.filter(
    ({ id, kind }) => kind === "stub" || kind === "code" || kind === "sfa" || generated.has(id),
  );
  const overlaps = writes.flatMap((check) => {
    const conflict = owned.find(({ start, end }) => start <= check.address && check.address <= end);
    return conflict === undefined ? [] : [{ check, conflict }];
  });
  if (overlaps.length === 0) return null;
  const bodies = new Map(
    [...program.semantic.globals, ...program.semantic.functions].map((body) => [
      bindingIdentityKey(body.id),
      body,
    ]),
  );
  const active = reachableTerminalWrites(
    program,
    bodies,
    overlaps.map(({ check }) => check),
  );
  for (const { check, conflict } of overlaps) {
    if (!active.has(check)) continue;
    const { write, address } = check;
    const owner =
      conflict.id === C64_STARTUP_STATE_ID
        ? "compiler-owned startup state used for caller restoration"
        : "compiler-owned storage";
    return {
      kind: "terminal-ram-overlap",
      objectId: conflict.id,
      diagnostics: [
        projectDiagnostic(
          "E10273",
          `Cannot place 'raw memory write' — destination $${address.toString(16).toUpperCase().padStart(4, "0")} overlaps ${owner}`,
          write.span,
          null,
          [],
          "Use a free address or write to a declared object instead.",
        ),
      ],
    };
  }
  return null;
}

/**
 * Validate placement-dependent source proofs on the exact representation about to be accepted.
 * The typed callable proof and the otherwise terminal RAM stores both depend on actual addresses.
 */
export function validateFinalRepresentation(
  program: WholeProgram,
  profile: TargetProfile,
  layout: CompleteLayout,
  certificate: ClosedStorage,
): FinalPlacementProof | TerminalRamOverlap {
  return (
    terminalRamOverlap(program, layout) ??
    validateFinalCallableProof(program, profile, layout, certificate)
  );
}

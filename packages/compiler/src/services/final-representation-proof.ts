import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { C64LayoutResult } from "../layout/c64-layout.js";
import { C64_STARTUP_STATE_ID } from "../layout/startup.js";
import { bindingLabel } from "../machine/lower-control.js";
import { projectDiagnostic, sortDiagnostics } from "../project/diagnostics.js";
import type { ProjectDiagnostic } from "../project/types.js";
import {
  literalResolver,
  rawAccessFootprint,
  rawAddressBoundResolver,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import { terminalBooleanArguments, terminalRamBranches } from "../semantic/block-index-terminal.js";
import type { FinalPlacementProof } from "../semantic/final-placement-proof.js";
import { interruptRetainedBlocks } from "../semantic/interrupt-context-walk.js";
import type {
  CallOperation,
  IndirectCallOperation,
  MemoryWriteOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticGlobal,
  SemanticOperation,
  TerminalRamPlacementCheck,
  ValueId,
} from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageClosureResult, StorageRange } from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";
import { validateFinalCallableProof } from "./final-callable-proof.js";

type CompleteLayout = Extract<C64LayoutResult, { readonly kind: "complete" }>;
type ClosedStorage = Extract<StorageClosureResult, { readonly kind: "complete" }>;
type SourceBody = SemanticFunction | SemanticGlobal;
type SourceCall = CallOperation | IndirectCallOperation;

/** A source write with bounded inclusive starts and the corresponding accessed bytes. */
interface ProvedRawWrite {
  /** Original source operation, including the full intrinsic-call span. */
  readonly operation: MemoryWriteOperation;
  /** Conservative set of possible start addresses. */
  readonly starts: readonly StorageRange[];
  /** Conservative set of all bytes touched by those starts. */
  readonly footprint: readonly StorageRange[];
}

/** A source root or one call/target alternative whose literal arguments are known. */
interface SourceEntry {
  readonly key: string;
  readonly call?: SourceCall;
  readonly inputs?: readonly (boolean | undefined)[];
}

/** Possible warning-only entries through installed handlers and opaque numeric addresses. */
interface RawWriteEntryEvidence {
  readonly handlersByInstallation: ReadonlyMap<SemanticOperation, readonly string[]>;
  readonly retainedFunctions: readonly SourceEntry[];
  readonly retainedHandlers: readonly SourceEntry[];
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

/** Initializers enter in order; an initializer that cannot return prevents startup from reaching main. */
function startupBodies(program: WholeProgram): readonly string[] {
  const { semantic } = program;
  const reached: string[] = [];
  for (const binding of [...semantic.initializerOrder, semantic.main]) {
    const key = bindingIdentityKey(binding);
    reached.push(key);
    if (program.interruptOwnership?.returningBodies?.get(key) === false) break;
  }
  return reached;
}

/** Erasing a callable to a machine address can expose an entry with unknown arguments. */
function erasedCallableEntries(
  operation: SemanticOperation,
  definitions: ReadonlyMap<ValueId, SemanticOperation>,
  evidence: RawWriteEntryEvidence,
): readonly SourceEntry[] {
  // A representation-preserving cast can leave a callable-typed value at a
  // numeric consumer without emitting a conversion operation of its own.
  let value: ValueId;
  if (operation.kind === "memory-write") value = operation.value;
  else if (
    (operation.kind === "convert" || operation.kind === "store") &&
    operation.type.kind === "scalar" &&
    operation.type.name === "word"
  ) {
    value = operation.kind === "convert" ? operation.operand : operation.value;
  } else return [];
  let source = definitions.get(value);
  // An opaque consumer can assemble the two address bytes after separate stores.
  while (
    source?.kind === "convert" ||
    (source?.kind === "unary" && (source.operator === "lo" || source.operator === "hi"))
  ) {
    source = definitions.get(source.operand);
  }
  if (source?.kind === "function-address") return [{ key: bindingIdentityKey(source.function) }];
  if (source === undefined || !("type" in source)) return [];
  if (source.type.kind === "function") return evidence.retainedFunctions;
  return source.type.kind === "interrupt-handler" ? evidence.retainedHandlers : [];
}

/**
 * Walk source entries with the existing Boolean and nonreturning-call proofs.
 * Per direct call site, literals never change and at most one copied guard
 * varies. Unproved edges stay reachable without conflating different callers.
 */
function* reachedSourceEntries(
  program: WholeProgram,
  pending: SourceEntry[],
  rawEvidence?: RawWriteEntryEvidence,
) {
  const bodies = new Map(
    [...program.semantic.globals, ...program.semantic.functions].map((body) => [
      bindingIdentityKey(body.id),
      body,
    ]),
  );
  pending.push(...startupBodies(program).map((key) => ({ key })));
  const visited = new Map<string | SourceCall, Set<string>>();
  const bodyDefinitions = new Map<string, ReturnType<typeof valueDefinitions>>();
  while (pending.length > 0) {
    const { key, call, inputs = [] } = pending.pop()!;
    const entry = call ?? key;
    const signature = `${key}:${inputs.map((value) => (value === undefined ? "?" : value ? "1" : "0")).join("")}`;
    const seen = visited.get(entry);
    if (seen?.has(signature)) continue;
    if (seen === undefined) visited.set(entry, new Set([signature]));
    else seen.add(signature);
    const body = bodies.get(key);
    if (body === undefined) continue;
    const definitions = bodyDefinitions.get(key) ?? valueDefinitions(body.blocks);
    bodyDefinitions.set(key, definitions);
    const parameters =
      "parameters" in body ? body.parameters.map(({ id }) => bindingIdentityKey(id)) : [];
    const { choices } = terminalRamBranches(body.blocks, definitions, parameters, inputs);
    for (const choice of choices) {
      const blocks = executableBlocks(program, body, choice.branches);
      yield { call, blocks, definitions };
      for (const block of blocks) {
        for (const operation of block.operations) {
          if (operation.kind === "call") {
            pending.push({
              key: bindingIdentityKey(operation.callee),
              call: operation,
              inputs: terminalBooleanArguments(operation, definitions, choice.parameters),
            });
          } else if (operation.kind === "indirect-call") {
            for (const target of program.indirectTargets?.get(operation) ?? []) {
              const key = bindingIdentityKey(target);
              // The terminal-layout check has always treated indirect arguments
              // as unknown. Only the warning uses their copied Boolean facts.
              pending.push(
                rawEvidence === undefined
                  ? { key }
                  : {
                      key,
                      call: operation,
                      inputs: terminalBooleanArguments(operation, definitions, choice.parameters),
                    },
              );
            }
          }
          if (rawEvidence !== undefined) {
            for (const handler of rawEvidence.handlersByInstallation.get(operation) ?? [])
              pending.push({ key: handler });
            for (const entry of erasedCallableEntries(operation, definitions, rawEvidence))
              pending.push(entry);
          }
        }
      }
    }
  }
}

/**
 * Find the recorded terminal writes reached from the source roots. A write belongs
 * to the call that supplied the selector, even if other calls use the same code.
 */
function reachableTerminalWrites(
  program: WholeProgram,
  recorded: readonly TerminalRamPlacementCheck[],
): ReadonlySet<TerminalRamPlacementCheck> {
  const selectors = new Set(recorded.map(({ selector }) => selector));
  const byCall = new Map<CallOperation, TerminalRamPlacementCheck[]>();
  for (const check of recorded) {
    const calls = byCall.get(check.call);
    if (calls === undefined) byCall.set(check.call, [check]);
    else calls.push(check);
  }
  const pending = program.roots
    .filter((root) => root.kind === "callable" || root.kind === "interrupt")
    .map((root) => ({ key: bindingIdentityKey(root.function) }));
  const activeSelectors = new Set<SemanticOperation>();
  const reachedWrites = new Set<TerminalRamPlacementCheck>();
  for (const { call, blocks } of reachedSourceEntries(program, pending)) {
    const stores = (call?.kind === "call" ? byCall.get(call) : undefined) ?? [];
    for (const { operations } of blocks) {
      for (const operation of operations) {
        if (selectors.has(operation)) activeSelectors.add(operation);
        if (operation.kind === "memory-write")
          for (const check of stores) if (operation === check.write) reachedWrites.add(check);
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

/** Selected generated code, data and certified homes; source objects and load padding are separate. */
function compilerOwnedIntervals(program: WholeProgram, layout: CompleteLayout) {
  const globals = new Set(program.semantic.globals.map(({ id }) => bindingLabel("global", id)));
  const generated = new Set(
    layout.program.data
      .filter(({ id, kind }) => kind !== "asset" && !globals.has(id))
      .map(({ id }) => id),
  );
  return layout.intervals.filter(
    ({ id, kind }) => kind === "stub" || kind === "code" || kind === "sfa" || generated.has(id),
  );
}

/** Join adjacent intervals so a proof can cover neighbors with different storage owners. */
function mergeAddressRanges(ranges: readonly StorageRange[]): readonly StorageRange[] {
  const merged: StorageRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous !== undefined && range.start <= previous.end + 1)
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, range.end) };
    else merged.push(range);
  }
  return merged;
}

/** Project the allowed starting addresses of a word that hits either byte of an owned range. */
function wordStarts(bytes: readonly StorageRange[]): readonly StorageRange[] {
  return mergeAddressRanges(
    bytes.flatMap(({ start, end }) =>
      start === 0
        ? [
            { start, end },
            { start: 0xffff, end: 0xffff },
          ]
        : [{ start: start - 1, end }],
    ),
  );
}

/** Every start must hit an owned byte; intersecting only the written footprint cannot prove this. */
function allStartsCollide(
  starts: readonly StorageRange[],
  covering: readonly StorageRange[],
): boolean {
  return starts.every(({ start, end }) =>
    covering.some((range) => range.start <= start && end <= range.end),
  );
}

/** The current C64 resident and zero-page windows exclude the CPU port and banked device I/O. */
function privateRamWindows(profile: TargetProfile): readonly StorageRange[] {
  return [...profile.storage.zeroPage, ...profile.storage.ram];
}

/**
 * Gather proved start ranges that could collide with private storage. A word start
 * qualifies for this prefilter when either accessed byte falls in the target RAM windows.
 * @param program Original source and its closed call and interrupt facts.
 * @param profile Target whose RAM windows bound possible private storage.
 */
export function provedRawWrites(
  program: WholeProgram,
  profile: TargetProfile,
): readonly ProvedRawWrite[] {
  const ram = mergeAddressRanges(privateRamWindows(profile));
  const words = wordStarts(ram);
  // An interrupt body may be retained by an address or by an installation
  // that cannot run. A reachable typed installation makes its entry possible.
  const handlers = new Map<SemanticOperation, string[]>();
  for (const { installation, handler } of program.interruptRoutes ?? []) {
    const key = bindingIdentityKey(handler);
    const entries = handlers.get(installation);
    if (entries === undefined) handlers.set(installation, [key]);
    else entries.push(key);
  }
  const retainedFunctions = program.roots
    .filter((root) => root.kind === "callable")
    .map((root) => ({ key: bindingIdentityKey(root.function) }));
  const reachable = new Set(program.reachableFunctions.map(bindingIdentityKey));
  const retainedHandlers = program.semantic.functions
    .filter((body) => body.entryKind === "interrupt" && reachable.has(bindingIdentityKey(body.id)))
    .map((body) => ({ key: bindingIdentityKey(body.id) }));
  const seen = new Set<MemoryWriteOperation>();
  const writes: ProvedRawWrite[] = [];
  for (const { blocks, definitions } of reachedSourceEntries(program, [], {
    handlersByInstallation: handlers,
    retainedFunctions,
    retainedHandlers,
  })) {
    const operations = blocks.flatMap(({ operations }) =>
      operations.filter((operation) => operation.kind === "memory-write"),
    );
    if (operations.length === 0) continue;
    const literal = literalResolver(definitions);
    const bound = rawAddressBoundResolver(definitions, literal);
    for (const operation of operations) {
      if (seen.has(operation)) continue;
      seen.add(operation);
      const starts = rawAccessFootprint({ ...operation, width: 1 }, definitions, literal, bound);
      if (starts === null || !allStartsCollide(starts, operation.width === 1 ? ram : words))
        continue;
      const footprint = rawAccessFootprint(operation, definitions, literal, bound);
      if (footprint !== null) writes.push({ operation, starts, footprint });
    }
  }
  return writes;
}

/** Intersect inclusive address sets, so the diagnostic names only bytes this write can overwrite. */
function intersectAddressRanges(
  left: readonly StorageRange[],
  right: readonly StorageRange[],
): readonly StorageRange[] {
  return left.flatMap((first) =>
    right.flatMap((second) => {
      const start = Math.max(first.start, second.start);
      const end = Math.min(first.end, second.end);
      return start <= end ? [{ start, end }] : [];
    }),
  );
}

/** Print one address consistently in single-byte and range diagnostics. */
function cpuAddress(value: number): string {
  return `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
}

/**
 * Report warnings from the accepted layout only, with no influence on layout or code selection.
 * @param program Original source behind the layout under test.
 * @param profile Target whose memory windows apply to that layout.
 * @param layout Selected layout, including the re-closed function homes.
 * @param writes Optional address proofs collected for this exact program and profile.
 */
export function rawWriteOwnershipWarnings(
  program: WholeProgram,
  profile: TargetProfile,
  layout: CompleteLayout,
  writes = provedRawWrites(program, profile),
): readonly ProjectDiagnostic[] {
  if (writes.length === 0) return [];
  const owned = mergeAddressRanges(
    intersectAddressRanges(privateRamWindows(profile), compilerOwnedIntervals(program, layout)),
  );
  const words = wordStarts(owned);
  const diagnostics: ProjectDiagnostic[] = [];
  for (const { operation, starts, footprint } of writes) {
    if (!allStartsCollide(starts, operation.width === 1 ? owned : words)) continue;
    const ranges = mergeAddressRanges(intersectAddressRanges(footprint, owned))
      .map(({ start, end }) =>
        start === end ? cpuAddress(start) : `${cpuAddress(start)}–${cpuAddress(end)}`,
      )
      .join(", ");
    diagnostics.push(
      Object.freeze({
        ...projectDiagnostic(
          "W10213",
          `Raw memory write overlaps compiler-private storage at ${ranges}`,
          operation.span,
        ),
        severity: "warning",
      }),
    );
  }
  return sortDiagnostics(diagnostics);
}

/** Check the selected ownership map, where even generated return code can observe a raw store. */
function terminalRamOverlap(
  program: WholeProgram,
  layout: CompleteLayout,
): TerminalRamOverlap | null {
  const writes = program.semantic.terminalRamWrites;
  if (writes === undefined || writes.length === 0) return null;
  const owned = compilerOwnedIntervals(program, layout);
  const overlaps = writes.flatMap((check) => {
    const conflict = owned.find(({ start, end }) => start <= check.address && check.address <= end);
    return conflict === undefined ? [] : [{ check, conflict }];
  });
  if (overlaps.length === 0) return null;
  const active = reachableTerminalWrites(
    program,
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
          `Cannot place 'raw memory write' — destination ${cpuAddress(address)} overlaps ${owner}`,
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

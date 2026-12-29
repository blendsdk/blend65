import { occupiesNoBytes } from "../layout/c64-layout-continuation.js";
import type { CompleteC64Layout } from "../artifacts/acme-validate.js";
import {
  machineFunctionSegments,
  sameSpan,
  singleVisitMachineEntry,
  unusedParameterAtEntry,
} from "./debug-machine-ranges.js";
import {
  capturedByteLocations,
  guardMaterializationStart,
  privateHomeAvailability,
  retainedByteCaptureLocations,
  retainedIndexDebugStarts,
} from "./debug-storage-locations.js";
import { c64InterruptEntryLabel } from "../machine/lower-c64-interrupt.js";
import { actorPublicationShape } from "../machine/actor-publication-shape.js";
import { inputGuardShape } from "../machine/input-guard-shape.js";
import { acmeLabelName, acmeLabelNames } from "../artifacts/acme-labels.js";
import type { EvidenceRecord } from "../artifacts/evidence-types.js";
import type { ResidentAsset, ScalarAsset } from "../assets/asset-types.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { SCALAR_TYPES } from "../frontend/constants.js";
import { canonicalEvidenceJson } from "../artifacts/evidence-validation.js";
import type { BindingId, SemanticType } from "../frontend/semantic-types.js";
import type { ProjectSnapshot, SourceSpan } from "../project/types.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { IndirectTargetSets } from "../semantic/function-targets.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import {
  interruptExecutedBlocks,
  interruptMaterializations,
} from "../semantic/interrupt-context-facts.js";
import type { StorageClosureCertificate, StorageInventory } from "../storage/storage-types.js";

/** Records derived from final compiler state for the indexed debug sidecar. */
export interface DerivedDebugRecords {
  /** Selected machine address spaces. */
  readonly addressSpaces: readonly EvidenceRecord[];
  /** Reachable source functions. */
  readonly functions: readonly EvidenceRecord[];
  /** Entry and finite source-call contexts. */
  readonly contexts: readonly EvidenceRecord[];
  /** Source and generated symbols with reverse location indexes. */
  readonly symbols: readonly EvidenceRecord[];
  /** Final symbol availability records. */
  readonly locations: readonly EvidenceRecord[];
  /** Reconciled machine ranges. */
  readonly ranges: readonly EvidenceRecord[];
  /** Actual applied optimization records for the selected mode. */
  readonly optimizations: readonly EvidenceRecord[];
}

interface DebugDerivationInput {
  readonly snapshot: ProjectSnapshot;
  readonly program: WholeProgram;
  readonly inventory: StorageInventory;
  readonly certificate: StorageClosureCertificate;
  readonly layout: CompleteC64Layout;
}

/** Return the stable debug identity of one reachable source function. */
export function functionName(fn: SemanticFunction): string {
  return `${fn.id.sourceId}::${fn.name ?? bindingIdentityKey(fn.id)}`;
}

/** Return the stable debug identity of one source global. */
export function globalName(binding: BindingId): string {
  return `global::${bindingIdentityKey(binding)}`;
}

/** Return the stable debug identity of one selected asset. */
export function assetSymbolName(assetId: string): string {
  return `asset::${assetId}`;
}

/** Compare stable UTF-8 identities without locale-dependent ordering. */
export function compareText(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

/** A source span as published: its place in the source table and its byte range. */
type IndexedSpan = {
  readonly sourceIndex: number;
  readonly startByte: number;
  readonly endByte: number;
};

/** Convert a source span to its exact source-table index. */
function indexedSpan(span: SourceSpan, sourceIndexes: ReadonlyMap<string, number>): IndexedSpan {
  const sourceIndex = sourceIndexes.get(span.sourceId);
  if (sourceIndex === undefined) throw new Error("Debug source span has no source inventory entry");
  return Object.freeze({ sourceIndex, startByte: span.start, endByte: span.end });
}

/** Whether two published spans share source text. */
function overlaps(left: IndexedSpan, right: IndexedSpan): boolean {
  return (
    left.sourceIndex === right.sourceIndex &&
    left.startByte < right.endByte &&
    right.startByte < left.endByte
  );
}

/** Render the exact represented semantic type using a valid canonical spelling. */
function typeText(type: SemanticType): string {
  if (type.kind === "scalar") return type.name;
  if (type.kind === "array") {
    const element = typeText(type.element);
    return `${type.element.kind === "function" ? `(${element})` : element}[${type.length}]`;
  }
  if (type.kind === "enum") return type.name;
  if (type.kind === "function")
    return `fn(${type.parameters
      .map(
        ({ type: parameter, readonly, outerUnsized }) =>
          `${readonly ? "const " : ""}${outerUnsized && parameter.kind === "array" ? `${typeText(parameter.element)}[]` : typeText(parameter)}`,
      )
      .join(", ")}): ${typeText(type.returnType)}`;
  if (type.kind === "interrupt-handler") return "interrupt-handler";
  return `Struct_${Buffer.from(bindingIdentityKey(type.binding), "utf8").toString("hex")}`;
}

/** Return outer array extents in the same order as the canonical type spelling. */
function typeShape(type: SemanticType): readonly number[] {
  return type.kind === "array"
    ? Object.freeze([...typeShape(type.element), type.length])
    : Object.freeze([]);
}

/** Return the exact in-memory width of one semantic value. */
function typeBytes(type: SemanticType): number {
  if (type.kind === "array" || type.kind === "struct") return type.size;
  if (type.kind === "function" || type.kind === "interrupt-handler") return 2;
  if (type.kind === "enum") return 1;
  if (type.name === "void") return 0;
  return type.name === "word" || type.name === "sword" ? 2 : 1;
}

/** Return the exact selected byte length of one final machine function. */
export function machineFunctionRange(fn: CompleteC64Layout["program"]["functions"][number]): {
  readonly start: number;
  readonly end: number;
} {
  const start = fn.origin;
  if (start === undefined) throw new Error("Final machine function has no origin");
  let end = start;
  for (const block of fn.blocks) {
    if (block.origin === undefined) throw new Error("Final machine block has no origin");
    let bytes = block.instructions.reduce((sum, instruction) => sum + instruction.cost.bytes, 0);
    const terminator = block.terminator;
    if (terminator.kind === "branch") bytes += 2;
    else if (terminator.kind === "long-branch") bytes += 5;
    else if (terminator.kind === "jump") bytes += 3;
    else if (terminator.kind === "return") bytes += terminator.cost?.bytes ?? 1;
    end = Math.max(end, block.origin + bytes);
  }
  if (end <= start) throw new Error("Final machine function has no emitted range");
  return Object.freeze({ start, end });
}

/** Return the exact selected byte range of one final machine block. */
export function machineBlockRange(
  block: CompleteC64Layout["program"]["functions"][number]["blocks"][number],
): { readonly start: number; readonly end: number } {
  if (block.origin === undefined) throw new Error("Final machine block has no origin");
  let bytes = block.instructions.reduce((sum, instruction) => sum + instruction.cost.bytes, 0);
  const terminator = block.terminator;
  if (terminator.kind === "branch") bytes += 2;
  else if (terminator.kind === "long-branch") bytes += 5;
  else if (terminator.kind === "jump") bytes += 3;
  else if (terminator.kind === "return") bytes += terminator.cost?.bytes ?? 1;
  if (bytes <= 0) throw new Error("Final machine block has no emitted range");
  return Object.freeze({ start: block.origin, end: block.origin + bytes });
}

/** Return every source call edge, including each finite indirect candidate. */
function callsIn(
  fn: Pick<SemanticFunction, "blocks">,
  indirectTargets: IndirectTargetSets | undefined,
): readonly { readonly callee: BindingId; readonly span: SourceSpan }[] {
  return Object.freeze(
    fn.blocks.flatMap((block) =>
      block.operations.flatMap((operation) => {
        if (operation.kind === "call") return [{ callee: operation.callee, span: operation.span }];
        if (operation.kind !== "indirect-call") return [];
        return (indirectTargets?.get(operation) ?? []).map((callee) => ({
          callee,
          span: operation.span,
        }));
      }),
    ),
  );
}

/** Build the first-producer debug graph from final semantic, storage, layout, and label facts. */
export function deriveDebugRecords(input: DebugDerivationInput): DerivedDebugRecords {
  const labels = acmeLabelNames(input.layout.program);
  const labelName = (id: string) => labels.get(id) ?? acmeLabelName(id);
  const sourceIndexes = new Map(
    input.snapshot.sources.map((source, index) => [source.sourceId, index] as const),
  );
  const reachable = new Set(input.program.reachableFunctions.map(bindingIdentityKey));
  const proof = input.program.interruptRoutes?.some(({ sink }) => sink.domain === "nmi")
    ? input.program.interruptContextAnalysis
    : undefined;
  const retained = proof === undefined ? undefined : interruptMaterializations(input.program);
  const capturedHandlers = new Set(
    [...(proof?.bindings.values() ?? [])].flatMap((binding) =>
      binding.captures.map(({ entry }) => bindingIdentityKey(entry.route.handler)),
    ),
  );
  // A selected entry's activation identity includes its continuation. Match
  // its exact machine label rather than treating it as the source declaration.
  const selectedEntryLabels = new Map(
    [...(proof?.bindings.values() ?? [])].flatMap((binding) =>
      binding.captures.flatMap(({ entry }) =>
        entry === null
          ? []
          : [
              [
                entry.id,
                c64InterruptEntryLabel(
                  entry.route.handler,
                  entry.route.variant,
                  0,
                  entry.tail,
                  true,
                ),
              ] as const,
            ],
      ),
    ),
  );
  // Source-call reachability precedes the selected execution proof. A masked
  // entry may need only a published shell, while a terminal call removes its
  // suffix. Keep separate retained-code demands without inventing executions.
  const semanticFunctions = input.program.semantic.functions.filter((fn) => {
    const key = bindingIdentityKey(fn.id);
    if (!reachable.has(key)) return false;
    return (
      proof === undefined ||
      capturedHandlers.has(key) ||
      (retained?.contexts.get(key)?.length ?? 0) > 0 ||
      interruptExecutedBlocks(fn, proof.contexts.get(key) ?? [], proof).length > 0
    );
  });
  const globalsByKey = new Map(
    input.program.semantic.globals.map(
      (global) => [bindingIdentityKey(global.id), global] as const,
    ),
  );
  const machineFunctions = new Map(
    input.layout.program.functions.map((fn) => [fn.id, fn] as const),
  );
  const executionFunctions = [
    ...semanticFunctions.map((fn) =>
      Object.freeze({
        binding: fn.id,
        qualifiedName: functionName(fn),
        source: fn.source,
        machineIds: Object.freeze(
          [...machineFunctions.keys()]
            .filter((id) =>
              fn.entryKind === "interrupt"
                ? id.startsWith(`interrupt.${bindingIdentityKey(fn.id)}.`) ||
                  id === `fn.${bindingIdentityKey(fn.id)}`
                : id === `fn.${bindingIdentityKey(fn.id)}` ||
                  id.startsWith(`fn.${bindingIdentityKey(fn.id)}.main.`) ||
                  id.startsWith(`fn.${bindingIdentityKey(fn.id)}.irq`) ||
                  id.startsWith(`fn.${bindingIdentityKey(fn.id)}.nmi`),
            )
            .sort(compareText),
        ),
        kind: fn.entryKind === "interrupt" ? "interrupt" : "ordinary",
        body: fn,
      }),
    ),
    ...(input.program.initializers ?? []).flatMap((initializer) => {
      const global = globalsByKey.get(bindingIdentityKey(initializer.binding));
      if (global === undefined) throw new Error("Initializer has no semantic global");
      if (global.initialBytes !== null || global.runtimeInitialBytes !== null) return [];
      return [
        Object.freeze({
          binding: initializer.binding,
          qualifiedName: `initializer::${bindingIdentityKey(initializer.binding)}`,
          source: global.source,
          machineIds: Object.freeze([`init.${bindingIdentityKey(initializer.binding)}`]),
          kind: "ordinary",
          body: global,
        }),
      ];
    }),
  ].sort((left, right) => compareText(left.qualifiedName, right.qualifiedName));
  const functionIndexes = new Map(
    executionFunctions.map((fn, index) => [bindingIdentityKey(fn.binding), index] as const),
  );
  const contextOffsets = executionFunctions.map((_, index) =>
    executionFunctions.slice(0, index).reduce((count, fn) => count + fn.machineIds.length, 0),
  );

  const rangeDrafts: {
    readonly start: number;
    readonly end: number;
    readonly functionIndex?: number;
    readonly semanticBlock?: string;
    readonly semanticOperation?: number | null;
    readonly origin:
      | { readonly kind: "generated"; readonly cause: string }
      | { readonly kind: "source"; readonly span: IndexedSpan };
    readonly owner: EvidenceRecord;
    readonly contextIndex?: number;
  }[] = [];
  for (const block of input.layout.program.startup.blocks) {
    rangeDrafts.push({
      ...machineBlockRange(block),
      origin: Object.freeze({ kind: "generated", cause: "startup" }),
      owner: Object.freeze({ kind: "platform", name: "startup" }),
    });
  }
  for (const [functionIndex, fn] of executionFunctions.entries()) {
    if (fn.machineIds.length === 0)
      throw new Error("Reachable function has no final machine entry");
    for (const [variantIndex, machineId] of fn.machineIds.entries()) {
      const machine = machineFunctions.get(machineId);
      if (machine === undefined)
        throw new Error("Reachable function has no final machine function");
      for (const segment of machineFunctionSegments(machine, fn.body)) {
        rangeDrafts.push({
          start: segment.start,
          end: segment.end,
          functionIndex,
          semanticBlock: segment.block,
          semanticOperation: segment.operation,
          contextIndex: contextOffsets[functionIndex]! + variantIndex,
          origin: Object.freeze({
            kind: "source",
            span: indexedSpan(segment.source, sourceIndexes),
          }),
          owner: Object.freeze({ kind: "function", functionIndex }),
        });
      }
    }
  }
  rangeDrafts.sort((left, right) => left.start - right.start || left.end - right.end);
  const ranges = Object.freeze(
    rangeDrafts.map((range) =>
      Object.freeze({
        machine: Object.freeze({ addressSpaceIndex: 0, start: range.start, end: range.end }),
        origin: range.origin,
        owner: range.owner,
        optimizationIndexes: Object.freeze([]),
        ...(range.contextIndex === undefined ? {} : { contextIndex: range.contextIndex }),
      }),
    ),
  );
  const functionRangeIndexes = new Map<number, number[]>();
  rangeDrafts.forEach((range, index) => {
    if (range.functionIndex === undefined) return;
    const indexes = functionRangeIndexes.get(range.functionIndex) ?? [];
    indexes.push(index);
    functionRangeIndexes.set(range.functionIndex, indexes);
  });
  const contextIndexes = new Map<string, number>();
  for (const [functionIndex, fn] of executionFunctions.entries())
    for (const machineId of fn.machineIds) contextIndexes.set(machineId, functionIndex);
  const optimizationByKey = new Map<
    string,
    {
      readonly stage: string;
      readonly rule: string;
      readonly result: "retained";
      readonly sourceSpans: readonly EvidenceRecord[];
      readonly outputRangeIndexes: Set<number>;
    }
  >();
  const optimizationKey = (span: EvidenceRecord): string =>
    `${String(span.sourceIndex).padStart(10, "0")}\0${String(span.startByte).padStart(10, "0")}\0${String(span.endByte).padStart(10, "0")}`;
  const addOptimization = (
    rule: string,
    spans: readonly SourceSpan[],
    context: string,
    site?: number,
  ): void => {
    const functionIndex = contextIndexes.get(context);
    const bodyRanges =
      functionIndex === undefined ? undefined : functionRangeIndexes.get(functionIndex);
    const rangeIndexes =
      site === undefined
        ? bodyRanges
        : bodyRanges?.filter((index) => rangeDrafts[index]!.start === site);
    if (site !== undefined && rangeIndexes?.length !== 1)
      throw new Error("A shared instruction has no unique final range");
    if (rangeIndexes === undefined || rangeIndexes.length === 0 || spans.length === 0) return;
    const sourceSpans = spans
      .map((span) => indexedSpan(span, sourceIndexes))
      .sort((left, right) => optimizationKey(left).localeCompare(optimizationKey(right)))
      // Shared code can come from one position twice, for example both ways out of an `||`.
      .filter(
        (span, at, all) => at === 0 || optimizationKey(span) !== optimizationKey(all[at - 1]!),
      );
    const stage = site === undefined ? "lowering" : "layout";
    const key = `${stage}\0${rule}\0${canonicalEvidenceJson(sourceSpans)}`;
    const existing = optimizationByKey.get(key);
    if (existing !== undefined) {
      for (const range of rangeIndexes) existing.outputRangeIndexes.add(range);
      return;
    }
    optimizationByKey.set(key, {
      stage,
      rule,
      result: "retained",
      sourceSpans: Object.freeze(sourceSpans),
      outputRangeIndexes: new Set(rangeIndexes),
    });
  };
  const selectedFacts = input.layout.program.storageSelection?.sourceFacts;
  const publication = selectedFacts?.actorPublication;
  const publicationShape =
    publication === undefined ? undefined : actorPublicationShape(input.program, publication);
  if (input.snapshot.manifest.optimization !== "none")
    for (const fn of input.layout.program.functions) {
      for (const block of fn.blocks) {
        let address = block.origin!;
        for (const { sharedSources, cost } of block.instructions) {
          if (sharedSources) addOptimization("shared-end", sharedSources, fn.id, address);
          address += cost.bytes;
        }
      }
      if (publicationShape !== undefined && fn.sourceFunction === publication?.id)
        addOptimization(
          "direct-actor-publication",
          publicationShape.outputs.map(({ span }) => span),
          fn.id,
        );
      for (const proof of fn.fixedLoopProofs ?? [])
        addOptimization(`fixed-loop:${proof.policy}`, [proof.loop.comparison.span], proof.context);
      for (const proof of fn.fixedCounterProofs ?? [])
        addOptimization(
          proof.completedSingleTrip === true
            ? "fixed-counter:single-trip-completed"
            : `fixed-counter:${proof.representation}`,
          [proof.loop.comparison.span],
          proof.context,
        );
      for (const proof of fn.nativeStoreProofs ?? [])
        addOptimization("native-store", [proof.consumer.span], proof.context);
      for (const proof of fn.byteAvailabilityProofs ?? []) {
        const proofFunction = functionIndexes.get(bindingIdentityKey(proof.function));
        const context =
          proofFunction === undefined
            ? undefined
            : executionFunctions[proofFunction]?.machineIds[0];
        if (context !== undefined)
          addOptimization("byte-window", [proof.producer, proof.consumer], context);
      }
    }
  const optimizationRangeIndexes = new Map<number, number[]>();
  const optimizations = Object.freeze(
    [...optimizationByKey.entries()]
      .sort(([left], [right]) => compareText(left, right))
      .map(([, record], index) => {
        const outputRangeIndexes = Object.freeze(
          [...record.outputRangeIndexes].sort((left, right) => left - right),
        );
        for (const rangeIndex of outputRangeIndexes) {
          const indexes = optimizationRangeIndexes.get(rangeIndex) ?? [];
          indexes.push(index);
          optimizationRangeIndexes.set(rangeIndex, indexes);
        }
        return Object.freeze({
          stage: record.stage,
          rule: record.rule,
          result: record.result,
          sourceSpans: record.sourceSpans,
          outputRangeIndexes,
        });
      }),
  );
  const rangesWithOptimizations = Object.freeze(
    ranges.map((range, index) =>
      Object.freeze({
        ...range,
        optimizationIndexes: Object.freeze(optimizationRangeIndexes.get(index) ?? []),
      }),
    ),
  );

  const functions = Object.freeze(
    executionFunctions.map((fn, functionIndex) => {
      // A function that only falls into the body after it owns no output bytes.
      const rangeIndexes =
        functionRangeIndexes.get(functionIndex) ??
        (fn.machineIds.every((id) => {
          const machine = machineFunctions.get(id);
          return machine !== undefined && occupiesNoBytes(machine);
        })
          ? []
          : undefined);
      if (rangeIndexes === undefined) {
        throw new Error("Reachable function has no debug range");
      }
      return Object.freeze({
        qualifiedName: fn.qualifiedName,
        kind: fn.kind,
        declaration: indexedSpan(fn.source, sourceIndexes),
        entryVariants: Object.freeze(
          fn.machineIds.map((machineId, variantIndex) =>
            Object.freeze({
              id: fn.machineIds.length === 1 && fn.kind === "ordinary" ? "default" : machineId,
              kind: fn.kind,
              label: labelName(machineId),
              rangeIndexes: Object.freeze(
                rangeIndexes.filter(
                  (rangeIndex) =>
                    rangeDrafts[rangeIndex]!.contextIndex ===
                    contextOffsets[functionIndex]! + variantIndex,
                ),
              ),
            }),
          ),
        ),
        rangeIndexes: Object.freeze([...rangeIndexes]),
      });
    }),
  );

  const entryContexts = executionFunctions.flatMap((fn, functionIndex) =>
    fn.machineIds.map((_, entryVariantIndex) =>
      Object.freeze({ kind: "entry", functionIndex, entryVariantIndex }),
    ),
  );
  const callContexts = executionFunctions.flatMap((fn, callerIndex) =>
    fn.machineIds.flatMap((machineId, variantIndex) => {
      const instructions = machineFunctions
        .get(machineId)!
        .blocks.flatMap((block) => block.instructions);
      return callsIn(fn.body, input.program.indirectTargets).flatMap((call) => {
        const functionIndex = functionIndexes.get(bindingIdentityKey(call.callee));
        // A source call belongs only to variants which emit that operation.
        // Reference-only tails and dead suffixes cannot acquire phantom calls.
        return functionIndex === undefined ||
          !instructions.some((instruction) => sameSpan(instruction.source, call.span))
          ? []
          : [
              Object.freeze({
                kind: "call",
                functionIndex,
                parentContextIndex: contextOffsets[callerIndex]! + variantIndex,
                callSite: indexedSpan(call.span, sourceIndexes),
              }),
            ];
      });
    }),
  );
  callContexts.sort((left, right) => {
    const leftSite = left.callSite as EvidenceRecord;
    const rightSite = right.callSite as EvidenceRecord;
    return (
      left.parentContextIndex - right.parentContextIndex ||
      (leftSite.sourceIndex as number) - (rightSite.sourceIndex as number) ||
      (leftSite.startByte as number) - (rightSite.startByte as number) ||
      (leftSite.endByte as number) - (rightSite.endByte as number) ||
      left.functionIndex - right.functionIndex
    );
  });
  const contexts = Object.freeze([...entryContexts, ...callContexts]);

  const homes = new Map(input.certificate.homes.map((home) => [home.requestId, home] as const));
  const symbolDrafts: {
    readonly name: string;
    readonly qualifiedName: string;
    readonly kind: string;
    readonly type: string;
    readonly byteWidth: number;
    readonly shape: readonly number[];
    readonly scope: string;
    readonly origin: EvidenceRecord;
    readonly linkage: string;
    readonly labels: readonly string[];
    readonly contextIndex?: number;
    readonly liveRangeIndexes: readonly number[];
    readonly availability: EvidenceRecord;
    /** Selected counter symbol this source word rematerializes from, when narrowed. */
    readonly rematerializeTarget?: string;
  }[] = [];
  for (const fn of semanticFunctions) {
    const functionIndex = functionIndexes.get(bindingIdentityKey(fn.id));
    if (functionIndex === undefined) throw new Error("Source function has no debug context");
    const sourceFunction = executionFunctions[functionIndex]!;
    const machine = machineFunctions.get(sourceFunction.machineIds[0]!)!;
    const address = machine.origin!;
    const qualifiedName = String(functions[functionIndex]!.qualifiedName);
    symbolDrafts.push({
      name: fn.name ?? bindingIdentityKey(fn.id),
      qualifiedName,
      kind: "function",
      type: `fn(${fn.parameters.map(({ type }) => typeText(type)).join(", ")}): ${typeText(fn.result)}`,
      byteWidth: 2,
      shape: Object.freeze([]),
      scope: fn.id.sourceId,
      origin: Object.freeze({ kind: "source", span: indexedSpan(fn.source, sourceIndexes) }),
      linkage: "internal",
      labels: Object.freeze(sourceFunction.machineIds.map(labelName).sort(compareText)),
      liveRangeIndexes: Object.freeze([]),
      availability:
        sourceFunction.machineIds.length === 1
          ? Object.freeze({
              kind: "constant",
              bytesHex: `${(address & 0xff).toString(16).padStart(2, "0")}${(address >>> 8)
                .toString(16)
                .padStart(2, "0")}`,
            })
          : Object.freeze({ kind: "unavailable", reason: "notRepresentable" }),
    });
  }
  for (const global of input.program.semantic.globals) {
    const interval = input.layout.intervals.find(
      ({ id }) => id === `global.${bindingIdentityKey(global.id)}`,
    );
    if (interval === undefined) continue;
    symbolDrafts.push({
      name: bindingIdentityKey(global.id),
      qualifiedName: globalName(global.id),
      kind: "global",
      type: typeText(global.type),
      byteWidth: typeBytes(global.type),
      shape: typeShape(global.type),
      scope: global.id.sourceId,
      origin: Object.freeze({ kind: "source", span: indexedSpan(global.source, sourceIndexes) }),
      linkage: "internal",
      labels: Object.freeze([labelName(interval.id)]),
      liveRangeIndexes: Object.freeze([]),
      availability: Object.freeze({
        kind: "available",
        pieces: Object.freeze([
          Object.freeze({
            kind: "memory",
            machine: Object.freeze({
              addressSpaceIndex: 0,
              start: interval.start,
              end: interval.end + 1,
            }),
            valueOffset: 0,
            byteLength: interval.end - interval.start + 1,
          }),
        ]),
      }),
    });
  }
  for (const asset of input.program.semantic.assets.filter(
    (asset): asset is ScalarAsset => asset.kind === "scalar-asset",
  )) {
    // A zero-byte selected array is still a compile-time object: it owns no
    // storage but must stay visible in debug and cost evidence. Its exact
    // selected element type and zero extent are preserved.
    const type: SemanticType = asset.scalarType ??
      asset.arrayType ?? {
        kind: "array",
        element: SCALAR_TYPES.byte,
        length: 0,
        size: 0,
      };
    symbolDrafts.push({
      name: asset.id,
      qualifiedName: assetSymbolName(asset.id),
      kind: "asset",
      type: typeText(type),
      byteWidth: typeBytes(type),
      shape: typeShape(type),
      scope: "asset",
      origin: Object.freeze({ kind: "generated", cause: "asset" }),
      linkage: "internal",
      labels: Object.freeze([]),
      liveRangeIndexes: Object.freeze([]),
      availability: Object.freeze({
        kind: "optimizedAway",
        rule: "compile-time selector; no resident storage",
      }),
    });
  }
  for (const asset of input.program.semantic.assets.filter(
    (asset): asset is ResidentAsset =>
      asset.kind === "resident-asset" && input.program.reachableAssets.includes(asset.id),
  )) {
    const interval = input.layout.intervals.find(({ id }) => id === `asset.${asset.id}`);
    if (interval === undefined) continue;
    symbolDrafts.push({
      name: asset.id,
      qualifiedName: assetSymbolName(asset.id),
      kind: "asset",
      type: `${
        asset.arrayType.element.kind === "scalar" ? asset.arrayType.element.name : "byte"
      }[${asset.arrayType.length}]`,
      byteWidth: asset.bytes.length,
      shape: Object.freeze([asset.arrayType.length]),
      scope: "asset",
      origin: Object.freeze({ kind: "generated", cause: "asset" }),
      linkage: "internal",
      labels: Object.freeze([labelName(interval.id)]),
      liveRangeIndexes: Object.freeze([]),
      availability: Object.freeze({
        kind: "available",
        pieces: Object.freeze([
          Object.freeze({
            kind: "memory",
            machine: Object.freeze({
              addressSpaceIndex: 0,
              start: interval.start,
              end: interval.end + 1,
            }),
            valueOffset: 0,
            byteLength: interval.end - interval.start + 1,
          }),
        ]),
      }),
    });
  }
  const helperScratchIds = new Set(
    input.certificate.helperCalls.flatMap(({ helperRequestIds }) => helperRequestIds),
  );
  const unmaterializedBindings = new Set(
    [
      ...(selectedFacts?.heldRawRows ?? []),
      ...(selectedFacts?.orderedScreenFills ?? []).map(({ loop }) => loop),
    ].map(({ counter }) => bindingIdentityKey(counter)),
  );
  const unmaterializedValues = new Set<string>();
  const guardBindingStores = new Map<string, SourceSpan>();
  const guardCaptureStores = new Map<string, SourceSpan>();
  if (publicationShape !== undefined) {
    for (const { place } of publicationShape.locals)
      unmaterializedBindings.add(bindingIdentityKey(place.root));
    for (const operation of publicationShape.block.operations)
      if ("result" in operation && operation.result !== null)
        unmaterializedValues.add(operation.result);
  }
  for (const source of selectedFacts?.inputGuardFunctions ?? []) {
    const shape = inputGuardShape(source);
    if (shape === undefined) continue;
    unmaterializedBindings.add(bindingIdentityKey(shape.leftStore.place.root));
    unmaterializedBindings.add(bindingIdentityKey(shape.rightStore.place.root));
    guardBindingStores.set(
      bindingIdentityKey(shape.supportStore.place.root),
      shape.supportStore.span,
    );
    guardBindingStores.set(bindingIdentityKey(shape.fireStore.place.root), shape.fireStore.span);
    guardCaptureStores.set(shape.capture.result, shape.capture.span);
    for (const value of [
      shape.supportStore.value,
      shape.call.result,
      shape.compare.result,
      shape.leftStore.value,
      shape.rightStore.value,
      shape.leftGuard.ownLoad.result,
      shape.leftGuard.otherLoad.result,
      shape.rightGuard.ownLoad.result,
      shape.rightGuard.otherLoad.result,
    ])
      if (value !== null) unmaterializedValues.add(value);
  }
  // Homes released to zero-page residents keep their symbols. Their values were
  // never stored, so they are reported as not materialized, with no address.
  const releasedToResidents = new Set(
    (selectedFacts?.zeroPageResidents ?? []).flatMap(({ released }) => released),
  );
  const releasedRequests = (input.layout.program.storageSelection?.omitted ?? []).filter(
    ({ id }) => releasedToResidents.has(id) && !homes.has(id),
  );
  // The same holds for a home that a register replaced, for some of its values or for all.
  const registerHomes = input.layout.program.registerHomes ?? [];
  const inRegisters = new Set(registerHomes.map(({ id }) => id));
  const withoutHome = registerHomes.filter(({ id }) => !homes.has(id));
  for (const request of [...input.inventory.requests, ...releasedRequests, ...withoutHome]) {
    // A handler-local predecessor has a selected installation lifetime, not a
    // source-variable live range. Its physical home remains in the memory ledger.
    // Existing mainline predecessor records retain their debug locations.
    if (request.activationRoot !== undefined && request.id.startsWith("interrupt-link:")) continue;
    const functionIndex = functionIndexes.get(bindingIdentityKey(request.owner));
    const released = releasedToResidents.has(request.id) || inRegisters.has(request.id);
    // A released home has no address; nothing below reads one for a value
    // that is not materialized.
    const home =
      homes.get(request.id) ??
      (released
        ? Object.freeze({
            requestId: request.id,
            address: 0,
            bytes: request.bytes,
            region: "zero-page" as const,
          })
        : undefined);
    const sourceFunction =
      functionIndex === undefined ? undefined : executionFunctions[functionIndex];
    if (functionIndex === undefined || home === undefined || sourceFunction === undefined) continue;
    const rootSuffix =
      request.activationRoot === undefined
        ? null
        : `.irq.root${Buffer.from(request.activationRoot).toString("hex")}.`;
    const variantIndexes = sourceFunction.machineIds.flatMap((machineId, index) =>
      request.domain === "irq"
        ? rootSuffix !== null
          ? machineId.includes(rootSuffix) ||
            selectedEntryLabels.get(request.activationRoot!) === machineId ||
            (request.activationRoot === bindingIdentityKey(request.owner) &&
              machineId.startsWith(`interrupt.${request.activationRoot}.`))
            ? [index]
            : []
          : machineId.includes(".irq") || machineId.includes("_cinv_")
            ? [index]
            : []
        : request.domain === "nmi"
          ? machineId.includes(".nmi") || machineId.includes("_nminv_")
            ? [index]
            : []
          : machineId === `fn.${bindingIdentityKey(request.owner)}` ||
              machineId.includes(".main.depth") ||
              machineId.startsWith("init.")
            ? [index]
            : [],
    );
    const livePositions = new Set(
      request.lifetime.liveAt.map(({ block, operation }) => `${block}\0${operation}`),
    );
    const kind =
      request.storageClass === "parameter"
        ? "parameter"
        : request.storageClass === "local"
          ? "local"
          : request.storageClass === "return-stage"
            ? "return"
            : request.storageClass === "helper-scratch"
              ? "helperScratch"
              : "temporary";
    const type = request.type ?? ({ kind: "scalar", name: "byte" } as const);
    const ownerName = String(functions[functionIndex]!.qualifiedName);
    for (const variantIndex of variantIndexes) {
      const contextIndex = contextOffsets[functionIndex]! + variantIndex;
      const functionRanges = functionRangeIndexes
        .get(functionIndex)
        ?.filter((rangeIndex) => rangeDrafts[rangeIndex]!.contextIndex === contextIndex);
      if (functionRanges === undefined) continue;
      const liveRangeIndexes = functionRanges.filter((rangeIndex) => {
        const range = rangeDrafts[rangeIndex]!;
        if (range.semanticBlock === undefined || range.semanticOperation === null) return false;
        return livePositions.has(`${range.semanticBlock}\0${range.semanticOperation}`);
      });
      if (
        helperScratchIds.has(request.id) &&
        liveRangeIndexes.length === 0 &&
        functionRanges.length > 0
      ) {
        liveRangeIndexes.push(functionRanges[0]!);
      }
      const machine = machineFunctions.get(sourceFunction.machineIds[variantIndex]!);
      // An index or predicate can survive without a write to its old home.
      // The RAM reservation still belongs in the memory ledger.
      const notMaterialized =
        inRegisters.has(request.id) ||
        (machine?.executionContext?.domain === "main" &&
          (released ||
            machine.unmaterializedHomes?.includes(request.id) === true ||
            (request.binding !== null &&
              unmaterializedBindings.has(bindingIdentityKey(request.binding))) ||
            (request.value !== null && unmaterializedValues.has(request.value))));
      const retainedCapture =
        machine === undefined ? null : retainedByteCaptureLocations(machine, request);
      let entryNotRepresentable = false;
      if (
        liveRangeIndexes.length === 0 &&
        machine !== undefined &&
        unusedParameterAtEntry(request, sourceFunction.body)
      ) {
        const entryRange = functionRanges.find(
          (rangeIndex) => rangeDrafts[rangeIndex]!.start === machine.origin,
        );
        if (entryRange !== undefined) {
          liveRangeIndexes.push(entryRange);
          // A loop header can share the entry PC after an empty block disappears.
          // Without iteration-sensitive locations, its original parameter value
          // cannot be advertised again after another local reuses the home.
          entryNotRepresentable = !singleVisitMachineEntry(machine);
        }
      }
      // The instructions that used an omitted home can be gone as well. Its value
      // is then unavailable in the whole function, not live at an unnamed place.
      if (notMaterialized && home.bytes > 0 && liveRangeIndexes.length === 0) {
        if (functionRanges.length === 0) continue;
        liveRangeIndexes.push(...functionRanges);
      }
      // A zero-byte declaration emits no instruction and owns no live bytes.
      // Keep its source/context marker without inventing a machine range.
      if (
        !notMaterialized &&
        retainedCapture === null &&
        home.bytes > 0 &&
        liveRangeIndexes.length === 0
      ) {
        throw new Error("Storage request lifetime has no final machine range");
      }
      const draft = {
        name: request.binding === null ? request.id : bindingIdentityKey(request.binding),
        qualifiedName: `${ownerName}::${request.id}`,
        kind,
        type: typeText(type),
        byteWidth: request.bytes,
        shape: request.type === null ? Object.freeze([]) : typeShape(request.type),
        scope: ownerName,
        origin:
          request.source === null
            ? Object.freeze({ kind: "generated", cause: "helper" })
            : Object.freeze({ kind: "source", span: indexedSpan(request.source, sourceIndexes) }),
        linkage: "internal",
        labels: Object.freeze([]),
        contextIndex,
        liveRangeIndexes: Object.freeze(liveRangeIndexes),
        availability:
          home.bytes === 0
            ? Object.freeze({ kind: "optimizedAway", rule: "zero-byte position marker" })
            : notMaterialized
              ? Object.freeze({ kind: "unavailable", reason: "notMaterialized" })
              : entryNotRepresentable
                ? Object.freeze({ kind: "unavailable", reason: "notRepresentable" })
                : privateHomeAvailability(home),
      };
      const initialization =
        request.binding !== null
          ? guardBindingStores.get(bindingIdentityKey(request.binding))
          : request.value === null
            ? undefined
            : guardCaptureStores.get(request.value);
      // A guard value kept only in a register never reaches its home.
      if (
        initialization !== undefined &&
        !notMaterialized &&
        machine?.executionContext?.domain === "main"
      ) {
        const materializedAt = guardMaterializationStart(machine, initialization, home.address);
        if (materializedAt === undefined)
          throw new Error("Saved-input guard has no final debug materialization");
        const before = liveRangeIndexes.filter(
          (index) => rangeDrafts[index]!.start < materializedAt,
        );
        const after = liveRangeIndexes.filter(
          (index) => rangeDrafts[index]!.start >= materializedAt,
        );
        if (before.length > 0)
          symbolDrafts.push({
            ...draft,
            liveRangeIndexes: Object.freeze(before),
            availability: Object.freeze({ kind: "unavailable", reason: "notMaterialized" }),
          });
        if (after.length > 0)
          symbolDrafts.push({ ...draft, liveRangeIndexes: Object.freeze(after) });
        continue;
      }
      const capture =
        notMaterialized || machine === undefined
          ? null
          : (retainedCapture ?? capturedByteLocations(machine, sourceFunction.body, request, home));
      if (capture === null) symbolDrafts.push(draft);
      else
        for (const location of capture) {
          const starts = new Set(location.starts);
          const indexes = functionRanges.filter((index) => starts.has(rangeDrafts[index]!.start));
          if (indexes.length !== starts.size)
            throw new Error("Captured local location has no final instruction range");
          symbolDrafts.push({
            ...draft,
            liveRangeIndexes: Object.freeze(indexes),
            availability: location.availability,
          });
        }
    }
  }
  // A value the simplified program does not compute has no home and no instruction of its own.
  // It is named at the code around its expression, or at the entry when that has none.
  for (const { owner, value, type, source } of input.program.semantic.omittedValues ?? []) {
    const functionIndex = functionIndexes.get(bindingIdentityKey(owner));
    if (functionIndex === undefined) continue;
    const scope = String(functions[functionIndex]!.qualifiedName);
    const span = indexedSpan(source, sourceIndexes);
    for (const variantIndex of executionFunctions[functionIndex]!.machineIds.keys()) {
      const contextIndex = contextOffsets[functionIndex]! + variantIndex;
      const all = (functionRangeIndexes.get(functionIndex) ?? []).filter(
        (index) => rangeDrafts[index]!.contextIndex === contextIndex,
      );
      const own = all.filter((index) => {
        const { origin } = rangeDrafts[index]!;
        return origin.kind === "source" && overlaps(span, origin.span);
      });
      const liveRangeIndexes = own.length > 0 ? own : all.slice(0, 1);
      if (liveRangeIndexes.length === 0) continue;
      const name = `${bindingIdentityKey(owner)}:temporary:${value}`;
      symbolDrafts.push({
        name,
        qualifiedName: `${scope}::${name}`,
        kind: "temporary",
        type: typeText(type),
        byteWidth: typeBytes(type),
        shape: typeShape(type),
        scope,
        origin: Object.freeze({ kind: "source", span }),
        linkage: "internal",
        labels: Object.freeze([]),
        contextIndex,
        liveRangeIndexes: Object.freeze(liveRangeIndexes),
        availability: Object.freeze({ kind: "optimizedAway", rule: "simplified expression" }),
      });
    }
  }
  for (const machine of input.layout.program.functions) {
    const proof = machine.retainedIndexLocal;
    if (proof === undefined || machine.sourceFunction === undefined) continue;
    const original = input.layout.program.storageSelection?.originalInventory.requests.find(
      ({ id }) => id === proof.requestId,
    );
    const functionIndex = functionIndexes.get(bindingIdentityKey(machine.sourceFunction));
    const sourceContext =
      functionIndex === undefined ? undefined : executionFunctions[functionIndex];
    if (
      functionIndex === undefined ||
      original?.binding == null ||
      sourceContext === undefined ||
      !("parameters" in sourceContext.body)
    ) {
      throw new Error("Retained index local has no original declaration and context");
    }
    const variantIndex = sourceContext.machineIds.indexOf(machine.id);
    const starts = retainedIndexDebugStarts(machine, sourceContext.body);
    if (variantIndex < 0 || starts === null)
      throw new Error("Retained index local has no admitted machine ranges");
    const contextIndex = contextOffsets[functionIndex]! + variantIndex;
    const liveRangeIndexes = functionRangeIndexes.get(functionIndex)?.filter((index) => {
      const range = rangeDrafts[index]!;
      return range.contextIndex === contextIndex && starts.includes(range.start);
    });
    if (liveRangeIndexes?.length !== starts.length)
      throw new Error("Retained index local no longer has the exact debug range");
    const ownerName = String(functions[functionIndex]!.qualifiedName);
    symbolDrafts.push({
      name: bindingIdentityKey(original.binding),
      qualifiedName: `${ownerName}::${original.id}`,
      kind: "local",
      type: "byte",
      byteWidth: 1,
      shape: Object.freeze([]),
      scope: ownerName,
      origin: Object.freeze({
        kind: "source",
        span: indexedSpan(original.source ?? original.binding.span, sourceIndexes),
      }),
      linkage: "internal",
      labels: Object.freeze([]),
      contextIndex,
      liveRangeIndexes: Object.freeze(liveRangeIndexes),
      availability: Object.freeze({
        kind: "available",
        pieces: Object.freeze([
          Object.freeze({ kind: "register", register: "Y", valueOffset: 0, byteLength: 1 }),
        ]),
      }),
    });
  }
  /**
   * A narrowed counter keeps its source local symbol even when the selected
   * representation is a byte temporary. The source type/width stays word/2;
   * the location rematerializes the zero-extended low byte from that temporary.
   */
  for (const fn of input.layout.program.functions)
    for (const proof of fn.fixedCounterProofs ?? []) {
      const original = input.layout.program.storageSelection?.originalInventory.requests.find(
        (request) => request.id === proof.originalRequestId,
      );
      if (original === undefined || original.binding === null) continue;
      const functionIndex = functionIndexes.get(bindingIdentityKey(proof.loop.function.id));
      if (functionIndex === undefined) continue;
      const ownerName = String(functions[functionIndex]!.qualifiedName);
      const targetName = proof.requestId === null ? undefined : `${ownerName}::${proof.requestId}`;
      const target =
        targetName === undefined
          ? undefined
          : symbolDrafts.find(
              (draft) => draft.qualifiedName === targetName && draft.kind === "temporary",
            );
      const sourceContext = executionFunctions[functionIndex];
      const variantIndex = sourceContext?.machineIds.indexOf(proof.context) ?? -1;
      const contextIndex =
        variantIndex >= 0 ? contextOffsets[functionIndex]! + variantIndex : target?.contextIndex;
      if (contextIndex === undefined) continue;
      const livePositions = new Set(
        original.lifetime.liveAt.map(({ block, operation }) => `${block}\0${operation}`),
      );
      const sourceRanges = (functionRangeIndexes.get(functionIndex) ?? []).filter((index) => {
        const range = rangeDrafts[index]!;
        return (
          range.contextIndex === contextIndex &&
          range.semanticBlock !== undefined &&
          range.semanticOperation !== null &&
          livePositions.has(`${range.semanticBlock}\0${range.semanticOperation}`)
        );
      });
      const liveRangeIndexes =
        sourceRanges.length > 0 ? sourceRanges : (target?.liveRangeIndexes ?? []);
      if (liveRangeIndexes.length === 0) continue;
      const originSpan = original.source ?? original.binding.span;
      const type = original.type ?? ({ kind: "scalar", name: "byte" } as const);
      symbolDrafts.push({
        name: bindingIdentityKey(original.binding),
        qualifiedName: `${ownerName}::${original.id}`,
        kind: "local",
        type: typeText(type),
        byteWidth: original.bytes,
        shape: typeShape(type),
        scope: ownerName,
        origin: Object.freeze({ kind: "source", span: indexedSpan(originSpan, sourceIndexes) }),
        linkage: "internal",
        labels: Object.freeze([]),
        contextIndex,
        liveRangeIndexes: Object.freeze(liveRangeIndexes),
        availability: Object.freeze({ kind: "unavailable", reason: "notMaterialized" }),
        ...(targetName === undefined ? {} : { rematerializeTarget: targetName }),
      });
    }
  symbolDrafts.sort(
    (left, right) =>
      compareText(
        `${left.qualifiedName}\0${left.kind}\0${JSON.stringify(left.origin)}`,
        `${right.qualifiedName}\0${right.kind}\0${JSON.stringify(right.origin)}`,
      ) ||
      (left.contextIndex ?? -1) - (right.contextIndex ?? -1) ||
      (left.liveRangeIndexes[0] ?? -1) - (right.liveRangeIndexes[0] ?? -1),
  );
  const symbolKey = (symbol: (typeof symbolDrafts)[number]): string =>
    `${symbol.qualifiedName}\0${symbol.kind}\0${JSON.stringify(symbol.origin)}`;
  const uniqueSymbols = [
    ...new Map(symbolDrafts.map((symbol) => [symbolKey(symbol), symbol])).values(),
  ];
  const symbolIndexes = new Map(uniqueSymbols.map((symbol, index) => [symbolKey(symbol), index]));
  const symbols = Object.freeze(
    uniqueSymbols.map((symbol) =>
      Object.freeze({
        name: symbol.name,
        qualifiedName: symbol.qualifiedName,
        kind: symbol.kind,
        type: symbol.type,
        byteWidth: symbol.byteWidth,
        shape: symbol.shape,
        scope: symbol.scope,
        origin: symbol.origin,
        linkage: symbol.linkage,
        labels: symbol.labels,
        locationIndexes: Object.freeze(
          symbolDrafts.flatMap((draft, index) =>
            symbolKey(draft) === symbolKey(symbol) ? [index] : [],
          ),
        ),
      }),
    ),
  );
  const locations = Object.freeze(
    symbolDrafts.map((symbol) => {
      const targetName = "rematerializeTarget" in symbol ? symbol.rematerializeTarget : undefined;
      const targetIndex =
        targetName === undefined
          ? undefined
          : uniqueSymbols.findIndex(
              (entry) => entry.qualifiedName === targetName && entry.kind === "temporary",
            );
      return Object.freeze({
        symbolIndex: symbolIndexes.get(symbolKey(symbol))!,
        liveRangeIndexes: symbol.liveRangeIndexes,
        availability:
          targetIndex === undefined || targetIndex < 0
            ? symbol.availability
            : Object.freeze({
                kind: "rematerializable" as const,
                rule: "fixed counter zero-extended low byte",
                operandSymbolIndexes: Object.freeze([targetIndex]),
              }),
        ...(symbol.contextIndex === undefined ? {} : { contextIndex: symbol.contextIndex }),
      });
    }),
  );

  return Object.freeze({
    addressSpaces: Object.freeze([
      Object.freeze({ id: "cpu16", kind: "cpu", sizeBytes: 0x10000, banks: Object.freeze([]) }),
    ]),
    functions,
    contexts,
    symbols,
    locations,
    ranges: rangesWithOptimizations,
    optimizations,
  });
}

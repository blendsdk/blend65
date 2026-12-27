import { reachableBlocks } from "./value-lifetimes.js";
import { publishValueLifetimes } from "./published-value-lifetimes.js";
import { createImmutableArray, createImmutableRecord } from "../internal/sealed-data.js";
import { projectDiagnostic } from "../project/diagnostics.js";
import type { ProjectDiagnostic, SourceSpan } from "../project/types.js";
import type {
  InterruptProfileFacts,
  InterruptSinkFacts,
  InterruptVariantFacts,
  TargetProfile,
} from "../target/profile.js";
import { semanticTypeName } from "../frontend/semantic-type-relations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId, EffectSummary, FunctionType } from "../frontend/semantic-types.js";
import type {
  BlockId,
  SemanticBlock,
  SemanticFunction,
  SemanticOperation,
  SemanticProgram,
  ValueId,
} from "./operations.js";
import { resolveTargetSets, type IndirectTargetSets } from "./function-targets.js";
import { reachableInterruptRoutes } from "./interrupt-routes.js";
import { analyzeInterruptContexts } from "./interrupt-contexts.js";
import type { InterruptContextAnalysis } from "./interrupt-contexts.js";
import { checkInterruptOwnership, type InterruptOwnershipAnalysis } from "./interrupt-ownership.js";
import { analyzeInterruptDomains, type FunctionDomains } from "./interrupt-domains.js";
import { closeCallContinuations } from "./closed-call-continuations.js";
import { omitCodeAfterEndlessLoops } from "./endless-loop-code.js";
import { retainObservableGlobals } from "./reachable-globals.js";
import { proveReturnedLocalDestinations } from "./returned-local-destination.js";
import type { ReturnedLocalDestination } from "./returned-local-destination.js";

/** One whole-program entry source. */
export type ProgramRoot =
  | { readonly kind: "startup" }
  | { readonly kind: "initializer"; readonly binding: BindingId }
  | { readonly kind: "main"; readonly function: BindingId }
  | { readonly kind: "callable"; readonly function: BindingId }
  | {
      readonly kind: "interrupt";
      readonly function: BindingId;
      readonly variant: string;
      readonly domain: "irq" | "nmi";
    };

/** One reachable handler/entry-variant pair selected by a typed sink. */
export interface InterruptRoute {
  /** Source callback-only handler. */
  readonly handler: BindingId;
  /** Typed platform sink selecting this route. */
  readonly sink: InterruptSinkFacts;
  /** Exact selected entry and terminal contract. */
  readonly variant: InterruptVariantFacts;
  /** Platform operation whose retained handler value selected this route. */
  readonly installation: Extract<SemanticOperation, { readonly kind: "platform" }>;
}

/** Closed direct-call edges for one reachable source function. */
export interface CallGraphNode {
  /** Calling source function. */
  readonly function: BindingId;
  /** Distinct direct callees in semantic identity order. */
  readonly callees: readonly BindingId[];
}

/** Executable global-initializer facts retained for storage and stack proof. */
export interface InitializerExecution {
  /** Global binding whose initializer owns this execution context. */
  readonly binding: BindingId;
  /** Distinct direct callees in semantic identity order. */
  readonly callees: readonly BindingId[];
  /** Exact initializer-local value lifetimes. */
  readonly lifetimes: readonly ValueLifetime[];
}

/** Frontend-proved transitive behavior retained for one reachable function. */
export type WholeProgramEffect = EffectSummary;

/** Exact position of an operation or block terminator in semantic control flow. */
export interface SemanticPosition {
  /** Owning basic block. */
  readonly block: BlockId;
  /** Operation index; the block terminator is one past the final operation. */
  readonly operation: number;
}

/** Exact value lifetime consumed by later static storage planning. */
export interface ValueLifetime {
  /** Function which owns the value. */
  readonly function: BindingId;
  /** Function-local semantic value identity. */
  readonly value: ValueId;
  /** Defining operation. */
  readonly definition: SemanticPosition;
  /** Operation boundaries at which the value is live. */
  readonly liveAt: readonly SemanticPosition[];
  /** Calls which execute while the value remains live. */
  readonly callsCrossed: readonly SourceSpan[];
}

/** Complete closed target-neutral program admitted for storage planning. */
export interface WholeProgram {
  /** Selected source blocks and observable globals shared by storage and emission. */
  readonly semantic: SemanticProgram;
  /** Original source for conservative address and call-target proofs when blocks were removed. */
  readonly semanticBeforeProjection?: SemanticProgram;
  /** Startup, ordered initializer, main, and independently callable roots. */
  readonly roots: readonly ProgramRoot[];
  /** Direct call graph for reachable functions. */
  readonly callGraph: readonly CallGraphNode[];
  /** Closed source-function candidates for each typed indirect call. */
  readonly indirectTargets?: IndirectTargetSets;
  /** Reachable typed handler routes; no runtime dispatch table is implied. */
  readonly interruptRoutes?: readonly InterruptRoute[];
  /** Maximum live predecessor words proved by the install/restore analysis. */
  readonly interruptOwnership?: InterruptOwnershipAnalysis;
  /** Shared finite entry/installer contexts closed once for storage and lowering. */
  readonly interruptContextAnalysis?: InterruptContextAnalysis;
  /** Entry domains that can overlap while entering each source function. */
  readonly executionDomains?: readonly FunctionDomains[];
  /** Optional whole-function returned-local bindings proved before any storage is omitted. */
  readonly returnedLocalDestinations?: readonly ReturnedLocalDestination[];
  /** Non-fatal shared-state warnings found during whole-program closure. */
  readonly diagnostics?: readonly ProjectDiagnostic[];
  /** Ordered executable initializer contexts, when retained by whole-program closure. */
  readonly initializers?: readonly InitializerExecution[];
  /** Transitive effects for reachable functions. */
  readonly effects: readonly WholeProgramEffect[];
  /** Function-local value lifetimes. */
  readonly lifetimes: readonly ValueLifetime[];
  /** Reachable source functions in semantic identity order. */
  readonly reachableFunctions: readonly BindingId[];
  /** Reachable immutable assets in semantic asset order. */
  readonly reachableAssets: readonly string[];
  /** Packaged unit identities referenced by a reachable load operation. */
  readonly reachableLoadUnits: readonly string[];
}

/** Whole-program closure or terminal proving diagnostics. */
export type WholeProgramResult =
  | { readonly kind: "complete"; readonly program: WholeProgram }
  | { readonly kind: "error"; readonly diagnostics: readonly ProjectDiagnostic[] };

/** Compare source identities without locale-sensitive ordering. */
function compareBindings(left: BindingId, right: BindingId): number {
  return (
    Buffer.compare(Buffer.from(left.sourceId), Buffer.from(right.sourceId)) ||
    left.span.start - right.span.start ||
    left.span.end - right.span.end
  );
}

/** Only edge facts needed after direct and indirect calls are closed. */
export interface CallEdge {
  readonly callee: BindingId;
  readonly span: SourceSpan;
  readonly targetDisplay?: string;
  readonly calleeDeclaration?: SourceSpan;
  readonly signature?: FunctionType;
}

/** One further source site that explains why a call target could not be proved. */
export interface UnresolvedCallCause {
  /** Exact source span of the contributing operation. */
  readonly span: SourceSpan;
  /** Plain explanation of that site's effect on the callable bytes. */
  readonly message: string;
}

/**
 * Explain the exact source expression and callable type that could not be proved.
 * @param call Closed edge whose callable target has no finite source candidate.
 * @param causes Further sites to show, such as a memory write over those bytes.
 * @returns The canonical finite-target error with its declaration and cause notes.
 * @example unresolvedCallDiagnostic(edge, [{ span, message: "Written here" }])
 */
export function unresolvedCallDiagnostic(
  call: CallEdge,
  causes: readonly UnresolvedCallCause[] = [],
): ProjectDiagnostic {
  return projectDiagnostic(
    "E10277",
    `Cannot prove a finite source-function target set for call through '${call.targetDisplay ?? "<unknown>"}' of type '${call.signature === undefined ? "<unknown>" : semanticTypeName(call.signature)}' — keep the value within closed-program typed storage`,
    call.span,
    null,
    [
      ...(call.calleeDeclaration === undefined
        ? []
        : [{ span: call.calleeDeclaration, message: "Function-valued storage is declared here" }]),
      ...causes,
    ],
  );
}

/** Return direct call operations from a block list in stable block/operation order. */
function callsIn(
  blocks: readonly SemanticBlock[],
  indirectTargets: IndirectTargetSets,
): readonly CallEdge[] {
  return Object.freeze(
    blocks.flatMap((block) =>
      block.operations.flatMap((operation): readonly CallEdge[] => {
        if (operation.kind === "call") return [operation];
        if (operation.kind !== "indirect-call") return [];
        const targets = indirectTargets.get(operation) ?? [];
        const candidates =
          targets.length > 0
            ? targets
            : [Object.freeze({ sourceId: "unresolved-indirect", span: operation.span })];
        return candidates.map((callee) =>
          Object.freeze({ ...operation, kind: "call" as const, callee }),
        );
      }),
    ),
  );
}

/** Build one finite direct-edge list for every semantic function. */
function functionCalls(
  functions: readonly SemanticFunction[],
  indirectTargets: IndirectTargetSets,
): ReadonlyMap<string, readonly CallEdge[]> {
  return new Map(
    functions.map((fn) => [
      bindingIdentityKey(fn.id),
      callsIn(reachableBlocks(fn.entry, fn.blocks), indirectTargets),
    ]),
  );
}

/**
 * Every function whose address the program forms, in a body or in an initial value. Code that can
 * never run counts too. Through its address a function can also be entered from outside the direct
 * calls, for example as an interrupt vector.
 * @param semantic Program to search.
 * @returns The identity key of each such function, interrupt handlers included.
 * @example addressedFunctions(program.semantic).has(bindingIdentityKey(program.semantic.main));
 */
export function addressedFunctions(semantic: SemanticProgram): ReadonlySet<string> {
  const addressed = new Set<string>();
  for (const { blocks } of [...semantic.functions, ...semantic.globals])
    for (const { operations } of blocks)
      for (const operation of operations)
        if (operation.kind === "function-address")
          addressed.add(bindingIdentityKey(operation.function));
  return addressed;
}

/** Keep ordinary function addresses as callable entries, even from otherwise cold owners. */
function callableRoots(
  semantic: SemanticProgram,
  functions: readonly SemanticFunction[],
): readonly BindingId[] {
  const addressed = addressedFunctions(semantic);
  const roots = functions.filter(
    ({ id, entryKind }) => entryKind !== "interrupt" && addressed.has(bindingIdentityKey(id)),
  );
  return Object.freeze(roots.map(({ id }) => id).sort(compareBindings));
}

/** Keep a raw handler address alive when reachable code explicitly materializes it. */
function addressedInterruptHandlers(
  semantic: SemanticProgram,
  functions: readonly SemanticFunction[],
  reached: ReadonlySet<string>,
): readonly BindingId[] {
  const handlers = new Map(
    functions
      .filter((fn) => fn.entryKind === "interrupt")
      .map((fn) => [bindingIdentityKey(fn.id), fn.id] as const),
  );
  const selected = new Map<string, BindingId>();
  const owners = [
    ...functions.filter((fn) => reached.has(bindingIdentityKey(fn.id))),
    ...semantic.globals.filter((global) =>
      semantic.initializerOrder.some(
        (id) => bindingIdentityKey(id) === bindingIdentityKey(global.id),
      ),
    ),
  ];
  for (const owner of owners) {
    for (const block of owner.blocks) {
      for (const operation of block.operations) {
        if (operation.kind !== "function-address") continue;
        const key = bindingIdentityKey(operation.function);
        const handler = handlers.get(key);
        if (handler !== undefined) selected.set(key, handler);
      }
    }
  }
  return Object.freeze([...selected.values()].sort(compareBindings));
}

/** Reachable function identities plus unknown edges encountered from program roots. */
interface ReachabilityResult {
  readonly functions: ReadonlySet<string>;
  readonly diagnostics: readonly ProjectDiagnostic[];
}

/** Close roots while rejecting only unknown call edges that can execute. */
function closeReachableFunctions(
  semantic: SemanticProgram,
  functions: readonly SemanticFunction[],
  calls: ReadonlyMap<string, readonly CallEdge[]>,
  indirectTargets: IndirectTargetSets,
  callable: readonly BindingId[],
): ReachabilityResult {
  const known = new Map(functions.map((fn) => [bindingIdentityKey(fn.id), fn] as const));
  const diagnostics: ProjectDiagnostic[] = [];
  if (!known.has(bindingIdentityKey(semantic.main))) {
    throw new Error("Selected main root does not resolve to a semantic function");
  }
  const globals = new Map(
    semantic.globals.map((global) => [bindingIdentityKey(global.id), global]),
  );
  const pending: BindingId[] = [semantic.main, ...callable];
  for (const initializer of semantic.initializerOrder) {
    const global = globals.get(bindingIdentityKey(initializer));
    if (global === undefined || global.entry === null) {
      throw new Error("Initializer root does not resolve to executable semantic control flow");
    }
    for (const call of callsIn(reachableBlocks(global.entry, global.blocks), indirectTargets)) {
      if (!known.has(bindingIdentityKey(call.callee))) {
        diagnostics.push(unresolvedCallDiagnostic(call));
      } else {
        pending.push(call.callee);
      }
    }
  }

  const reached = new Set<string>();
  while (pending.length > 0) {
    const functionId = pending.shift()!;
    const key = bindingIdentityKey(functionId);
    if (reached.has(key)) continue;
    if (!known.has(key)) throw new Error("A root references a missing semantic function");
    reached.add(key);
    for (const call of calls.get(key) ?? []) {
      if (!known.has(bindingIdentityKey(call.callee))) {
        diagnostics.push(unresolvedCallDiagnostic(call));
      } else {
        pending.push(call.callee);
      }
    }
  }
  return Object.freeze({ functions: reached, diagnostics: Object.freeze(diagnostics) });
}

/** Find the first direct or indirect recursion cycle in stable semantic order. */
function recursionDiagnostic(
  functions: readonly SemanticFunction[],
  calls: ReadonlyMap<string, readonly CallEdge[]>,
): ProjectDiagnostic | null {
  for (const fn of functions) {
    const self = (calls.get(bindingIdentityKey(fn.id)) ?? []).find(
      (call) => bindingIdentityKey(call.callee) === bindingIdentityKey(fn.id),
    );
    if (self !== undefined) {
      return projectDiagnostic(
        "E10180",
        `Direct recursion — function '${fn.name ?? "<function>"}' calls itself; use iteration or an explicit fixed-capacity work structure`,
        self.span,
      );
    }
  }

  const state = new Map<string, "visiting" | "done">();
  const stack: { readonly key: string; readonly via: SourceSpan | null }[] = [];
  const byKey = new Map(functions.map((fn) => [bindingIdentityKey(fn.id), fn] as const));
  const visit = (key: string, via: SourceSpan | null): ProjectDiagnostic | null => {
    const activeIndex = stack.findIndex((item) => item.key === key);
    if (activeIndex >= 0) {
      const cycle = [...stack.slice(activeIndex), { key, via }];
      const spans = cycle.slice(1).flatMap((item) => (item.via === null ? [] : [item.via]));
      const names = cycle.map(
        ({ key: item }) => byKey.get(item)?.name?.split(".").at(-1) ?? "<function>",
      );
      return Object.freeze({
        ...projectDiagnostic(
          "E10181",
          `Indirect recursion detected — cycle: ${names.join(" → ")}`,
          spans[0] ?? byKey.get(key)?.source ?? null,
        ),
        related: Object.freeze(
          spans.map((span) => Object.freeze({ span, message: "Call edge in recursive cycle" })),
        ),
      });
    }
    if (state.get(key) === "done") return null;
    state.set(key, "visiting");
    stack.push({ key, via });
    for (const call of calls.get(key) ?? []) {
      const diagnostic = visit(bindingIdentityKey(call.callee), call.span);
      if (diagnostic !== null) return diagnostic;
    }
    stack.pop();
    state.set(key, "done");
    return null;
  };
  for (const fn of functions) {
    const diagnostic = visit(bindingIdentityKey(fn.id), null);
    if (diagnostic !== null) return diagnostic;
  }
  return null;
}

/** Build the reachable direct graph in semantic identity order. */
function closeCallGraph(
  functions: readonly SemanticFunction[],
  calls: ReadonlyMap<string, readonly CallEdge[]>,
  reachable: ReadonlySet<string>,
): readonly CallGraphNode[] {
  return Object.freeze(
    functions
      .filter((fn) => reachable.has(bindingIdentityKey(fn.id)))
      .map((fn) => {
        const unique = new Map<string, BindingId>();
        for (const call of calls.get(bindingIdentityKey(fn.id)) ?? []) {
          unique.set(bindingIdentityKey(call.callee), call.callee);
        }
        return Object.freeze({
          function: fn.id,
          callees: Object.freeze([...unique.values()].sort(compareBindings)),
        });
      }),
  );
}

/** Retain the frontend's proved transitive effects for reachable functions only. */
function closeEffects(
  functions: readonly SemanticFunction[],
  effects: readonly EffectSummary[],
  reachable: ReadonlySet<string>,
): readonly WholeProgramEffect[] {
  const byFunction = new Map(
    effects.map((effect) => [bindingIdentityKey(effect.function), effect] as const),
  );
  return Object.freeze(
    functions.flatMap((fn) => {
      if (!reachable.has(bindingIdentityKey(fn.id))) return [];
      const effect = byFunction.get(bindingIdentityKey(fn.id));
      if (effect !== undefined) return [effect];
      const hasUnprovedEffect = reachableBlocks(fn.entry, fn.blocks).some((block) =>
        block.operations.some((operation) =>
          ["call", "load", "store", "memory-read", "memory-write", "platform"].includes(
            operation.kind,
          ),
        ),
      );
      if (hasUnprovedEffect) {
        throw new Error("Reachable semantic effects are missing their frontend proof");
      }
      return [
        Object.freeze({
          function: fn.id,
          reads: Object.freeze([]),
          writes: Object.freeze([]),
          operationEffects: Object.freeze([]),
          opaque: false,
        }),
      ];
    }),
  );
}

/** Return the global place root referenced by an operation, when present. */
function operationPlaceRoot(operation: SemanticOperation): BindingId | null {
  if (
    operation.kind === "load" ||
    operation.kind === "store" ||
    operation.kind === "place-address"
  ) {
    return operation.place.root;
  }
  return null;
}

/** Close assets through reachable operations and the global values they reference. */
function reachableAssetIds(
  semantic: SemanticProgram,
  functions: readonly SemanticFunction[],
  reachable: ReadonlySet<string>,
): ReadonlySet<string> {
  // A source resident constant owns its bytes even when every observed element folds away.
  const assets = new Set(semantic.residentAssetRoots ?? []);
  const globals = new Map(
    semantic.globals.map((global) => [bindingIdentityKey(global.id), global] as const),
  );
  const pendingGlobals: BindingId[] = [...semantic.initializerOrder];
  const scan = (blocks: readonly SemanticBlock[]): void => {
    for (const block of blocks) {
      for (const operation of block.operations) {
        if (operation.kind === "embedded-address") assets.add(operation.asset);
        const root = operationPlaceRoot(operation);
        if (root !== null && globals.has(bindingIdentityKey(root))) pendingGlobals.push(root);
      }
    }
  };
  for (const fn of functions) {
    if (reachable.has(bindingIdentityKey(fn.id))) scan(reachableBlocks(fn.entry, fn.blocks));
  }

  const scannedGlobals = new Set<string>();
  while (pendingGlobals.length > 0) {
    const id = pendingGlobals.shift()!;
    const key = bindingIdentityKey(id);
    if (scannedGlobals.has(key)) continue;
    scannedGlobals.add(key);
    const global = globals.get(key);
    if (global?.entry !== null && global?.entry !== undefined) {
      scan(reachableBlocks(global.entry, global.blocks));
    }
  }
  return assets;
}

/**
 * Close roots, calls, effects, assets and value lifetimes before storage allocation.
 * Optional selected address windows prove that known raw writes cannot alter
 * retained global values; callers without these facts stay conservative.
 * An optimized build also leaves out the code after an endless loop. Every diagnostic
 * is decided on the complete source, so the choice cannot add or hide one.
 */
export function closeWholeProgram(
  semantic: SemanticProgram,
  interrupts?: InterruptProfileFacts,
  addressSpace?: Pick<TargetProfile["storage"], "ram" | "zeroPage">,
  omitUnreachable = false,
): WholeProgramResult {
  const functions = [...semantic.functions].sort((left, right) =>
    compareBindings(left.id, right.id),
  );
  const targets = resolveTargetSets(
    semantic,
    new Set(interrupts?.sinks.map(({ capability }) => capability) ?? []),
  );
  const indirectTargets = targets.indirect;
  const calls = functionCalls(functions, indirectTargets);
  const callable = callableRoots(semantic, functions);
  let reachability = closeReachableFunctions(semantic, functions, calls, indirectTargets, callable);
  if (reachability.diagnostics.length > 0) {
    return Object.freeze({ kind: "error", diagnostics: reachability.diagnostics });
  }
  let selected = reachableInterruptRoutes(
    semantic,
    reachability.functions,
    targets.handlers,
    interrupts,
  );
  while (selected.diagnostics.length === 0) {
    const next = closeReachableFunctions(semantic, functions, calls, indirectTargets, [
      ...callable,
      ...selected.routes.map(({ handler }) => handler),
      ...addressedInterruptHandlers(semantic, functions, reachability.functions),
    ]);
    if (next.diagnostics.length > 0)
      return Object.freeze({ kind: "error", diagnostics: next.diagnostics });
    if (next.functions.size === reachability.functions.size) break;
    reachability = next;
    selected = reachableInterruptRoutes(
      semantic,
      reachability.functions,
      targets.handlers,
      interrupts,
    );
  }
  if (selected.diagnostics.length > 0) {
    return Object.freeze({ kind: "error", diagnostics: selected.diagnostics });
  }
  const reachable = reachability.functions;
  const reachableFunctionRecords = functions.filter((fn) =>
    reachable.has(bindingIdentityKey(fn.id)),
  );
  const recursion = recursionDiagnostic(reachableFunctionRecords, calls);
  if (recursion !== null) {
    return Object.freeze({ kind: "error", diagnostics: Object.freeze([recursion]) });
  }
  const observableSemantic = retainObservableGlobals(semantic, reachable, addressSpace);
  const closedSemantic = closeCallContinuations(observableSemantic, reachable);
  // A function whose address is taken may be entered from code no call shows.
  const retainedSemantic =
    omitUnreachable && callable.length === 0
      ? omitCodeAfterEndlessLoops(closedSemantic, reachable)
      : closedSemantic;
  const ownership =
    interrupts === undefined
      ? undefined
      : checkInterruptOwnership(
          retainedSemantic,
          reachable,
          indirectTargets,
          selected.routes,
          addressSpace,
          interrupts.variants.some(({ id }) => id === "c64_raw_irq"),
        );
  if (ownership !== undefined && ownership.diagnostics.length > 0) {
    return Object.freeze({ kind: "error", diagnostics: ownership.diagnostics });
  }

  const reachableFunctions = createImmutableArray(
    reachableFunctionRecords.map(({ id }) => id),
  ).value;
  const globals = new Map(
    retainedSemantic.globals.map((global) => [bindingIdentityKey(global.id), global] as const),
  );
  const initializers = createImmutableArray(
    semantic.initializerOrder.map((binding) => {
      const global = globals.get(bindingIdentityKey(binding));
      if (global === undefined || global.entry === null) {
        throw new Error("Initializer root does not resolve to executable semantic control flow");
      }
      const blocks = reachableBlocks(global.entry, global.blocks);
      const callees = new Map<string, BindingId>();
      for (const call of callsIn(blocks, indirectTargets)) {
        callees.set(bindingIdentityKey(call.callee), call.callee);
      }
      return createImmutableRecord({
        binding,
        callees: createImmutableArray([...callees.values()].sort(compareBindings)).value,
        lifetimes: publishValueLifetimes({ id: binding, entry: global.entry, blocks }),
      }).value;
    }),
  ).value;
  const roots: ProgramRoot[] = [createImmutableRecord({ kind: "startup" }).value];
  roots.push(
    ...semantic.initializerOrder.map(
      (binding) => createImmutableRecord({ kind: "initializer" as const, binding }).value,
    ),
    createImmutableRecord({ kind: "main", function: semantic.main }).value,
    ...callable
      .filter((id) => bindingIdentityKey(id) !== bindingIdentityKey(semantic.main))
      .map((id) => createImmutableRecord({ kind: "callable" as const, function: id }).value),
    ...selected.routes.map(
      ({ handler, sink }) =>
        createImmutableRecord({
          kind: "interrupt" as const,
          function: handler,
          variant: sink.variant,
          domain: sink.domain,
        }).value,
    ),
  );
  const reachableAssets = reachableAssetIds(retainedSemantic, functions, reachable);
  const callGraph = closeCallGraph(functions, calls, reachable);
  const domainAnalysis = analyzeInterruptDomains(retainedSemantic, roots, callGraph);

  // Borrowed frontend/profile facts and the native target Map remain full-walk
  // boundaries. Constructing this wrapper never adopts or registers those children.
  const program: WholeProgram = createImmutableRecord({
    semantic: retainedSemantic,
    ...(retainedSemantic === observableSemantic ? {} : { semanticBeforeProjection: semantic }),
    roots: createImmutableArray(roots).value,
    callGraph,
    indirectTargets,
    interruptRoutes: selected.routes,
    ...(ownership === undefined ? {} : { interruptOwnership: ownership }),
    executionDomains: domainAnalysis.functions,
    diagnostics: domainAnalysis.diagnostics,
    initializers,
    effects: closeEffects(functions, semantic.effects ?? [], reachable),
    lifetimes: createImmutableArray(
      functions
        .filter((fn) => reachable.has(bindingIdentityKey(fn.id)))
        .flatMap((fn) => publishValueLifetimes(fn)),
    ).value,
    reachableFunctions,
    reachableAssets: createImmutableArray(
      semantic.assets.filter(({ id }) => reachableAssets.has(id)).map(({ id }) => id),
    ).value,
    reachableLoadUnits: createImmutableArray(
      [
        ...new Set(
          retainedSemantic.functions
            .filter((fn) => reachable.has(bindingIdentityKey(fn.id)))
            .flatMap((fn) =>
              fn.blocks.flatMap((block) =>
                block.operations.flatMap((operation) =>
                  operation.kind === "load-unit" ? [operation.unitId] : [],
                ),
              ),
            ),
        ),
      ].sort(),
    ).value,
  }).value;
  const contextAnalysis = analyzeInterruptContexts(program, addressSpace);
  if (contextAnalysis.diagnostics.length > 0) {
    return Object.freeze({ kind: "error", diagnostics: contextAnalysis.diagnostics });
  }
  const completed = createImmutableRecord({
    ...program,
    interruptContextAnalysis: contextAnalysis,
  }).value;
  const returnedLocalDestinations = proveReturnedLocalDestinations(completed, addressSpace);
  return Object.freeze({
    kind: "complete",
    program:
      returnedLocalDestinations.length === 0
        ? completed
        : createImmutableRecord({
            ...completed,
            returnedLocalDestinations,
          }).value,
  });
}

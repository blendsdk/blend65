import { bindingIdentityKey } from "../frontend/semantic-types.js";
import {
  createImmutableArray,
  createImmutableMap,
  createImmutableRecord,
  createImmutableSet,
} from "../internal/sealed-data.js";
import { projectDiagnostic } from "../project/diagnostics.js";
import type { ProjectDiagnostic } from "../project/types.js";
import type { BlockId, SemanticOperation } from "./operations.js";
import { interruptExecutionKey } from "./interrupt-context-facts.js";
import type {
  InterruptCodeInvocation,
  InterruptContextAnalysis,
} from "./interrupt-context-facts.js";
import type { InterruptExecutionContext } from "./interrupt-contexts.js";
import { independentInterruptCallableBodies } from "./interrupt-context-walk.js";
import type { WholeProgram } from "./whole-program.js";

/** Compare emitted ABI contexts without turning an incoming physical word into a new home. */
function emissionContextKey(node: Pick<InterruptCodeInvocation, "body" | "context">): string {
  const { context } = node;
  return JSON.stringify([
    bindingIdentityKey(node.body.id),
    context.domain,
    context.activationRoot ?? null,
    context.activationRoot === undefined ? context.irq : (context.localIrqDepth ?? 0),
    context.activationRoot === undefined ? context.nmi : (context.localNmiDepth ?? 0),
  ]);
}

/**
 * Canonicalize the already-closed restore/call policies in the existing emission
 * descriptors. This visits proved ordinary call edges, not source CFGs or new
 * incoming states. The closed ordinary call graph is acyclic; external interrupt
 * recurrence is deliberately absent from these edges. No runtime selector or
 * storage frame is produced. Only differing machine policies create variants.
 */
export function closeInterruptCodeVariants(
  nodes: readonly InterruptCodeInvocation[],
  program: WholeProgram,
): Required<
  Pick<
    InterruptContextAnalysis,
    "contexts" | "reached" | "cia2Restores" | "cia2Calls" | "diagnostics"
  >
> {
  const contexts = new Map<string, InterruptExecutionContext[]>();
  const reached = new Map<string, Map<BlockId, Set<number>>>();
  const restores = new Map<string, ReadonlySet<SemanticOperation>>();
  const calls = new Map<
    string,
    ReadonlyMap<SemanticOperation, ReadonlyMap<string, InterruptExecutionContext>>
  >();
  const diagnostics: ProjectDiagnostic[] = [];
  const identities = new Map(nodes.map((node, index) => [node, index]));
  const memo = new Map<string, InterruptExecutionContext>();
  const variants = new Map<string, string>();

  /** Group only ABI-compatible already-proved choices; no device facts are joined here. */
  const groups = (
    choices: Iterable<InterruptCodeInvocation>,
  ): Map<string, InterruptCodeInvocation[]> => {
    const grouped = new Map<string, InterruptCodeInvocation[]>();
    for (const node of choices) {
      const key = emissionContextKey(node);
      const current = grouped.get(key) ?? [];
      current.push(node);
      grouped.set(key, current);
    }
    return grouped;
  };
  /** A body cannot choose between incompatible device releases without source evidence. */
  const fail = (operation: SemanticOperation): void => {
    const source =
      operation.kind === "platform"
        ? operation.capability
        : operation.kind === "call" || operation.kind === "indirect-call"
          ? "ordinary call"
          : operation.kind;
    diagnostics.push(
      projectDiagnostic(
        "E10278",
        `Interrupt ownership for sink 'c64.system.setNMIExclusive' is invalid at '${source}' — release policy differs on unresolved paths of one emitted call/body`,
        operation.span,
      ),
    );
  };
  /** Project a finite set of observed choices and reuse its identical machine policy. */
  const project = (choices: readonly InterruptCodeInvocation[]): InterruptExecutionContext => {
    const key = JSON.stringify(choices.map((node) => identities.get(node)!).sort((a, b) => a - b));
    const previous = memo.get(key);
    if (previous !== undefined) return previous;
    const first = choices[0]!;
    const owner = bindingIdentityKey(first.body.id);
    const policies = new Map<SemanticOperation, Set<string>>();
    const edges = new Map<SemanticOperation, Set<InterruptCodeInvocation>>();
    for (const node of choices) {
      for (const [operation, alternatives] of node.restores) {
        const union = policies.get(operation) ?? new Set<string>();
        for (const policy of alternatives) union.add(policy);
        policies.set(operation, union);
      }
      for (const [operation, targets] of node.calls) {
        const union = edges.get(operation) ?? new Set<InterruptCodeInvocation>();
        for (const target of targets) union.add(target);
        edges.set(operation, union);
      }
    }
    const handbacks = new Set<SemanticOperation>();
    for (const [operation, alternatives] of policies) {
      if (!alternatives.has("stock-typed")) continue;
      if (alternatives.has("ordinary")) fail(operation);
      else handbacks.add(operation);
    }
    const selectedCalls = new Map<
      SemanticOperation,
      ReadonlyMap<string, InterruptExecutionContext>
    >();
    const childPolicies: string[] = [];
    for (const [operation, targets] of edges) {
      const selected = new Map<string, InterruptExecutionContext>();
      for (const children of groups(targets).values()) {
        const childOwner = bindingIdentityKey(children[0]!.body.id);
        const context = project(children);
        if (selected.has(childOwner)) fail(operation);
        selected.set(childOwner, context);
        if (context.releaseVariant !== undefined)
          childPolicies.push(
            JSON.stringify([
              operation.span,
              childOwner,
              emissionContextKey(children[0]!),
              context.releaseVariant,
            ]),
          );
      }
      selectedCalls.set(operation, createImmutableMap(selected).value);
    }
    const signature =
      handbacks.size === 0 && childPolicies.length === 0
        ? null
        : JSON.stringify([
            [...handbacks].map((operation) => JSON.stringify(operation.span)).sort(),
            childPolicies.sort(),
          ]);
    let variant = signature === null ? undefined : variants.get(signature);
    if (signature !== null && variant === undefined) {
      variant = `c${variants.size}`;
      variants.set(signature, variant);
    }
    const context = createImmutableRecord({
      ...first.context,
      ...(variant === undefined ? {} : { releaseVariant: variant }),
    }).value;
    memo.set(key, context);
    const points = new Map<BlockId, Set<number>>();
    for (const node of choices)
      for (const [block, indexes] of node.reached) {
        const union = points.get(block) ?? new Set<number>();
        for (const index of indexes) union.add(index);
        points.set(block, union);
      }
    // Several execution descriptors share one policy. Publish each container
    // once so immutability does not change those original alias relationships.
    const publishedHandbacks = createImmutableSet(handbacks).value;
    const publishedCalls = createImmutableMap(selectedCalls).value;
    for (const node of choices) {
      const descriptor = createImmutableRecord({
        ...node.context,
        ...(variant === undefined ? {} : { releaseVariant: variant }),
      }).value;
      const execution = interruptExecutionKey(owner, descriptor);
      const entries = contexts.get(owner) ?? [];
      if (!entries.some((entry) => interruptExecutionKey(owner, entry) === execution))
        entries.push(descriptor);
      contexts.set(owner, entries);
      const union = reached.get(execution) ?? new Map<BlockId, Set<number>>();
      for (const [block, indexes] of points) {
        const current = union.get(block) ?? new Set<number>();
        for (const index of indexes) current.add(index);
        union.set(block, current);
      }
      reached.set(execution, union);
      restores.set(execution, publishedHandbacks);
      calls.set(execution, publishedCalls);
    }
    return context;
  };
  const roots = new Set([
    bindingIdentityKey(program.semantic.main),
    ...program.semantic.initializerOrder.map(bindingIdentityKey),
    ...independentInterruptCallableBodies(
      program,
      new Map(nodes.map((node) => [bindingIdentityKey(node.body.id), node.body])),
      true,
    ).map((body) => bindingIdentityKey(body.id)),
  ]);
  for (const choices of groups(
    nodes.filter(
      (node) =>
        roots.has(bindingIdentityKey(node.body.id)) ||
        ("entryKind" in node.body && node.body.entryKind === "interrupt"),
    ),
  ).values())
    project(choices);
  return createImmutableRecord({
    contexts: createImmutableMap(
      [...contexts].map(([key, entries]) => [key, createImmutableArray(entries).value] as const),
    ).value,
    reached: createImmutableMap(
      [...reached].map(
        ([key, blocks]) =>
          [
            key,
            createImmutableMap(
              [...blocks].map(
                ([block, indexes]) => [block, createImmutableSet(indexes).value] as const,
              ),
            ).value,
          ] as const,
      ),
    ).value,
    cia2Restores: createImmutableMap(restores).value,
    cia2Calls: createImmutableMap(calls).value,
    diagnostics: createImmutableArray(diagnostics).value,
  }).value;
}

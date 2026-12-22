import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { placeUses } from "./aggregate-place-proof.js";
import type { BlockId, SemanticBlock, SemanticOperation, ValueId } from "./operations.js";

/** Inclusive nonnegative maxima, valid only on every path reaching this position. */
interface GuardFacts {
  /** Already evaluated values keep their meaning when their source binding changes. */
  readonly values: Map<ValueId, bigint>;
  /** Only unexposed function-local scalar bindings may be read again under a guard. */
  readonly bindings: Map<string, bigint>;
  /** A load still equals its binding until that binding is written. */
  readonly loads: Map<ValueId, string>;
}

/** Start without assumptions about parameters, globals, or a previous loop iteration. */
function emptyFacts(): GuardFacts {
  return { values: new Map(), bindings: new Map(), loads: new Map() };
}

/** Keep edge states independent when one successor gains a comparison fact. */
function copyFacts(facts: GuardFacts): GuardFacts {
  return {
    values: new Map(facts.values),
    bindings: new Map(facts.bindings),
    loads: new Map(facts.loads),
  };
}

/** A join keeps only common facts and the larger maximum of all possible paths. */
function joinFacts(paths: readonly GuardFacts[]): GuardFacts {
  if (paths.length === 0) return emptyFacts();
  const joined = copyFacts(paths[0]!);
  for (const path of paths.slice(1)) {
    for (const bounds of ["values", "bindings"] as const) {
      for (const [key, bound] of joined[bounds]) {
        const other = path[bounds].get(key);
        if (other === undefined) joined[bounds].delete(key);
        else if (other > bound) joined[bounds].set(key, other);
      }
    }
    for (const [value, root] of joined.loads)
      if (path.loads.get(value) !== root) joined.loads.delete(value);
  }
  return joined;
}

/** Compare maps by content so convergence does not depend on traversal order. */
function sameFacts(left: GuardFacts, right: GuardFacts): boolean {
  return (["values", "bindings", "loads"] as const).every(
    (kind) =>
      left[kind].size === right[kind].size &&
      [...left[kind]].every(([key, value]) => right[kind].get(key) === value),
  );
}

/**
 * Drop every bound the loop itself changes that grew since the edge's previous
 * facts. A loop that keeps raising a value then reaches a fixed point after one
 * more visit, while a fact an enclosing loop tightened stays intact.
 */
function widen(previous: GuardFacts, next: GuardFacts, changed: ReadonlySet<string>): void {
  for (const kind of ["values", "bindings"] as const)
    for (const [key, bound] of next[kind]) {
      const old = previous[kind].get(key);
      if (old !== undefined && bound > old && changed.has(key)) next[kind].delete(key);
    }
}

/** Invalidate reloads, but not the immutable values captured before this write. */
function forgetBinding(facts: GuardFacts, root: string): void {
  facts.bindings.delete(root);
  for (const [value, binding] of facts.loads) if (binding === root) facts.loads.delete(value);
}

/** A private counter whose every value is `start + k * step` for some k >= 0. */
export interface SteppedCounter {
  /** Common remainder of every start value modulo the step. */
  readonly residue: bigint;
  /** The one positive increment every update adds. */
  readonly step: bigint;
  /** Unsigned width of the counter in bits. */
  readonly width: number;
  /** Each `counter + step` operation with the loaded counter value it adds to. */
  readonly updates: readonly { readonly sum: SemanticOperation; readonly counter: ValueId }[];
}

/**
 * Find candidate counters whose stores are only `start` or `counter + step`.
 * Every store must be a literal start or the same counter plus one positive
 * literal step, every start must share one remainder modulo that step, and
 * the counter must not be excluded (shared, address-exposed or a parameter,
 * whose entry value no store describes). The residue class holds only while no
 * update wraps; the caller must prove that for every returned update.
 * @param blocks Reachable blocks of one body.
 * @param definitions Body-local immutable value definitions.
 * @param literal Existing exact literal resolver.
 * @param excluded Binding keys that may change or start outside these stores.
 * @returns Counter binding keys with their residue class.
 * @example steppedCounters(blocks, definitions, literal, excluded).get(key)
 */
export function steppedCounters(
  blocks: readonly SemanticBlock[],
  definitions: ReadonlyMap<ValueId, SemanticOperation>,
  literal: (value: ValueId) => bigint | undefined,
  excluded: ReadonlySet<string>,
): ReadonlyMap<string, SteppedCounter> {
  const starts = new Map<string, bigint[]>();
  const steps = new Map<string, bigint[]>();
  const updates = new Map<string, { sum: SemanticOperation; counter: ValueId }[]>();
  const widths = new Map<string, number>();
  const invalid = new Set<string>();
  for (const block of blocks)
    for (const operation of block.operations) {
      if (operation.kind !== "store") continue;
      const root = bindingIdentityKey(operation.place.root);
      if (operation.place.path.length !== 0) {
        invalid.add(root);
        continue;
      }
      const start = literal(operation.value);
      if (start !== undefined) {
        if (start < 0n) invalid.add(root);
        else starts.set(root, [...(starts.get(root) ?? []), start]);
        continue;
      }
      const sum = definitions.get(operation.value);
      if (sum?.kind !== "binary" || sum.operator !== "+" || sum.integer?.signed !== false) {
        invalid.add(root);
        continue;
      }
      const loadsRoot = (value: ValueId) => {
        const load = definitions.get(value);
        return (
          load?.kind === "load" &&
          load.place.path.length === 0 &&
          bindingIdentityKey(load.place.root) === root
        );
      };
      const counter = loadsRoot(sum.left) ? sum.left : loadsRoot(sum.right) ? sum.right : undefined;
      const step =
        counter === undefined ? undefined : literal(counter === sum.left ? sum.right : sum.left);
      if (counter === undefined || step === undefined || step <= 0n) invalid.add(root);
      else {
        steps.set(root, [...(steps.get(root) ?? []), step]);
        updates.set(root, [...(updates.get(root) ?? []), { sum, counter }]);
        widths.set(root, sum.integer.width);
      }
    }
  const result = new Map<string, SteppedCounter>();
  for (const [root, values] of steps) {
    const startValues = starts.get(root) ?? [];
    const step = values[0]!;
    if (
      invalid.has(root) ||
      excluded.has(root) ||
      startValues.length === 0 ||
      values.some((value) => value !== step)
    )
      continue;
    const residue = startValues[0]! % step;
    if (startValues.some((value) => value % step !== residue)) continue;
    result.set(
      root,
      Object.freeze({ residue, step, width: widths.get(root)!, updates: updates.get(root)! }),
    );
  }
  return result;
}

/**
 * Derive only use-site unsigned comparison bounds for the existing object-footprint
 * and runtime-shift consumers. This does not infer loop recurrence, narrow counters,
 * change source operations, or make an exact raw-address claim. Shared and address-exposed roots
 * never gain reload facts; ordinary callees cannot name an unexposed local scalar.
 * Unknown physical writes discard all reload facts. At joins, an absent bound on
 * even one path keeps the access unknown.
 *
 * @param entry Body entry with no incoming guard assumptions.
 * @param blocks Already selected reachable blocks.
 * @param definitions Body-local immutable value definitions.
 * @param unstableRoots Shared or address-exposed bindings, never safe to track by reload.
 * @param literal Existing exact literal resolver; never replaced by a bound.
 * @param baseBound Existing context-independent mask/conversion proof.
 * @param mayAliasLocals Whether an operation can change unexposed local storage, using the
 * bounds known before that operation.
 * @param observe Optional callback that sees each operation with the bounds known before it.
 * @param unsignedTypes Whether unsigned scalar types alone count as unsigned values.
 * @param recurrences Private counters whose values stay in one residue class. Supplying it
 * also adds bounded sums of two values and keeps facts across loop back edges (an edge
 * not yet reached does not erase a fact; a bound that grows on a revisit is dropped).
 * Omitting it keeps the original, loop-blind analysis.
 * @param permittedGuards Optional successful comparison blocks whose premises the consumer can close.
 * @returns Sparse per-use maxima for indexes and shift counts, before function storage closes.
 */
export function guardedOrdinalBounds(
  entry: BlockId,
  blocks: readonly SemanticBlock[],
  definitions: ReadonlyMap<ValueId, SemanticOperation>,
  unstableRoots: ReadonlySet<string>,
  literal: (value: ValueId) => bigint | undefined,
  baseBound: (value: ValueId) => bigint | undefined,
  mayAliasLocals: (
    operation: SemanticOperation,
    bound: (value: ValueId) => bigint | undefined,
  ) => boolean,
  observe?: (operation: SemanticOperation, bound: (value: ValueId) => bigint | undefined) => void,
  unsignedTypes = false,
  recurrences?: ReadonlyMap<string, SteppedCounter>,
  permittedGuards?: ReadonlySet<BlockId>,
): ReadonlyMap<SemanticOperation, ReadonlyMap<ValueId, bigint>> {
  const stepped = recurrences ?? new Map<string, SteppedCounter>();
  // The ordinary query needs a comparison edge to add a fact. The recurrence
  // query also carries masks through local copies and bounded arithmetic, even
  // in a straight-line body, so it must run without a branch.
  if (
    (recurrences === undefined || permittedGuards === undefined) &&
    !blocks.some(({ terminator }) => terminator.kind === "branch")
  )
    return new Map();
  const before = new Map<BlockId, GuardFacts>();
  const predecessors = new Map<BlockId, BlockId[]>();
  // With recurrences an edge starts unreached (undefined), so a loop's back
  // edge cannot erase what holds on entry before the walk has reached it.
  const edges = new Map<BlockId, Map<BlockId, GuardFacts | undefined>>();
  for (const block of blocks) {
    const { terminator } = block;
    const targets =
      terminator.kind === "jump"
        ? [terminator.target]
        : terminator.kind === "branch"
          ? [...new Set([terminator.whenTrue, terminator.whenFalse])]
          : [];
    edges.set(
      block.id,
      new Map(targets.map((target) => [target, recurrences ? undefined : emptyFacts()])),
    );
    for (const target of targets) {
      const incoming = predecessors.get(target) ?? [];
      incoming.push(block.id);
      predecessors.set(target, incoming);
    }
  }

  const boundOf = (value: ValueId, facts: GuardFacts): bigint | undefined =>
    facts.values.get(value) ?? baseBound(value);
  const unsigned = (value: ValueId): boolean => {
    const operation = definitions.get(value);
    if (operation === undefined) return false;
    if ("integer" in operation && operation.integer !== null)
      return operation.integer.signed === false;
    // Size mode additionally treats byte, word and enum values as unsigned even
    // when no integer facts are attached. The correctness baseline keeps its
    // existing proofs, so `none` output is unchanged.
    if (!unsignedTypes) return false;
    const type = "type" in operation ? operation.type : undefined;
    return (
      type?.kind === "enum" ||
      (type?.kind === "scalar" &&
        (type.name === "byte" || type.name === "word" || type.name === "boolean"))
    );
  };

  /** A conversion can propagate a bound only if no possible value changes. */
  const convertedBound = (value: bigint | undefined, operation: SemanticOperation) => {
    if (operation.kind !== "convert" || operation.integer === null || value === undefined)
      return undefined;
    const { width, signed } = operation.integer;
    return value <= (1n << BigInt(width - (signed ? 1 : 0))) - 1n ? value : undefined;
  };

  /** Replay actual operation order; never apply a later guard to an earlier access. */
  const walk = (
    block: SemanticBlock,
    input: GuardFacts,
    accesses?: Map<SemanticOperation, ReadonlyMap<ValueId, bigint>>,
  ): GuardFacts => {
    const facts = copyFacts(input);
    for (const operation of block.operations) {
      observe?.(operation, (value) => boundOf(value, facts));
      if (accesses !== undefined) {
        const ordinals = new Map<ValueId, bigint>();
        if (
          operation.kind === "binary" &&
          (operation.operator === "<<" || operation.operator === ">>")
        ) {
          const bound = boundOf(operation.right, facts);
          if (bound !== undefined) ordinals.set(operation.right, bound);
        }
        for (const { place } of placeUses(operation))
          for (const selection of place.path)
            if (selection.kind === "index") {
              const bound = boundOf(selection.value, facts);
              if (bound !== undefined) ordinals.set(selection.value, bound);
            }
        // Cost metadata can retain the same use-site facts for a raw address.
        // Ordinary instruction selection keeps its previous query. The eventual
        // writer still needs its authenticated complete emitted region.
        if (
          recurrences !== undefined &&
          permittedGuards !== undefined &&
          (operation.kind === "memory-read" || operation.kind === "memory-write")
        ) {
          const address = definitions.get(operation.address);
          const values =
            address?.kind === "binary" && address.operator === "+"
              ? [operation.address, address.left, address.right]
              : [operation.address];
          for (const value of values) {
            const bound = boundOf(value, facts);
            if (bound !== undefined) ordinals.set(value, bound);
          }
        }
        if (ordinals.size > 0) accesses.set(operation, ordinals);
      }
      if (mayAliasLocals(operation, (value) => boundOf(value, facts))) {
        facts.bindings.clear();
        facts.loads.clear();
      }
      if (operation.kind === "store") {
        const root = bindingIdentityKey(operation.place.root);
        const bound = boundOf(operation.value, facts);
        forgetBinding(facts, root);
        if (operation.place.path.length === 0 && !unstableRoots.has(root) && bound !== undefined)
          facts.bindings.set(root, bound);
      }
      if (!("result" in operation) || operation.result === null) continue;
      // A definition in a loop executes again; its previous iteration is not a fact.
      facts.values.delete(operation.result);
      facts.loads.delete(operation.result);
      let bound = baseBound(operation.result);
      if (operation.kind === "load" && operation.place.path.length === 0) {
        const root = bindingIdentityKey(operation.place.root);
        if (!unstableRoots.has(root)) {
          facts.loads.set(operation.result, root);
          // A metadata caller may already supply this exact load's conditional
          // recurrence bound. Losing a reaching local-copy fact does not erase
          // that separate input; its caller still owns the stated premises.
          bound = facts.bindings.get(root) ?? (permittedGuards === undefined ? undefined : bound);
        }
      } else if (operation.kind === "convert") {
        bound = convertedBound(boundOf(operation.operand, facts), operation);
      } else if (
        operation.kind === "binary" &&
        (operation.operator === "+" || (recurrences !== undefined && operation.operator === "*")) &&
        operation.integer?.signed === false
      ) {
        // A nonnegative constant scale, like addition, preserves an unsigned
        // interval only when the complete result fits its evaluation width.
        const maximumOf = (value: ValueId) => {
          const exact = literal(value);
          if (exact !== undefined) return exact >= 0n ? exact : undefined;
          return unsigned(value) ? boundOf(value, facts) : undefined;
        };
        const left = maximumOf(operation.left);
        const right = maximumOf(operation.right);
        const oneLiteral =
          literal(operation.left) !== undefined || literal(operation.right) !== undefined;
        if (
          left !== undefined &&
          right !== undefined &&
          (oneLiteral || (recurrences && operation.operator === "+"))
        ) {
          const sum = operation.operator === "*" ? left * right : left + right;
          const maximum = (1n << BigInt(operation.integer.width)) - 1n;
          if (sum <= maximum) bound = sum;
          else if (permittedGuards !== undefined) {
            // Both operands were bounded. Wrapping can lose their tighter
            // interval, but must not turn them into an unconstrained input.
            bound = maximum;
          }
        }
      } else if (
        operation.kind === "binary" &&
        operation.operator === ">>" &&
        operation.integer?.signed === false &&
        unsigned(operation.left)
      ) {
        const left = boundOf(operation.left, facts);
        const shift = literal(operation.right);
        if (left !== undefined && shift !== undefined && shift >= 0n)
          bound = shift >= BigInt(operation.integer.width) ? 0n : left >> shift;
      }
      if (bound !== undefined) facts.values.set(operation.result, bound);
    }
    return facts;
  };

  /** Refine only a real successful unsigned literal comparison edge. */
  const refine = (condition: ValueId, truth: boolean, input: GuardFacts): GuardFacts => {
    const facts = copyFacts(input);
    const comparison = definitions.get(condition);
    if (comparison?.kind !== "binary") return facts;
    let value = comparison.left;
    let limit = literal(comparison.right);
    let operator = comparison.operator;
    if (limit === undefined) {
      limit = literal(comparison.left);
      value = comparison.right;
      operator =
        ({ "<": ">", "<=": ">=", ">": "<", ">=": "<=" } as const)[
          operator as "<" | "<=" | ">" | ">="
        ] ?? operator;
    }
    if (limit === undefined || !unsigned(value)) return facts;
    const strict = (truth && operator === "<") || (!truth && operator === ">=");
    const inclusive = (truth && operator === "<=") || (!truth && operator === ">");
    if (!strict && !inclusive) return facts;
    let maximum = strict ? limit - 1n : limit;
    if (maximum < 0n) return facts;
    // A stepped counter only takes values start + k * step, so the largest
    // value that passes this guard is the last one of that class below it.
    const counter = facts.loads.get(value);
    const step = counter === undefined ? undefined : stepped.get(counter);
    if (step !== undefined && maximum >= step.residue) {
      const last = maximum - ((maximum - step.residue) % step.step);
      if (last + step.step <= (1n << BigInt(step.width)) - 1n) maximum = last;
    }
    const seen = new Set<ValueId>();
    while (!seen.has(value) && unsigned(value)) {
      seen.add(value);
      const old = boundOf(value, facts);
      const bound = old === undefined || maximum < old ? maximum : old;
      facts.values.set(value, bound);
      const root = facts.loads.get(value);
      if (root !== undefined) facts.bindings.set(root, bound);
      const definition = definitions.get(value);
      if (
        definition?.kind !== "convert" ||
        (definition.conversion !== "identity" && definition.conversion !== "zero-extend") ||
        !unsigned(definition.operand)
      )
        break;
      value = definition.operand;
    }
    return facts;
  };

  /**
   * A short-circuit Boolean merge can reach a false edge only from its false
   * alternatives. Replay the current block on each feasible incoming edge so
   * writes after the merge still invalidate reloads. This is edge selection,
   * not a general Boolean-expression or interprocedural range solver.
   */
  const selectedEdge = (block: SemanticBlock, output: GuardFacts, truth: boolean): GuardFacts => {
    if (block.terminator.kind !== "branch") return output;
    if (permittedGuards !== undefined && !permittedGuards.has(block.id)) return output;
    const condition = definitions.get(block.terminator.condition);
    if (condition?.kind !== "merge" || !block.operations.includes(condition))
      return refine(block.terminator.condition, truth, output);
    const incoming = predecessors.get(block.id) ?? [];
    if (
      incoming.length !== condition.incoming.length ||
      incoming.some((id) => !condition.incoming.some((item) => item.block === id))
    )
      return output;
    const paths: GuardFacts[] = [];
    for (const item of condition.incoming) {
      const definition = definitions.get(item.value);
      if (definition?.kind === "constant" && typeof definition.value === "boolean") {
        if (definition.value !== truth) continue;
      }
      const edge = edges.get(item.block);
      const input = edge?.get(block.id);
      if (edge === undefined || !edge.has(block.id)) return output;
      if (input === undefined) continue;
      paths.push(refine(item.value, truth, walk(block, input)));
    }
    return joinFacts(paths);
  };

  // Start every edge unknown. Revisit only successors whose incoming facts changed.
  const pending = [...blocks];
  const queued = new Set(blocks.map(({ id }) => id));
  const byId = new Map(blocks.map((block) => [block.id, block]));
  /**
   * Edges that close a cycle: in a depth-first walk from the entry, an edge
   * into a block that is still on the walk's stack. Every cycle contains one,
   * so widening only these edges ends the fixpoint without touching the
   * forward edges that carry a guard's fact into a loop body.
   */
  const retreating = new Set<string>();
  {
    const state = new Map<BlockId, "open" | "done">();
    const stack: { readonly id: BlockId; readonly next: BlockId[] }[] = [];
    const successors = (id: BlockId) => [...(edges.get(id)?.keys() ?? [])];
    state.set(entry, "open");
    stack.push({ id: entry, next: successors(entry) });
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const target = top.next.shift();
      if (target === undefined) {
        state.set(top.id, "done");
        stack.pop();
        continue;
      }
      const seen = state.get(target);
      if (seen === "open") retreating.add(`${top.id}\0${target}`);
      else if (seen === undefined && byId.has(target)) {
        state.set(target, "open");
        stack.push({ id: target, next: successors(target) });
      }
    }
  }
  /**
   * Values defined and locals stored in the natural loop of one back edge: the
   * header plus every block that reaches the edge's source without passing
   * through the header.
   */
  const loopChangeCache = new Map<string, ReadonlySet<string>>();
  const loopChanges = (source: BlockId, header: BlockId): ReadonlySet<string> => {
    const key = `${source}\0${header}`;
    const cached = loopChangeCache.get(key);
    if (cached !== undefined) return cached;
    const members = new Set<BlockId>([header, source]);
    const work = [source];
    while (work.length > 0) {
      const id = work.pop()!;
      if (id === header) continue;
      for (const predecessor of predecessors.get(id) ?? [])
        if (!members.has(predecessor)) {
          members.add(predecessor);
          work.push(predecessor);
        }
    }
    const changed = new Set<string>();
    for (const id of members)
      for (const operation of byId.get(id)?.operations ?? []) {
        if ("result" in operation && operation.result !== null) changed.add(operation.result);
        if (operation.kind === "store") changed.add(bindingIdentityKey(operation.place.root));
      }
    loopChangeCache.set(key, changed);
    return changed;
  };
  for (let cursor = 0; cursor < pending.length; cursor += 1) {
    // Widening makes the walk finite; this cap only guards that argument.
    // Drop recurrence precision, not the consumer's restrictions on usable guards.
    if (recurrences && cursor > blocks.length * 64)
      return guardedOrdinalBounds(
        entry,
        blocks,
        definitions,
        unstableRoots,
        literal,
        baseBound,
        mayAliasLocals,
        observe,
        unsignedTypes,
        undefined,
        permittedGuards,
      );
    const block = pending[cursor]!;
    queued.delete(block.id);
    const incoming = (predecessors.get(block.id) ?? []).flatMap((id) => {
      const facts = edges.get(id)!.get(block.id);
      return facts === undefined ? [] : [facts];
    });
    if (block.id === entry) incoming.push(emptyFacts());
    if (incoming.length === 0) continue;
    const input = joinFacts(incoming);
    before.set(block.id, input);
    const output = walk(block, input);
    for (const [target, previous] of edges.get(block.id)!) {
      const { terminator } = block;
      const next =
        terminator.kind === "branch" && terminator.whenTrue !== terminator.whenFalse
          ? selectedEdge(block, output, target === terminator.whenTrue)
          : output;
      if (previous !== undefined && recurrences && retreating.has(`${block.id}\0${target}`))
        widen(previous, next, loopChanges(block.id, target));
      if (previous !== undefined && sameFacts(previous, next)) continue;
      edges.get(block.id)!.set(target, next);
      if (!queued.has(target)) {
        pending.push(byId.get(target)!);
        queued.add(target);
      }
    }
  }
  const accesses = new Map<SemanticOperation, ReadonlyMap<ValueId, bigint>>();
  for (const block of blocks) {
    const input = before.get(block.id);
    if (input !== undefined) walk(block, input, accesses);
  }
  return accesses;
}

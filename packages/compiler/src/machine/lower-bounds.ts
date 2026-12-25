import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import type {
  SemanticBlock,
  SemanticFunction,
  SemanticOperation,
  SemanticPlace,
} from "../semantic/operations.js";
import {
  literalResolver,
  ordinalBoundResolver,
  rawAddressBoundResolver,
  placeMayEscapeRoot,
  placeUses,
  rawMayObserve,
  validFixedLoopFacts,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import { guardedOrdinalBounds, steppedCounters } from "../semantic/guarded-place-proof.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { counterByteWrites } from "../semantic/ordered-raw-writes.js";
import { selectedStoragePlace } from "../storage/selection.js";
import { canUseFixedCounterIndex } from "./lower-aggregate.js";
import {
  machineCost,
  machineInstruction,
  machineState,
  mayBeNegative,
  type LoweredValue,
} from "./lower-control.js";
import type {
  MachineBlock,
  MachineInstruction,
  MachineLoweringInput,
  MachineTerminator,
  FixedCounterRuntime,
} from "./machine-types.js";
import {
  loadA,
  loweringFailure,
  typeBytes,
  isSignedType,
  isReturnedLocalPlace,
  type FunctionLoweringState,
} from "./lower-state.js";

/**
 * Prove the two fixed register policies jointly, never by lexical alternation alone.
 * Unknown calls/helpers and generic index setup conservatively keep the affected
 * nest ordinary. Separate source nests remain independent deterministic choices.
 * @param state Source-admitted candidates and the ordinary target lowering context.
 * @param ordinalBounds Existing complete-count bounds used by actual shift emission.
 * @returns Only register assignments whose complete source nest has supported clobbers.
 */
export function selectFixedCounterRegisters(
  state: FunctionLoweringState,
  ordinalBounds: ReadonlyMap<SemanticOperation, ReadonlyMap<string, bigint>>,
): ReadonlyMap<FixedLoopFacts, "x" | "y"> {
  const runtime = state.fixedLoops;
  const result = new Map<FixedLoopFacts, "x" | "y">();
  if (
    runtime === undefined ||
    runtime.policy === undefined ||
    runtime.policy === "low-byte" ||
    runtime.policy === "original"
  )
    return result;
  const facts = runtime.counterFacts;
  const fn = facts[0]?.function;
  if (fn === undefined) return result;
  const definitions = valueDefinitions(fn.blocks);
  const literal = literalResolver(definitions);
  const roots = new Map<string, FixedLoopFacts>();
  for (const loop of facts) {
    roots.set(bindingIdentityKey(loop.counter), loop);
    if (loop.depth !== null)
      result.set(
        loop,
        (loop.depth + (runtime.policy.includes("y-first") ? 1 : 0)) % 2 === 0 ? "x" : "y",
      );
  }
  const control = new Set(
    facts.flatMap((loop) => [
      ...loop.header.operations,
      ...loop.update.operations,
      loop.initialization,
    ]),
  );
  const failed = new Set<FixedLoopFacts>();
  const outermost = (loop: FixedLoopFacts): FixedLoopFacts =>
    facts.reduce(
      (outer, candidate) => (candidate.members.has(outer.header.id) ? candidate : outer),
      loop,
    );
  for (const loop of facts) {
    const register = result.get(loop);
    let safe = register !== undefined;
    if (register === undefined) {
      failed.add(outermost(loop));
      continue;
    }
    if (
      facts.some(
        (child) =>
          child !== loop && loop.members.has(child.header.id) && result.get(child) === register,
      )
    )
      safe = false;
    if (
      loop.exits.some((exit) => exit.kind === "return") &&
      ((register === "x" && typeBytes(fn.result) === 2) ||
        fn.result.kind === "array" ||
        fn.result.kind === "struct")
    )
      safe = false;
    const operations = [
      ...loop.preheader.operations.slice(
        loop.preheader.operations.indexOf(loop.initialization) + 1,
      ),
      ...fn.blocks
        .filter((block) => loop.members.has(block.id))
        .flatMap((block) => block.operations),
    ];
    for (const operation of operations) {
      if (!safe) break;
      if (control.has(operation)) continue;
      if (
        [
          "call",
          "indirect-call",
          "platform",
          "aggregate",
          "place-address",
          "bcd",
          "merge",
        ].includes(operation.kind)
      ) {
        safe = false;
        break;
      }
      if (operation.kind === "memory-read" || operation.kind === "memory-write") {
        if (
          (operation.kind === "memory-read" && operation.width === 2) ||
          (register === "y" && literal(operation.address) === undefined) ||
          (register === "x" &&
            operation.kind === "memory-read" &&
            state.subtractRightInX.has(operation.result))
        )
          safe = false;
      } else if (operation.kind === "unary") {
        if (register === "x" && operation.operator === "!") safe = false;
      } else if (operation.kind === "binary") {
        const count = definitions.get(operation.right);
        const byteCount = count !== undefined && "type" in count && typeBytes(count.type) === 1;
        const maximum = ordinalBounds.get(operation)?.get(operation.right);
        const boundedCount = maximum !== undefined && maximum >= 0n && maximum < 8n;
        if (
          ["*", "/", "%"].includes(operation.operator) ||
          (["<<", ">>"].includes(operation.operator) &&
            literal(operation.right) === undefined &&
            (register === "x" ||
              typeBytes(operation.type) === 2 ||
              (!byteCount && !boundedCount))) ||
          (register === "y" &&
            (state.wordAddLeftHighInY.has(operation.result) ||
              state.wordSubtractLeftHighInY.has(operation.result)))
        )
          safe = false;
      } else if (
        ![
          "constant",
          "convert",
          "load",
          "store",
          "cpu-control",
          "function-address",
          "array-count",
        ].includes(operation.kind)
      )
        safe = false;
      if (register !== "y" || !safe) continue;
      for (const { place } of placeUses(operation)) {
        if (place.path.length === 0) continue;
        const resolved = selectedStoragePlace(place, state.sourceFacts?.storage);
        const parameter = fn.parameters.find(
          (value) => bindingIdentityKey(value.id) === bindingIdentityKey(resolved.root),
        );
        if (
          parameter?.type.kind === "array" ||
          parameter?.type.kind === "struct" ||
          (isReturnedLocalPlace(place, state) && resolved === place)
        ) {
          safe = false;
          break;
        }
        for (const part of place.path) {
          if (part.kind !== "index" || literal(part.value) !== undefined) continue;
          // Only the exact single-use source load receives a native register
          // view. A cast or staged/multiuse value still needs ordinary Y setup.
          const definition = definitions.get(part.value);
          const indexLoop =
            definition?.kind === "load" && definition.place.path.length === 0
              ? roots.get(bindingIdentityKey(definition.place.root))
              : undefined;
          const consumers = runtime.consumers.get(part.value);
          if (
            indexLoop === undefined ||
            !result.has(indexLoop) ||
            !state.singleUseValues.has(part.value) ||
            runtime.stageIds.has(
              `${bindingIdentityKey(state.owner)}:argument-stage:${part.value}`,
            ) ||
            consumers?.length !== 1 ||
            consumers[0] !== operation ||
            !(operation.kind === "load" || operation.kind === "store") ||
            !canUseFixedCounterIndex(
              place,
              operation.type,
              part.value,
              indexLoop.valueBounds.get(part.value),
              state,
              operation.span,
            )
          ) {
            safe = false;
            break;
          }
        }
      }
    }
    if (!safe) failed.add(outermost(loop));
  }
  for (const loop of facts) if (failed.has(outermost(loop))) result.delete(loop);
  return result;
}

/**
 * Identify the pure parent-plus-one initialization that a register can construct directly.
 * Both removed results must have this one use, and no intervening effect or argument
 * stage may observe them. Other initializers retain their ordinary evaluated value.
 * @param counter Selected child counter with unchanged source identities.
 * @param state Existing single-use, stage and counter-operation facts.
 * @returns The same counter, or its exact parent-read construction recipe.
 */
export function prepareParentCounterInitialization(
  counter: FixedCounterRuntime,
  state: FunctionLoweringState,
): FixedCounterRuntime {
  const runtime = state.fixedLoops;
  const { loop } = counter;
  if (
    runtime === undefined ||
    counter.register === null ||
    loop.initial.kind !== "parent-next" ||
    loop.preheader.operations.at(-1) !== loop.initialization
  )
    return counter;
  const parent = loop.initial.parent;
  const expression = loop.preheader.operations.find(
    (operation) => operation.kind === "binary" && operation.result === loop.initialization.value,
  );
  const read =
    expression?.kind === "binary"
      ? loop.preheader.operations.find(
          (operation) =>
            operation.kind === "load" &&
            operation.place.path.length === 0 &&
            bindingIdentityKey(operation.place.root) === bindingIdentityKey(parent) &&
            (expression.left === operation.result || expression.right === operation.result),
        )
      : undefined;
  if (
    read?.kind !== "load" ||
    expression?.kind !== "binary" ||
    !state.singleUseValues.has(read.result) ||
    !state.singleUseValues.has(expression.result) ||
    runtime.stageIds.has(`${bindingIdentityKey(state.owner)}:argument-stage:${read.result}`) ||
    !loop.preheader.operations
      .slice(loop.preheader.operations.indexOf(read), -1)
      .every(
        (operation) =>
          operation === read || operation === expression || operation.kind === "constant",
      )
  )
    return counter;
  const selected = { ...counter, parentInitialization: read.place };
  runtime.counterOperations.set(read, selected);
  runtime.counterOperations.set(expression, selected);
  return selected;
}

/** Normalize one folded runtime ordinal at its actual intermediate width and signedness. */
function normalizedOrdinal(value: bigint, bytes: number, signed: boolean): number {
  const modulus = 1n << BigInt(bytes * 8);
  const low = ((value % modulus) + modulus) % modulus;
  return Number(signed && low >= modulus >> 1n ? low - modulus : low);
}

/** Reinterpret stored constant bits before signed operations such as arithmetic right shift. */
function ordinalOperand(value: Extract<LoweredValue, { readonly kind: "constant" }>): bigint {
  return BigInt(normalizedOrdinal(BigInt(value.value), value.bytes, value.signed ?? false));
}

/**
 * Fold only a pure ordinal operation already admitted by an expanded loop occurrence.
 * This is not a general constant pass: callers retain source dependency, width,
 * effects and iteration proof. Unsupported arithmetic stays on ordinary lowering.
 * @param operation Original runtime operation, including its intermediate width.
 * @param values Values known at this exact source occurrence, not from a prior iteration.
 * @returns A correctly wrapped constant, or null when the supported proof is absent.
 */
export function foldFixedLoopOrdinal(
  operation: SemanticOperation,
  values: ReadonlyMap<string, LoweredValue>,
): LoweredValue | null {
  let value: bigint | undefined;
  if (operation.kind === "unary") {
    const operand = values.get(operation.operand);
    if (operand?.kind !== "constant") return null;
    if (operation.operator === "~") value = ~ordinalOperand(operand);
    else if (operation.operator === "+") value = ordinalOperand(operand);
    else if (operation.operator === "-") value = -ordinalOperand(operand);
  } else if (operation.kind === "binary") {
    const left = values.get(operation.left);
    const right = values.get(operation.right);
    if (left?.kind !== "constant" || right?.kind !== "constant") return null;
    const a = ordinalOperand(left);
    const b = ordinalOperand(right);
    if (operation.operator === "&") value = a & b;
    else if (operation.operator === "|") value = a | b;
    else if (operation.operator === "^") value = a ^ b;
    else if (operation.operator === "+") value = a + b;
    else if (operation.operator === "-") value = a - b;
    else if ((operation.operator === "<<" || operation.operator === ">>") && b >= 0n) {
      const width = BigInt(operation.integer?.width ?? typeBytes(operation.type) * 8);
      const count = b > width ? width : b;
      value = operation.operator === "<<" ? a << count : a >> count;
    }
  }
  if (
    value === undefined ||
    !("result" in operation) ||
    operation.result === null ||
    (operation.type.kind !== "scalar" && operation.type.kind !== "enum")
  )
    return null;
  const bytes = typeBytes(operation.type);
  const signed = isSignedType(operation.type);
  return Object.freeze({
    kind: "constant",
    value: normalizedOrdinal(value, bytes, signed),
    bytes,
    signed,
  });
}

/**
 * Hand existing unsigned maxima to indexed accesses and byte shifts at the actual use.
 * Source values and their homes keep their declared widths. Shared/address-exposed
 * bindings never acquire reload facts, and unknown writes/calls discard such facts.
 * Already captured immutable values retain their meaning. Without `recurrences`
 * no recurrence is inferred, which keeps every lowering's selection unchanged.
 * @param blocks Reachable blocks of one body, entry first.
 * @param input Lowering input, or the checked program and profile of an observer.
 * @param selectedLoops Loop facts of the selected representation.
 * @param sourceLoops Source-level loop facts that stay valid in either layout.
 * @param recurrences Also infer stepped counters, bounded sums of two values, facts kept
 * across loop back edges, and in-bounds indexed stores that leave locals unchanged.
 * @param permittedGuards Restrict metadata bounds to comparison premises the final consumer owns.
 * @param assumptionExclusions Retain conditional source constraints only to refuse an opaque-input
 * assumption. These answers never authorize a physical envelope or instruction selection.
 * @returns Per-use maxima for index values and shift counts.
 */
export function ordinalBoundsForFunction(
  blocks: readonly SemanticBlock[],
  input: MachineLoweringInput,
  selectedLoops: readonly FixedLoopFacts[] = [],
  sourceLoops: readonly FixedLoopFacts[] = [],
  recurrences = false,
  permittedGuards?: ReadonlySet<string>,
  assumptionExclusions = false,
): ReadonlyMap<SemanticOperation, ReadonlyMap<string, bigint>> {
  const hasIndexedAccess = blocks.some((block) =>
    block.operations.some((operation) =>
      placeUses(operation).some(({ place }) => place.path.some(({ kind }) => kind === "index")),
    ),
  );
  /**
   * A single-byte raw access may be a proved `constant + ordinal` address.
   * Its use-site bound must be derived here so the address can stay native
   * instead of being computed into a temporary word.
   */
  const hasRawAddress = blocks.some((block) =>
    block.operations.some(
      (operation) =>
        (operation.kind === "memory-read" || operation.kind === "memory-write") &&
        (operation.width === 1 || (recurrences && permittedGuards !== undefined)),
    ),
  );
  /** Wider-result shifts retain their existing full-count selection. */
  const isByteShift = (
    operation: SemanticOperation,
  ): operation is Extract<SemanticOperation, { kind: "binary" }> =>
    operation.kind === "binary" &&
    (operation.operator === "<<" || operation.operator === ">>") &&
    typeBytes(operation.type) === 1;
  if (
    !hasIndexedAccess &&
    !hasRawAddress &&
    !blocks.some(({ operations }) => operations.some(isByteShift))
  )
    return new Map();
  const definitions = valueDefinitions(blocks);
  const literal = literalResolver(definitions);
  // Constant counts use fixed-shift selection. Do not invoke a guarded walk
  // solely because a function contains a compile-time shift expression.
  if (
    !hasIndexedAccess &&
    !hasRawAddress &&
    !blocks.some(({ operations }) =>
      operations.some(
        (operation) => isByteShift(operation) && literal(operation.right) === undefined,
      ),
    )
  )
    return new Map();
  // Cycle-only metadata must retain a byte's maximum through zero extension and
  // a word local. Losing that known limit must not create an unbounded-write assumption.
  const loopBounds = new Map<string, bigint>();
  for (const loop of selectedLoops)
    for (const [value, maximum] of loop.valueBounds) {
      const previous = loopBounds.get(value);
      if (previous === undefined || maximum < previous) loopBounds.set(value, maximum);
    }
  const ordinaryBound =
    recurrences && permittedGuards !== undefined
      ? rawAddressBoundResolver(definitions, literal)
      : ordinalBoundResolver(definitions, literal);
  // Metadata may use the selected recurrence's existing value bounds as inputs
  // to this same arithmetic walk. Ordinary instruction selection is unchanged.
  const bound = (value: string): bigint | undefined =>
    recurrences && permittedGuards !== undefined
      ? (loopBounds.get(value) ?? ordinaryBound(value))
      : ordinaryBound(value);
  const unstableRoots = new Set(
    input.program.semantic.globals.map(({ id }) => bindingIdentityKey(id)),
  );
  for (const block of blocks)
    for (const operation of block.operations)
      if (operation.kind === "place-address")
        unstableRoots.add(bindingIdentityKey(operation.place.root));
  const windows = [...input.profile.storage.ram, ...input.profile.storage.zeroPage];
  /**
   * A direct call keeps a private caller local only when the callee cannot
   * write raw memory, take an address that could escape, or reach an unknown
   * callee. Read-only queries over const borrows meet that proof.
   */
  const pure = new Map<string, boolean>();
  const calleeOf = (operation: Extract<SemanticOperation, { readonly kind: "call" }>) =>
    input.program.semantic.functions.find(
      (candidate) => bindingIdentityKey(candidate.id) === bindingIdentityKey(operation.callee),
    );
  const pureQuery = (fn: SemanticFunction, seen: ReadonlySet<string> = new Set()): boolean => {
    const key = bindingIdentityKey(fn.id);
    const cached = pure.get(key);
    if (cached !== undefined) return cached;
    if (seen.has(key)) return false;
    const visiting = new Set([...seen, key]);
    const result = fn.blocks.every((block) =>
      block.operations.every((operation) => {
        if (
          operation.kind === "memory-write" ||
          operation.kind === "platform" ||
          operation.kind === "indirect-call" ||
          operation.kind === "place-address" ||
          (operation.kind === "store" && operation.place.path.length > 0)
        )
          return false;
        if (operation.kind !== "call") return true;
        const callee = calleeOf(operation);
        return callee !== undefined && pureQuery(callee, visiting);
      }),
    );
    pure.set(key, result);
    return result;
  };
  /** Whether one operation can change an otherwise unexposed local scalar. */
  const mayAliasLocals = (
    operation: SemanticOperation,
    boundAt: (value: string) => bigint | undefined = bound,
  ): boolean => {
    // A possible alias can invalidate an address proof, but cannot turn a
    // conditionally bounded source computation into positive opaque-input
    // evidence. This query's caller uses such constraints only to deny an
    // assumption; the ordinary separation query retains every alias barrier.
    if (assumptionExclusions) return false;
    // An indexed store proved inside its object writes only that object, so it
    // cannot change a local scalar whose address the program never forms.
    if (
      recurrences &&
      operation.kind === "store" &&
      operation.place.path.length > 0 &&
      !placeUses(operation).some((use) => placeMayEscapeRoot(use, boundAt))
    )
      return false;
    if (operation.kind === "call") {
      // The correctness baseline keeps its conservative call barrier.
      if (input.observerEvidence !== true) return true;
      const callee = calleeOf(operation);
      return callee === undefined || !pureQuery(callee);
    }
    return (
      operation.kind === "indirect-call" ||
      operation.kind === "platform" ||
      (operation.kind === "store" && operation.place.path.length > 0) ||
      (operation.kind === "aggregate" &&
        operation.destination?.kind === "place" &&
        operation.destination.place.path.length > 0) ||
      (operation.kind === "memory-write" &&
        rawMayObserve(literal(operation.address), operation.width, windows))
    );
  };
  // Parameters start from a caller's value that no store in this body describes.
  const counterExclusions = new Set([
    ...unstableRoots,
    ...input.program.semantic.functions.flatMap((fn) =>
      fn.parameters.map(({ id }) => bindingIdentityKey(id)),
    ),
  ]);
  /**
   * Keep only stepped counters whose every update provably does not wrap.
   * The walk runs with the candidates assumed and records each counter's bound
   * at its update; any counter whose update could wrap is dropped and the walk
   * repeats. A kept set is sound by induction: before the first wrap every
   * residue held, so the recorded bound at that update held too and rules the
   * wrap out. Each round drops at least one candidate, so this terminates.
   */
  const provedSteppedCounters = () => {
    let candidates = steppedCounters(blocks, definitions, literal, counterExclusions);
    while (candidates.size > 0) {
      const updates = new Map(
        [...candidates.values()].flatMap(({ updates }) =>
          updates.map(({ sum, counter }) => [sum, counter] as const),
        ),
      );
      const atUpdate = new Map<SemanticOperation, bigint | undefined>();
      guardedOrdinalBounds(
        blocks[0]!.id,
        blocks,
        definitions,
        unstableRoots,
        literal,
        bound,
        mayAliasLocals,
        (operation, boundAt) => {
          const counter = updates.get(operation);
          if (counter !== undefined) atUpdate.set(operation, boundAt(counter));
        },
        input.observerEvidence === true,
        candidates,
        permittedGuards,
      );
      const kept = new Map(
        [...candidates].filter(([, counter]) =>
          counter.updates.every(({ sum }) => {
            const maximum = atUpdate.get(sum);
            return (
              maximum !== undefined && maximum + counter.step <= (1n << BigInt(counter.width)) - 1n
            );
          }),
        ),
      );
      if (kept.size === candidates.size) return candidates;
      candidates = kept;
    }
    return candidates;
  };
  const guarded = guardedOrdinalBounds(
    blocks[0]!.id,
    blocks,
    definitions,
    unstableRoots,
    literal,
    bound,
    mayAliasLocals,
    undefined,
    input.observerEvidence === true,
    recurrences ? provedSteppedCounters() : undefined,
    permittedGuards,
  );
  /**
   * A straight-line block can prove a private local's mask/conversion bound
   * from its dominating store even though no comparison edge exists. This is
   * the only fact the shift consumer needs; joins keep their conservative path.
   */
  const straightBounds = new Map<SemanticOperation, ReadonlyMap<string, bigint>>();
  /**
   * The bound a private local's binding gives a value read from it, possibly
   * through conversions, or nothing.
   *
   * The binding's maximum describes a nonnegative value. A conversion leaves
   * such a value unchanged exactly when the maximum fits the conversion's own
   * range; `word(sword(sbyte(a)))` with `a` up to 511 does not, because the
   * byte conversion can turn 255 into -1 and the word conversion then into
   * 65535. Any conversion that might change the value ends the proof.
   */
  const throughConversions = (
    value: string,
    scope: ReadonlyMap<string, bigint>,
  ): bigint | undefined => {
    const conversions: Extract<SemanticOperation, { readonly kind: "convert" }>[] = [];
    let source = definitions.get(value);
    while (source?.kind === "convert") {
      conversions.push(source);
      source = definitions.get(source.operand);
    }
    if (source?.kind !== "load" || source.place.path.length !== 0) return undefined;
    const fact = scope.get(bindingIdentityKey(source.place.root));
    if (fact === undefined) return undefined;
    for (const conversion of conversions) {
      if (conversion.integer === null) return undefined;
      const { width, signed } = conversion.integer;
      if (fact > (1n << BigInt(width - (signed ? 1 : 0))) - 1n) return undefined;
    }
    return fact;
  };
  for (const block of blocks) {
    const bindings = new Map<string, bigint>();
    /**
     * The bound a private local carried when it was loaded, by loaded value.
     * The access re-reads the local's home, so the fact lasts exactly as long
     * as the binding's would: to the end of the block or the next operation
     * that may alias locals. Only optimizing builds take it, so the unoptimized
     * reference keeps its existing selection.
     */
    const loaded = new Map<string, bigint>();
    for (const operation of block.operations) {
      if (input.observerEvidence === true) {
        // An access's own index was loaded before the access itself, so it
        // keeps the fact from before the access's own alias.
        const indexed = new Map<string, bigint>();
        for (const { place } of placeUses(operation))
          for (const component of place.path) {
            if (component.kind !== "index") continue;
            const fact = loaded.get(component.value);
            if (fact !== undefined) indexed.set(component.value, fact);
          }
        if (indexed.size > 0) straightBounds.set(operation, indexed);
        if (mayAliasLocals(operation)) loaded.clear();
        if (operation.kind === "load" && operation.place.path.length === 0) {
          const fact = bindings.get(bindingIdentityKey(operation.place.root));
          if (fact !== undefined) loaded.set(operation.result, fact);
        }
      }
      // The write's own address/index is evaluated before the write, so its
      // bound survives even though the write itself may alias locals.
      const beforeAlias = operation.kind === "memory-write" ? new Map(bindings) : null;
      if (mayAliasLocals(operation)) {
        bindings.clear();
      }
      if (operation.kind === "store" && operation.place.path.length === 0) {
        const root = bindingIdentityKey(operation.place.root);
        bindings.delete(root);
        if (!unstableRoots.has(root)) {
          const fact = bound(operation.value) ?? throughConversions(operation.value, bindings);
          if (fact !== undefined) bindings.set(root, fact);
        }
      }
      if (isByteShift(operation)) {
        const fact = bound(operation.right) ?? throughConversions(operation.right, bindings);
        if (fact !== undefined) straightBounds.set(operation, new Map([[operation.right, fact]]));
      }
      if (operation.kind === "memory-read" || operation.kind === "memory-write") {
        const address = definitions.get(operation.address);
        if (address?.kind !== "binary" || address.operator !== "+") continue;
        for (const [baseValue, indexValue] of [
          [address.left, address.right],
          [address.right, address.left],
        ] as const) {
          if (literal(baseValue) === undefined) continue;
          const source = definitions.get(indexValue);
          const converted = source?.kind === "convert" ? source.operand : indexValue;
          const fact = bound(indexValue) ?? throughConversions(indexValue, beforeAlias ?? bindings);
          if (fact !== undefined)
            straightBounds.set(
              operation,
              new Map([
                [indexValue, fact],
                [converted, fact],
              ]),
            );
        }
      }
    }
  }
  const result = new Map<SemanticOperation, ReadonlyMap<string, bigint>>();
  /** Source-level loop maxima remain valid when a layout keeps the word counter. */
  const sourceBounds = new Map<string, bigint>();
  for (const loop of sourceLoops)
    for (const [value, maximum] of loop.valueBounds) {
      const previous = sourceBounds.get(value);
      if (previous === undefined || maximum < previous) sourceBounds.set(value, maximum);
    }
  const rowOrdinals = new Map<SemanticOperation, { index: string; maximum: bigint }>();
  const sourceFacts = input.sourceFacts;
  for (const loop of sourceFacts?.rawOrdinalRows ?? []) {
    if (!blocks.includes(loop.body)) continue;
    if (!validFixedLoopFacts(loop) || loop.program !== sourceFacts?.program)
      throw loweringFailure(
        "Raw row interval does not belong to this checked source",
        loop.comparison.span,
      );
    const domain = loop.bodyDomain;
    if (domain === null) continue;
    for (const write of counterByteWrites(loop))
      rowOrdinals.set(write.operation, { index: write.index, maximum: BigInt(domain.maximum) });
  }
  /**
   * Both answers bound this exact value at its use. A general byte maximum from
   * a loop must not hide a tighter mask or dominating guard. Without loop facts,
   * keep the existing use-site-before-ordinary choice and its invalidation rules.
   */
  const maximumAt = (operation: SemanticOperation, value: string): bigint | undefined => {
    const local =
      straightBounds.get(operation)?.get(value) ??
      guarded.get(operation)?.get(value) ??
      bound(value);
    const loop = loopBounds.get(value);
    if (local === undefined) return loop;
    if (loop === undefined) return local;
    return local < loop ? local : loop;
  };
  for (const block of blocks)
    for (const operation of block.operations) {
      const ordinals = new Map<string, bigint>();
      if (isByteShift(operation)) {
        const maximum = maximumAt(operation, operation.right);
        if (maximum !== undefined) ordinals.set(operation.right, maximum);
      }
      for (const { place } of placeUses(operation))
        for (const component of place.path)
          if (component.kind === "index") {
            const maximum = maximumAt(operation, component.value);
            if (maximum !== undefined) ordinals.set(component.value, maximum);
          }
      // A raw address keeps its byte ordinal's use-site bound, so the address
      // form can be selected only for a proved unsigned index below 256.
      if (
        (operation.kind === "memory-read" || operation.kind === "memory-write") &&
        (operation.width === 1 || (recurrences && permittedGuards !== undefined))
      ) {
        const row = rowOrdinals.get(operation);
        const address = definitions.get(operation.address);
        if (
          address?.kind === "binary" &&
          address.operator === "+" &&
          address.integer?.width === 16 &&
          address.integer.signed === false
        )
          for (const ordinal of [address.right, address.left]) {
            // The literal side is the base, not the ordinal; its own numeric
            // bound would otherwise win and hide the real index.
            if (literal(ordinal) !== undefined) continue;
            const definition = definitions.get(ordinal);
            const source = definition?.kind === "convert" ? definition.operand : ordinal;
            // These facts bound this use; an earlier loose fact must not hide a tighter one.
            let maximum: bigint | undefined;
            for (const candidate of [
              row?.index === ordinal ? row.maximum : undefined,
              guarded.get(operation)?.get(ordinal),
              maximumAt(operation, source),
              sourceBounds.get(source),
              maximumAt(operation, ordinal),
              sourceBounds.get(ordinal),
            ])
              if (candidate !== undefined && (maximum === undefined || candidate < maximum))
                maximum = candidate;
            if (maximum !== undefined) {
              ordinals.set(ordinal, maximum);
              break;
            }
          }
      }
      if (ordinals.size > 0) result.set(operation, ordinals);
    }
  return result;
}

/** One dynamic ordinal and the extent of the array selected at that path step. */
interface BoundsIndex {
  readonly value: string;
  readonly extent: number;
  /** Four-byte borrowed parameter home, whose final word is the runtime extent. */
  readonly countHome?: string;
}

/**
 * Whether the index already has a proved maximum below a fixed extent here.
 *
 * The maximum is the same use-site fact address selection and shift lowering
 * already rely on: a dominating guard, a mask, a conversion or a loop bound
 * that no intervening write or impure call could have invalidated. Such an
 * index cannot reach the failure path, so its check would only cost bytes and
 * cycles. A signed index keeps its check, because a maximum alone says nothing
 * about the value being negative.
 *
 * The unoptimized reference keeps every check, and so does the metadata-only
 * copy that unoptimized builds compare a candidate against, so `none` output
 * is unchanged.
 */
function provedInBounds(
  state: FunctionLoweringState,
  value: string,
  signed: boolean,
  extent: number,
): boolean {
  if (state.input.observerEvidence !== true || state.input.metadataOnly === true) return false;
  if (signed) return false;
  const maximum = state.ordinalBounds?.get(value);
  return maximum !== undefined && maximum < BigInt(extent);
}

/** Walk the declared type so each nested subscript is checked against its own extent. */
function dynamicIndices(
  place: SemanticPlace,
  state: FunctionLoweringState,
  source: SourceSpan,
): BoundsIndex[] {
  if (place.rootType === undefined) {
    throw loweringFailure("Indexed place has no declared root type for bounds checking", source);
  }
  let current = place.rootType;
  const indices: BoundsIndex[] = [];
  const parameter = state.input.program.semantic.functions
    .find(({ id }) => bindingIdentityKey(id) === bindingIdentityKey(state.owner))
    ?.parameters.find(({ id }) => bindingIdentityKey(id) === bindingIdentityKey(place.root));
  const countHome = parameter?.outerUnsized
    ? `${bindingIdentityKey(state.owner)}:parameter:${bindingIdentityKey(place.root)}`
    : null;
  let outer = true;
  for (const component of place.path) {
    if (component.kind === "field") {
      if (current.kind !== "struct") throw loweringFailure("Field has no packed struct", source);
      const field = current.fields.find(({ name }) => name === component.name);
      if (field === undefined) throw loweringFailure("Packed field is missing", source);
      current = field.type;
      continue;
    }
    if (current.kind !== "array") throw loweringFailure("Index has no fixed array", source);
    const value = state.values.get(component.value);
    if (value === undefined || value.kind === "condition" || value.kind === "register") {
      throw loweringFailure("Array ordinal was not retained before the bounds check", source);
    }
    if (outer && countHome !== null) {
      indices.push({ value: component.value, extent: current.length, countHome });
    } else if (
      value.kind !== "constant" &&
      !state.fixedLoops?.indexViews.has(component.value) &&
      !provedInBounds(state, component.value, mayBeNegative(value), current.length)
    ) {
      indices.push({ value: component.value, extent: current.length });
    }
    outer = false;
    current = current.element;
  }
  return indices;
}

/** Split one selected dynamic access into inline comparisons and a normal hot-path continuation. */
export function lowerBoundsGuards(
  place: SemanticPlace,
  state: FunctionLoweringState,
  entryLabel: string,
  prefix: readonly MachineInstruction[],
  ordinal: number,
  stopLabel: string,
  source: SourceSpan,
): { readonly blocks: readonly MachineBlock[]; readonly continuation: string } | null {
  const indices = dynamicIndices(place, state, source);
  if (indices.length === 0) return null;
  const cpu = state.input.profile.cpu;
  const blocks: MachineBlock[] = [];
  let label = entryLabel;
  let instructions = [...prefix];
  const nextLabel = (index: number, part: string) =>
    `${entryLabel}.bounds.${ordinal}.${index}.${part}`;
  const branch = (
    opcode: "bcs" | "bcc" | "bne" | "bmi",
    target: string,
    fallthrough: string,
  ): MachineTerminator =>
    Object.freeze({
      kind: "branch" as const,
      opcode,
      target,
      fallthrough,
      uses: machineState([], [opcode === "bmi" ? "n" : opcode === "bne" ? "z" : "c"]),
      cost: machineCost(cpu, opcode, "relative"),
    });
  const emit = (terminator: MachineTerminator, next: string): void => {
    blocks.push(Object.freeze({ label, instructions: Object.freeze(instructions), terminator }));
    label = next;
    instructions = [];
  };
  const immediate = (value: number) => Object.freeze({ kind: "immediate" as const, value });
  const load = (value: string, offset: number): void => {
    const retained = state.values.get(value);
    if (retained === undefined) throw loweringFailure("Array ordinal is missing", source);
    instructions.push(loadA(retained, offset, state, source));
  };

  for (const [index, selected] of indices.entries()) {
    const value = state.values.get(selected.value);
    if (value === undefined || value.kind === "condition" || value.kind === "register") {
      throw loweringFailure("Array ordinal was not retained before the bounds check", source);
    }
    const pass = nextLabel(index, "pass");
    const extent = selected.extent;
    if (selected.countHome !== undefined) {
      const count: LoweredValue = Object.freeze({
        kind: "storage",
        requestId: selected.countHome,
        offset: 2,
        bytes: 2,
      });
      if (mayBeNegative(value)) {
        load(selected.value, value.bytes - 1);
        const nonnegative = nextLabel(index, "nonnegative");
        emit(branch("bmi", stopLabel, nonnegative), nonnegative);
      }
      if (value.bytes === 1) {
        instructions.push(loadA(count, 1, state, source));
        const compareLow = nextLabel(index, "low");
        emit(branch("bne", pass, compareLow), compareLow);
      } else if (value.bytes === 2) {
        load(selected.value, 1);
        instructions.push(
          machineInstruction(
            cpu,
            "cmp",
            "storage",
            Object.freeze({ kind: "storage", requestId: selected.countHome, offset: 3 }),
            [],
            source,
          ),
        );
        const compareHigh = nextLabel(index, "high");
        emit(branch("bcc", pass, compareHigh), compareHigh);
        const compareLow = nextLabel(index, "low");
        emit(branch("bne", stopLabel, compareLow), compareLow);
      } else {
        throw loweringFailure("Array ordinal exceeds word width", source);
      }
      load(selected.value, 0);
      instructions.push(
        machineInstruction(
          cpu,
          "cmp",
          "storage",
          Object.freeze({ kind: "storage", requestId: selected.countHome, offset: 2 }),
          [],
          source,
        ),
      );
      emit(branch("bcs", stopLabel, pass), pass);
      continue;
    }
    if (extent === 0) {
      emit(
        Object.freeze({
          kind: "jump",
          opcode: "jmp",
          target: stopLabel,
          cost: machineCost(cpu, "jmp", "absolute"),
        }),
        pass,
      );
      continue;
    }
    if (value.bytes === 1) {
      if ((!value.signed && extent >= 256) || (value.signed && extent >= 128)) {
        if (value.signed) {
          load(selected.value, 0);
          emit(branch("bmi", stopLabel, pass), pass);
        }
        continue;
      }
      load(selected.value, 0);
      instructions.push(machineInstruction(cpu, "cmp", "immediate", immediate(extent), [], source));
      emit(branch("bcs", stopLabel, pass), pass);
      continue;
    }
    if (value.bytes !== 2) throw loweringFailure("Array ordinal exceeds word width", source);
    if (mayBeNegative(value) && extent >= 32768) {
      load(selected.value, 1);
      emit(branch("bmi", stopLabel, pass), pass);
      continue;
    }
    const high = extent >> 8;
    const low = extent & 0xff;
    load(selected.value, 1);
    if (high === 0) {
      const lowLabel = nextLabel(index, "low");
      emit(branch("bne", stopLabel, lowLabel), lowLabel);
    } else if (low === 0) {
      instructions.push(machineInstruction(cpu, "cmp", "immediate", immediate(high), [], source));
      emit(branch("bcs", stopLabel, pass), pass);
      continue;
    } else {
      const above = nextLabel(index, "above");
      const lowLabel = nextLabel(index, "low");
      instructions.push(machineInstruction(cpu, "cmp", "immediate", immediate(high), [], source));
      emit(branch("bcc", pass, above), above);
      emit(branch("bne", stopLabel, lowLabel), lowLabel);
    }
    load(selected.value, 0);
    instructions.push(machineInstruction(cpu, "cmp", "immediate", immediate(low), [], source));
    emit(branch("bcs", stopLabel, pass), pass);
  }
  if (blocks.length === 0) return null;
  return Object.freeze({ blocks: Object.freeze(blocks), continuation: label });
}

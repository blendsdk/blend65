import { continuationCall } from "./size-observer-continuation.js";
import { sameSpan } from "./debug-machine-ranges.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
} from "../machine/machine-types.js";
import type { StorageRange } from "../storage/storage-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { deriveFixedLoopFacts, fixedLoopValueBounds } from "../semantic/fixed-loop-facts.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { isTerminalSafetyStop } from "../machine/safety-stop.js";
import {
  bindingLabel,
  machineSuccessors as targets,
  semanticSuccessors,
} from "../machine/lower-control.js";
import {
  literalResolver,
  ordinalBoundResolver,
  rawAccessFootprint,
  constantPlaceOffset,
  valueDefinitions,
  validFixedLoopFacts,
  placeUses,
  placeMayEscapeRoot,
} from "../semantic/aggregate-place-proof.js";
import type {
  SemanticBlock,
  SemanticFunction,
  SemanticGlobal,
  SemanticOperation,
} from "../semantic/operations.js";
import { counterByteWrites } from "../semantic/ordered-raw-writes.js";
import { hasReachableCycle } from "../semantic/value-lifetimes.js";
import {
  admittedRawRam,
  byteRanges,
  c64ColorRam,
  checkLayout,
  failure,
} from "./size-observer-raw-layout.js";
import type {
  RawOperation,
  RawSite,
  ResidualEffectsResult,
  ResidualFailure,
  SidDiscardedReads,
} from "./size-observer-raw-layout.js";
import type { FinalObserverInput } from "./size-observers.js";
import { validateNamedBorrows } from "./size-observer-borrows.js";
import { validateOriginalC64Effects } from "./size-observer-c64-effects.js";
import type { BorrowValidation } from "./size-observer-borrows.js";
import { validateSelectedLoops } from "./size-observer-selected-loops.js";
import { validateComposedLowByte } from "./size-observer-low-byte-composition.js";
import { validateOriginalCallSites } from "./size-observer-original-call-sites.js";
import { originalCallGuardBounds } from "./size-observer-original-call-guards.js";
import { isOriginalByteShiftCycle } from "./size-observer-original-shifts.js";
import { isOriginalSharedByteReturn } from "./size-observer-original-returns.js";
import {
  counterHomeRequests,
  unmaterializedFillResets,
  validateHeldRawRows,
  validateScreenFills,
} from "./size-observer-screen-fill.js";
import { comparisonTailRawReads } from "./size-observer-comparison-return.js";
import {
  rawReadCycle,
  rawReadCycleOwnedWord,
  validateRawReadCycleLayout,
} from "./size-observer-raw-read-cycle.js";
import { protectedWriteFailure } from "./size-observer-protected-writes.js";
import type { ProvedFills } from "./size-observer-fill-events.js";
import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { unchangedRawBody } from "./size-observer-unchanged-raw.js";
import { countedRawBounds } from "./size-observer-counted-ranges.js";

export type { ResidualEffectsResult } from "./size-observer-raw-layout.js";

/** Match one plain immediate load without relying on its source association. */
function clearLoad(instruction: MachineInstruction | undefined, opcode: string, value: number) {
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value
  );
}

/**
 * Close the one placed wraparound construction before allowing its arithmetic
 * base to overlap code. Start and termination establish Y=$F6..$FF; the bus
 * decoder then checks each discarded read and each actual destination separately.
 */
function wrappingResultClear(
  input: FinalObserverInput,
): MachineInstruction | ResidualFailure | null {
  const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
  const owner = facts?.wrappingResultClear;
  if (facts === undefined || owner === undefined) return null;
  const reject = (reason: string) => failure("rejected", reason, owner.source);
  const profile = input.checked.profile;
  const source = input.checked.program;
  const [route] = source.interruptRoutes ?? [];
  const context = source.interruptContextAnalysis;
  const savedLinks = [...(context?.bindings.values() ?? [])];
  const callback = source.semantic.functions.find(({ id }) => id === route?.handler);
  const [handler] = callback?.blocks ?? [];
  // The only generated asynchronous route is installed after the clear. Before
  // that installation the selected KERNAL profile supplies the stock prior owner.
  if (
    profile.id !== "c64-pal-prg-kernal-6581" ||
    input.reference.kind !== "feasible" ||
    source.interruptOwnership?.diagnostics.length !== 0 ||
    source.interruptRoutes?.length !== 1 ||
    route?.variant.id !== "c64_kernal_nminv_chain" ||
    context?.diagnostics.length !== 0 ||
    savedLinks.length !== 1 ||
    savedLinks[0]!.captures.length === 0 ||
    savedLinks[0]!.captures.some(
      (capture) =>
        capture.predecessor !== "stock:nmi" ||
        capture.entry.route.installation !== route.installation ||
        capture.entry.tail !== savedLinks[0]!.requestId,
    ) ||
    !owner.blocks.some(({ operations }) => operations.includes(route.installation)) ||
    callback?.blocks.length !== 1 ||
    handler?.terminator.kind !== "return" ||
    handler.operations.some(
      ({ kind }) =>
        kind !== "constant" && kind !== "convert" && kind !== "store" && kind !== "memory-write",
    )
  )
    return reject("Wrapping result clear lacks its sole scoped cooperative interrupt route");

  const found = input.candidate.shared.layout.program.functions.filter(
    (fn) => fn.sourceFunction === owner.id,
  );
  const [fn] = found;
  const [entry, loop, tail] = fn?.blocks ?? [];
  const result = facts.functions.get(owner)?.storage?.result?.origin.place;
  const label = result === undefined ? undefined : bindingLabel("global", result.root);
  const home = input.candidate.shared.layout.intervals.find(({ id }) => id === label);
  const [store, advance] = loop?.instructions ?? [];
  const [restoreY, quality, qualityStore, save, mask] = tail?.instructions ?? [];
  const operand = store?.operand;
  const last = qualityStore?.operand;
  if (
    found.length !== 1 ||
    fn === undefined ||
    !entry ||
    !loop ||
    !tail ||
    entry.label !== owner.entry ||
    entry.origin === undefined ||
    loop.origin === undefined ||
    tail.origin === undefined ||
    fn.origin !== entry.origin ||
    entry.instructions.length !== 2 ||
    !clearLoad(entry.instructions[0], "lda", 0) ||
    !clearLoad(entry.instructions[1], "ldy", 0xf6) ||
    entry.terminator.kind !== "fallthrough" ||
    entry.terminator.target !== loop.label ||
    loop.origin !== entry.origin + 4 ||
    loop.instructions.length !== 2 ||
    store?.opcode !== "sta" ||
    store.mode !== "absolute-y" ||
    operand?.kind !== "label" ||
    operand.label !== label ||
    operand.offset !== -0xf6 ||
    operand.addressByte !== undefined ||
    operand.transform !== undefined ||
    operand.addressTransform !== undefined ||
    advance?.opcode !== "iny" ||
    advance.mode !== "implied" ||
    advance.operand !== null ||
    loop.terminator.kind !== "branch" ||
    loop.terminator.opcode !== "bne" ||
    loop.terminator.target !== loop.label ||
    loop.terminator.fallthrough !== tail.label ||
    tail.origin !== loop.origin + 6 ||
    (loop.origin & 0xff00) !== (tail.origin & 0xff00) ||
    !clearLoad(restoreY, "ldy", 7) ||
    !clearLoad(quality, "lda", 2) ||
    qualityStore?.opcode !== "sta" ||
    qualityStore.mode !== "absolute" ||
    last?.kind !== "label" ||
    last.label !== label ||
    last.offset !== 10 ||
    last.addressByte !== undefined ||
    last.transform !== undefined ||
    last.addressTransform !== undefined ||
    save?.opcode !== "php" ||
    save.mode !== "implied" ||
    save.operand !== null ||
    mask?.opcode !== "sei" ||
    mask.mode !== "implied" ||
    mask.operand !== null ||
    home === undefined ||
    (home.kind !== "bss" && home.kind !== "global") ||
    home.end !== home.start + 10 ||
    home.start - 0xf6 < profile.packager.residentStart ||
    home.end > profile.packager.residentEnd
  )
    return reject("Wrapping result clear lacks its exact placed construction and status exit");

  const program = input.candidate.shared.layout.program;
  if (
    [program.startup, ...program.functions].some(({ blocks }) =>
      blocks.some(
        (block) =>
          (block !== entry &&
            block !== loop &&
            targets(block).some((next) => next === loop.label || next === tail.label)) ||
          block.instructions.some(
            ({ operand }) =>
              operand?.kind === "label" &&
              (operand.label === loop.label || operand.label === tail.label),
          ),
      ),
    )
  )
    return reject("Wrapping result clear has an additional entry");

  const labels = new Map([[operand.label, home.start]]);
  for (let index = 0xf6; index <= 0xff; index += 1) {
    const accesses = instructionAccessEnvelope({
      cpu: profile.cpu,
      instruction: store,
      pc: loop.origin,
      labels,
      index: { start: index, end: index },
    });
    const writes = accesses?.filter(({ kind }) => kind === "write");
    const expected = home.start + index - 0xf6;
    if (
      accesses === null ||
      !accesses.every(({ ranges }) => ranges.every(admittedRawRam)) ||
      !accesses.some(({ role }) => role === "dummy") ||
      writes?.length !== 1 ||
      writes[0]?.role !== "data" ||
      writes[0].ranges.length !== 1 ||
      writes[0].ranges[0]?.start !== expected ||
      writes[0].ranges[0].end !== expected
    )
      return reject("Wrapping result clear has an unproved effective write or discarded read");
  }
  return store;
}

/** Profiles qualified for this normal-RAM/startup proof; other targets retain generic fallback. */
const RAW_RAM_PROFILES = new Set([
  "c64-pal-prg-kernal-6581",
  "c64-pal-prg-kernal-8580",
  "c64-ntsc-prg-kernal-6581",
  "c64-ntsc-prg-kernal-8580",
]);

/** Source-only operations whose effects can be closed without a call or opaque state model. */
const INDUCTION_OPERATIONS = new Set([
  "constant",
  "convert",
  "load",
  "store",
  "unary",
  "binary",
  "aggregate",
  "array-count",
  "memory-read",
  "memory-write",
]);

/** Check an unchanged word counter and each source block's actual emitted continuation. */
function loopRepresentation(
  input: FinalObserverInput,
  loop: FixedLoopFacts,
  shared: FinalObserverInput["candidate"]["shared"],
  protectLoopLifetime = false,
  retainResetPrefix = false,
  pagedBlocks?: ReadonlySet<SemanticBlock>,
  heldResets?: ReadonlySet<SemanticOperation>,
  proveResetValue = false,
): ResidualFailure | null {
  const functions = shared.layout.program.functions.filter(
    (fn) => fn.sourceFunction === loop.function.id,
  );
  if (
    functions.length !== 1 ||
    functions[0]!.executionContext?.domain !== "main" ||
    functions[0]!.executionContext?.activationRoot !== undefined
  )
    return failure(
      "rejected",
      "Original induction requires one actual main construction",
      loop.comparison.span,
    );
  const fn = functions[0]!;
  const requests = counterHomeRequests(shared, loop);
  const home =
    requests.length === 1
      ? shared.certificate.certificate.homes.find((home) => home.requestId === requests[0]!.id)
      : undefined;
  if (home === undefined || home.bytes !== 2)
    return failure(
      "rejected",
      "Original induction has no actual two-byte counter home",
      loop.comparison.span,
    );
  const sourceBlocks = fn.observerBlocks;
  if (sourceBlocks === undefined)
    return failure(
      "rejected",
      "Original induction lacks actual source-block associations",
      loop.comparison.span,
    );
  const mapping = new Map(sourceBlocks);
  const actual = new Map(fn.blocks.map((block) => [block.label, block]));
  const seen = new Set<string>();
  // A fill emits no code for its loop's body and update, so this block-by-block
  // check cannot follow the function. Refusing at the fill's store leaves out
  // that fill alone, and the next attempt checks the loop without it.
  const fill = fn.constantFills?.find(
    ({ loop: inner }) => !mapping.has(inner.body) || !mapping.has(inner.update),
  );
  if (fill !== undefined)
    return failure(
      "rejected",
      "A fill leaves source blocks without code that the original induction check follows",
      fill.store.span,
    );
  if (mapping.size !== sourceBlocks.length || mapping.size !== loop.function.blocks.length)
    return failure(
      "error",
      "Original source-block membership is inconsistent",
      loop.comparison.span,
    );
  const callFailure = validateOriginalCallSites(input, loop, shared, fn);
  if (callFailure !== null) return callFailure;
  const first = (source: SemanticBlock) => mapping.get(source)?.[0];
  const aliasTargets = new Map<string, string>();
  /** Final layout may retain multiple labels at one PC, but only empty fallthroughs cost nothing. */
  const canonicalTarget = (entry: string): string | ResidualFailure => {
    const visited = new Set<string>();
    let label = entry;
    while (true) {
      const block = actual.get(label);
      if (
        visited.has(label) ||
        block === undefined ||
        block.origin === undefined ||
        !Number.isSafeInteger(block.origin) ||
        block.origin < 0 ||
        block.origin > 0xffff
      )
        return failure(
          "error",
          "Final continuation has a cycle, missing label or invalid origin",
          loop.comparison.span,
          label,
        );
      visited.add(label);
      const cached = aliasTargets.get(label);
      if (
        cached !== undefined ||
        block.instructions.length !== 0 ||
        block.terminator.kind !== "fallthrough"
      ) {
        const target = cached ?? label;
        for (const alias of visited) aliasTargets.set(alias, target);
        return target;
      }
      const next = actual.get(block.terminator.target);
      if (next === undefined || next.origin !== block.origin)
        return failure(
          "error",
          "Empty final fallthrough has inconsistent physical origins",
          loop.comparison.span,
          label,
        );
      label = next.label;
    }
  };
  const sourceById = new Map(loop.function.blocks.map((block) => [block.id, block]));
  /** Match the already emitted unit step, including the low-byte wrap edge. */
  const inPlaceUpdate = new Set<MachineInstruction>();
  if (protectLoopLifetime) {
    const isIncrement = (instruction: MachineInstruction | undefined, address: number) =>
      instruction?.source === loop.increment.span &&
      instruction.opcode === "inc" &&
      (instruction.mode === "absolute" || instruction.mode === "zero-page") &&
      instruction.operand?.kind === "absolute" &&
      instruction.operand.value === address;
    for (const label of mapping.get(loop.update) ?? []) {
      const step = actual.get(label);
      const low = step?.instructions.at(-1);
      const edge = step?.terminator;
      if (low === undefined || !isIncrement(low, home.address)) continue;
      const skip =
        edge?.kind === "branch" && edge.opcode === "bne"
          ? edge.target
          : edge?.kind === "long-branch" && edge.opcode === "beq"
            ? edge.jump.target
            : null;
      if (skip === null || (edge?.kind !== "branch" && edge?.kind !== "long-branch")) continue;
      const highBlock = actual.get(edge.fallthrough);
      const [high] = highBlock?.instructions ?? [];
      const highExit = highBlock?.terminator;
      if (
        high === undefined ||
        !isIncrement(high, home.address + 1) ||
        highBlock?.instructions.length !== 1 ||
        (highExit?.kind !== "fallthrough" && highExit?.kind !== "jump") ||
        highExit.target !== skip
      )
        continue;
      inPlaceUpdate.add(low);
      inPlaceUpdate.add(high);
    }
  }
  /**
   * Existing jump threading may bypass empty source arms while retaining their
   * labels for evidence. Permit only an instruction-free unconditional chain;
   * each retained block's own source successor is still checked separately.
   */
  const allowedTargets = (id: string): ReadonlySet<string> | null => {
    const labels = new Set<string>();
    const visited = new Set<string>();
    let source = sourceById.get(id);
    while (source !== undefined) {
      if (visited.has(source.id)) return null;
      visited.add(source.id);
      const label = first(source);
      if (label === undefined) return null;
      labels.add(label);
      const emitted = actual.get(label);
      if (
        source.operations.length !== 0 ||
        source.terminator.kind !== "jump" ||
        mapping.get(source)?.length !== 1 ||
        emitted === undefined ||
        emitted.instructions.length !== 0 ||
        (emitted.terminator.kind !== "jump" && emitted.terminator.kind !== "fallthrough")
      )
        return labels;
      source = sourceById.get(source.terminator.target);
    }
    return null;
  };
  /**
   * A returned-local aggregate construction may emit a generated byte-move
   * self-loop. Its instructions carry the aggregate operation's source span and
   * the borrow/returned-local proof owns its destination, extent and complete
   * initialization, so it is not an unproved source-control cycle.
   */
  const aggregateSpans = new Set(
    loop.function.blocks
      .flatMap((candidate) => candidate.operations)
      .filter(
        (operation): operation is Extract<SemanticOperation, { kind: "aggregate" }> =>
          operation.kind === "aggregate",
      )
      .map(
        (operation) => `${operation.span.sourceId}\0${operation.span.start}\0${operation.span.end}`,
      ),
  );
  const constructionBlock = (block: MachineBlock): boolean =>
    block.instructions.length > 0 &&
    block.instructions.every(
      (instruction) =>
        instruction.source !== null &&
        aggregateSpans.has(
          `${instruction.source.sourceId}\0${instruction.source.start}\0${instruction.source.end}`,
        ),
    );
  const writes = new Map<SemanticOperation, number[]>();
  const resetPrefix = retainResetPrefix ? rawResetPrefix(loop) : [];
  const labels = new Map(shared.layout.intervals.map(({ id, start }) => [id, start]));
  for (const source of loop.function.blocks) {
    const selected = mapping.get(source);
    if (selected === undefined || selected.length === 0)
      return failure(
        "rejected",
        "Original source block has no emitted continuation",
        loop.comparison.span,
      );
    if (pagedBlocks?.has(source)) {
      for (const label of selected) {
        if (seen.has(label))
          return failure("error", "Screen fill block also belongs to an ordinary source block");
        seen.add(label);
      }
      continue;
    }
    const ranks = new Map(selected.map((label, index) => [label, index]));
    const edge = source.terminator;
    const expected =
      edge.kind === "branch"
        ? [edge.whenTrue, edge.whenFalse]
        : edge.kind === "jump"
          ? [edge.target]
          : [];
    const exits: ReadonlySet<string>[] = [];
    for (const id of expected) {
      const sourceTargets = allowedTargets(id);
      if (sourceTargets === null)
        return failure(
          "rejected",
          "Original source has an unresolved empty continuation",
          loop.comparison.span,
        );
      const labels = new Set<string>();
      for (const label of sourceTargets) {
        const target = canonicalTarget(label);
        if (typeof target !== "string") return target;
        labels.add(target);
      }
      exits.push(labels);
    }
    const reached = new Set<string>([selected[0]!]);
    const delivered = new Set<ReadonlySet<string>>();
    for (const [rank, label] of selected.entries()) {
      const block = actual.get(label);
      const canonical =
        block?.terminator.kind === "fallthrough" && actual.has(block.terminator.target)
          ? canonicalTarget(label)
          : label;
      if (typeof canonical !== "string") return canonical;
      if (
        block === undefined ||
        seen.has(label) ||
        (!reached.has(label) && !reached.has(canonical))
      )
        return failure(
          "error",
          "Original emitted block is missing, duplicated or disconnected",
          loop.comparison.span,
        );
      seen.add(label);
      reached.add(canonical);
      for (const target of targets(block)) {
        const destination = actual.get(target);
        const endpoint =
          destination === undefined ||
          (destination.terminator.kind === "fallthrough" &&
            !actual.has(destination.terminator.target))
            ? target
            : canonicalTarget(target);
        if (typeof endpoint !== "string") return endpoint;
        const next = ranks.get(endpoint);
        if (next !== undefined) {
          // A frame wait may share this source body with original raw loops.
          // Its two polling branches are checked as a pair by the typed
          // device observer before any of these counter bounds can escape.
          const rasterPoll =
            protectLoopLifetime &&
            endpoint === label &&
            block.instructions.length === 2 &&
            block.instructions.every(({ observerOrigins }) =>
              observerOrigins?.some(
                ({ kind, operation }) =>
                  kind === "platform" &&
                  operation.kind === "platform" &&
                  operation.capability === "c64.video.waitNextFrame" &&
                  source.operations.includes(operation),
              ),
            );
          if (
            next <= (ranks.get(canonical) ?? rank) &&
            canonical === label &&
            !constructionBlock(block) &&
            !rasterPoll &&
            !isOriginalByteShiftCycle(source, block, selected, actual, canonicalTarget)
          )
            return failure(
              "rejected",
              "Original source block has an unproved internal cycle",
              loop.comparison.span,
            );
          reached.add(endpoint);
        } else {
          const matches = exits.filter((labels) => labels.has(endpoint));
          if (matches.length > 0) {
            for (const labels of matches) delivered.add(labels);
            continue;
          }
          const stop =
            input.checked.snapshot.manifest.boundsCheck &&
            isTerminalSafetyStop(actual, actual.get(target));
          // The entry function's return may instead continue into the body it
          // called last, which continues into the restoration in its turn. The
          // edge must stand for this source block's last call, exactly.
          const exit = block.terminator;
          const calls = source.operations.filter(
            (operation): operation is Extract<SemanticOperation, { kind: "call" }> =>
              operation.kind === "call",
          );
          const continued =
            edge.kind === "return" &&
            (exit.kind === "jump" || exit.kind === "fallthrough") &&
            exit.target === target &&
            continuationCall(input, fn, block, calls.at(-1), shared.layout.program.functions) ===
              "matched";
          const returned =
            continued ||
            (edge.kind === "return" &&
              shared.layout.program.startup.blocks.some((entry) => entry.label === target));
          const sharedReturn = isOriginalSharedByteReturn(
            source,
            loop.function.result,
            block,
            endpoint,
            actual,
            canonicalTarget,
          );
          if (!stop && !returned && !sharedReturn)
            return failure(
              "error",
              "Original emitted control leaves its source continuation",
              loop.comparison.span,
            );
        }
      }
      let pc = block.origin!;
      // The reference reset must establish its own literal within this
      // block. Do not infer a register value from an incoming path.
      const reset = proveResetValue && source === loop.preheader ? loop.initial : undefined;
      let accumulator: number | undefined;
      for (const instruction of block.instructions) {
        if (instruction.opcode === "jsr") {
          // Correspondence is closed for every caller block; physical gates still run.
          accumulator = undefined;
          pc += instruction.cost.bytes;
          continue;
        }
        const sourceAccess = instruction.observerOrigins?.some(
          (origin) => origin.kind === "raw" || origin.kind === "typed",
        );
        /**
         * A returned-local aggregate construction writes its already-proved
         * destination bytes through the hidden destination pointer. Those
         * stores share the aggregate operation's span and contain no arbitrary
         * machine access; the borrow/returned-local proof owns their backing,
         * extent and complete initialization.
         */
        const aggregateConstruction =
          instruction.source !== null &&
          loop.function.blocks.some((candidate) =>
            candidate.operations.some(
              (operation) =>
                operation.kind === "aggregate" &&
                operation.span.sourceId === instruction.source!.sourceId &&
                operation.span.start === instruction.source!.start &&
                operation.span.end === instruction.source!.end,
            ),
          );
        // Implied/stack-only instructions carry no ordinary memory operand; the
        // stack-evidence proofs own their effects.
        const stackOnly = instruction.operand === null && instruction.memory.length === 0;
        const counterLive =
          !protectLoopLifetime ||
          source === loop.preheader ||
          source === loop.header ||
          loop.members.has(source.id);
        if (counterLive && !sourceAccess && !aggregateConstruction && !stackOnly) {
          const accesses = instructionAccessEnvelope({
            cpu: input.checked.profile.cpu,
            instruction,
            pc,
            labels,
          });
          if (accesses === null)
            return failure(
              "rejected",
              "Counter preservation has an unproved machine access",
              instruction.source,
            );
          for (const access of accesses)
            if (access.kind === "write" && access.role === "data") {
              for (const range of access.ranges)
                if (range.start < home.address + 2 && range.end >= home.address) {
                  // A source assignment before the dominating reset is still
                  // emitted, but it does not establish the loop's starting value.
                  if (
                    source === loop.preheader &&
                    !writes.has(loop.initialization) &&
                    resetPrefix.some((operation) => operation.span === instruction.source)
                  )
                    continue;
                  const store =
                    source === loop.preheader
                      ? loop.initialization
                      : source === loop.update
                        ? loop.updateStore
                        : null;
                  if (
                    store === null ||
                    (instruction.source !== store.span && !inPlaceUpdate.has(instruction)) ||
                    range.start !== range.end ||
                    range.start < home.address ||
                    range.end >= home.address + 2
                  )
                    return failure(
                      "rejected",
                      // A write still labelled as the loop's own initialization
                      // but selected at another source position is that
                      // initialization moved, not an unrelated write.
                      instruction.storeLabel !== undefined &&
                        sameSpan(instruction.storeLabel.span, loop.initialization.span) &&
                        !sameSpan(instruction.source, loop.initialization.span)
                        ? "The counter's initialization was moved"
                        : "An intervening machine write can change the Original counter",
                      instruction.source,
                      home.requestId,
                    );
                  if (retainResetPrefix && store === loop.initialization && label !== selected[0])
                    return failure(
                      "rejected",
                      "Raw loop reset must complete before any preheader branch",
                      store.span,
                    );
                  if (reset?.kind === "constant" && store === loop.initialization) {
                    const expected = (reset.value >>> (8 * (range.start - home.address))) & 0xff;
                    if (instruction.opcode !== "sta" || accumulator !== expected)
                      return failure(
                        "rejected",
                        "Original counter reset does not write its checked literal",
                        store.span,
                      );
                  }
                  const bytes = writes.get(store) ?? [];
                  bytes.push(range.start);
                  writes.set(store, bytes);
                }
            }
        }
        if (reset !== undefined && instruction.defines.registers.includes("a")) {
          accumulator =
            instruction.opcode === "lda" &&
            instruction.mode === "immediate" &&
            instruction.operand?.kind === "immediate"
              ? instruction.operand.value
              : undefined;
        }
        pc += instruction.cost.bytes;
      }
    }
    if (exits.length !== delivered.size || exits.some((labels) => !delivered.has(labels)))
      return failure("error", "Original source successors are not preserved", loop.comparison.span);
  }
  // The page proof owns the selected index updates. The original source
  // initializer and every ordinary successor still have to be checked here.
  const stores = heldResets?.has(loop.initialization)
    ? []
    : pagedBlocks?.has(loop.body)
      ? [loop.initialization]
      : [loop.initialization, loop.updateStore];
  for (const store of stores) {
    const bytes = writes.get(store);
    // Each matched NMOS INC writes the original byte before the final byte.
    // These are not extra source assignments or spare writes to a device.
    const expected =
      store === loop.updateStore && inPlaceUpdate.size === 2
        ? [home.address, home.address, home.address + 1, home.address + 1]
        : [home.address, home.address + 1];
    if (
      bytes?.length !== expected.length ||
      bytes.some((address, index) => address !== expected[index])
    )
      return failure(
        "rejected",
        "Original counter initialization or unit update is not completely materialized",
        store.span,
      );
  }
  return null;
}

/** Earlier writes in the same preheader cannot bypass its final reset. */
function rawResetPrefix(loop: FixedLoopFacts): readonly SemanticOperation[] {
  const operations = loop.preheader.operations;
  return operations
    .slice(0, operations.indexOf(loop.initialization))
    .filter(
      (operation) =>
        operation.kind === "store" &&
        operation.place.path.length === 0 &&
        bindingIdentityKey(operation.place.root) === bindingIdentityKey(loop.counter),
    );
}

/**
 * A prefix may return before initialization, but cannot enter the induction cycle
 * without executing its initializer. Stop at that barrier instead of treating
 * lexical nesting or a non-entry preheader as proof of dominance.
 * Parent links describe initializer dependencies, not constant lexical nesting.
 */
function initialized(loop: FixedLoopFacts, loops: ReadonlySet<FixedLoopFacts>): boolean {
  const parents = new Set<FixedLoopFacts>([loop]);
  for (let child = loop; child.initial.kind === "parent-next"; ) {
    const parent = child.parent;
    if (
      parent === null ||
      parents.has(parent) ||
      !loops.has(parent) ||
      parent.function !== loop.function ||
      parent.bodyDomain === null ||
      !parent.members.has(child.preheader.id) ||
      child.initial.parent !== parent.counter ||
      child.initial.domain.minimum !== parent.bodyDomain.minimum + 1 ||
      child.initial.domain.maximum !== parent.bodyDomain.maximum + 1 ||
      child.initial.domain.maximum > 0xffff
    )
      return false;
    parents.add(parent);
    child = parent;
  }
  const blocks = new Map(loop.function.blocks.map((block) => [block.id, block]));
  const reached = new Set<string>();
  const pending = [loop.function.entry];
  while (pending.length !== 0) {
    const id = pending.pop()!;
    if (id === loop.preheader.id || reached.has(id)) continue;
    if (id === loop.header.id || loop.members.has(id)) return false;
    const block = blocks.get(id);
    if (block === undefined) return false;
    reached.add(id);
    const edge = block.terminator;
    if (edge.kind === "jump") pending.push(edge.target);
    else if (edge.kind === "branch") pending.push(edge.whenTrue, edge.whenFalse);
  }
  return true;
}

/**
 * Prove every retained word base and step before publishing a function's bounds.
 * Bounds are provisional hypotheses here: contained typed effects preserve distinct source
 * objects under the authenticated storage closure, and the raw checker must still exclude
 * every possible numeric access from both actual artifact unions before they can escape.
 */
function originalInduction(
  input: FinalObserverInput,
  loops: ReadonlySet<FixedLoopFacts>,
  borrows: Extract<BorrowValidation, { readonly kind: "complete" }>,
  originalCallGuards: Map<SemanticOperation, ReadonlyMap<string, bigint>>,
): ResidualFailure | null {
  if (loops.size === 0) return null;
  const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
  if (facts?.program !== input.checked.program)
    return failure("error", "Conditional induction belongs to another source");
  if (
    input.reference.kind !== "feasible" ||
    (facts.loopPolicy !== "original" &&
      (input.checked.program.returnedLocalDestinations?.length ?? 0) === 0)
  )
    return failure("rejected", "Conditional induction needs actual Original homes in both layouts");
  const counters = new Set<string>();
  // Authenticate the whole dependency group before any sibling maximum is used.
  for (const loop of loops) {
    if (
      !validFixedLoopFacts(loop) ||
      loop.program !== input.checked.program ||
      !facts.functions.get(loop.function)?.loops.includes(loop)
    )
      return failure("error", "A conditional induction premise is stale", loop.comparison.span);
  }
  for (const loop of loops) {
    // By-value arguments need no borrowed target. Aggregate entry is usable
    // only after its named backing and every forwarding call have closed.
    if (
      counters.has(bindingIdentityKey(loop.counter)) ||
      loop.parameter ||
      loop.function.parameters.some(
        ({ id, type }) =>
          type.kind !== "scalar" &&
          type.kind !== "enum" &&
          !borrows.parameters.has(bindingIdentityKey(id)),
      ) ||
      (loop.initial.kind === "constant" && loop.initial.value >= loop.bound) ||
      loop.bodyDomain === null ||
      !initialized(loop, loops)
    )
      return failure(
        "rejected",
        "Induction shape needs a stronger base or step proof",
        loop.comparison.span,
      );
    counters.add(bindingIdentityKey(loop.counter));
  }
  const provisional = fixedLoopValueBounds(input.checked.program, [...loops]).owners;
  for (const loop of loops) {
    // The sealed source graph identifies each continue, break and return edge.
    // Only paths that continue the loop must perform the unique unit update;
    // abrupt exits retain their source destination. Both emitted graphs below
    // must preserve every successor, including branches within the loop body.
    const before = loopRepresentation(input, loop, input.reference.shared);
    if (before !== null) return before;
    const after = loopRepresentation(input, loop, input.candidate.shared);
    if (after !== null) return after;
    const definitions = valueDefinitions(loop.function.blocks);
    const ordinary = ordinalBoundResolver(definitions, literalResolver(definitions));
    const bound = (value: string) => provisional.get(loop.function)?.get(value) ?? ordinary(value);
    // Guard facts belong to a use, not a counter certificate or a raw address.
    const guarded = originalCallGuardBounds(input, loop);
    for (const block of loop.function.blocks)
      for (const operation of block.operations) {
        if (
          !INDUCTION_OPERATIONS.has(operation.kind) &&
          !borrows.operations.has(operation) &&
          !(
            (operation.kind === "call" ||
              operation.kind === "platform" ||
              operation.kind === "cpu-control" ||
              operation.kind === "function-address") &&
            !loop.members.has(block.id) &&
            block !== loop.header &&
            (operation.kind !== "call" ||
              operation.type.kind === "scalar" ||
              operation.type.kind === "enum")
          )
        )
          return failure("rejected", "Opaque induction effects remain unproved", operation.span);
        for (const use of placeUses(operation)) {
          if (
            placeMayEscapeRoot(use, (value) => guarded.get(operation)?.get(value) ?? bound(value))
          )
            return failure(
              "rejected",
              "An induction access can escape its source object",
              operation.span,
            );
          if (
            bindingIdentityKey(use.place.root) === bindingIdentityKey(loop.counter) &&
            operation.kind !== "load" &&
            operation !== loop.initialization &&
            operation !== loop.updateStore
          )
            return failure(
              "rejected",
              "An intervening source operation can change the Original counter",
              operation.span,
            );
        }
      }
    for (const [operation, maxima] of guarded) originalCallGuards.set(operation, maxima);
  }
  return null;
}

/**
 * Close the existing word counter forms without passing new lowering facts.
 * A reused counter can enter a second loop only through that loop's own reset;
 * all other reads outside the proved loop ranges retain the existing fallback.
 * Resets in `candidateResets` need no write in the candidate, because a
 * separate proof shows their home is never read there.
 */
function validateOriginalRawLoops(
  input: FinalObserverInput,
  loops: readonly FixedLoopFacts[],
  retainOutsideReads = false,
  pagedBlocks?: ReadonlySet<SemanticBlock>,
  heldResets?: ReadonlySet<SemanticOperation>,
  candidateResets = heldResets,
): ResidualFailure | null {
  if (input.reference.kind !== "feasible")
    return failure("rejected", "Original raw loops require both actual layouts");
  const loopSet = new Set(loops);
  const uses = new Map<string, Set<SemanticOperation>>();
  for (const loop of loops) {
    const key = bindingIdentityKey(loop.counter);
    const permitted = uses.get(key) ?? new Set();
    permitted.add(loop.initialization);
    if (retainOutsideReads) for (const operation of rawResetPrefix(loop)) permitted.add(operation);
    for (const block of [
      loop.header,
      ...loop.function.blocks.filter(({ id }) => loop.members.has(id)),
    ])
      for (const operation of block.operations) permitted.add(operation);
    uses.set(key, permitted);
  }
  for (const loop of loops) {
    if (
      loop.parameter ||
      loop.initial.kind !== "constant" ||
      loop.bodyDomain === null ||
      !initialized(loop, loopSet) ||
      loop.outsideAccesses.some(
        (operation) =>
          !uses.get(bindingIdentityKey(loop.counter))!.has(operation) &&
          !(retainOutsideReads && operation.kind === "load" && operation.place.path.length === 0),
      )
    )
      return failure(
        "rejected",
        "Original raw counter lacks a private initialized loop",
        loop.comparison.span,
      );
    const before = loopRepresentation(
      input,
      loop,
      input.reference.shared,
      true,
      retainOutsideReads,
      undefined,
      undefined,
      heldResets?.has(loop.initialization),
    );
    if (before !== null) return before;
    const after = loopRepresentation(
      input,
      loop,
      input.candidate.shared,
      true,
      retainOutsideReads,
      pagedBlocks,
      candidateResets,
    );
    if (after !== null) return after;
  }
  return null;
}

/**
 * Prove one canonical byte loop's control is identical in both actual layouts.
 * The loop is not a word FixedLoopFact: its counter is a private byte and the
 * raw MMIO sites stay inside the body. Only the counter/condition/update spans
 * and the loop terminators are compared; the raw template proof separately
 * authenticates every device access. Returns null when no such loop is present.
 */
function unchangedByteLoopAdmission(
  input: FinalObserverInput,
  body: SemanticFunction,
): "admitted" | string | null {
  const definitions = valueDefinitions(body.blocks);
  const literal = literalResolver(definitions);
  const successors = new Map(
    body.blocks.map((block) => [block.id, semanticSuccessors(block.terminator)] as const),
  );
  const key = (binding: BindingId) => bindingIdentityKey(binding);
  const instructionKey = (instruction: MachineInstruction) =>
    JSON.stringify([instruction.opcode, instruction.mode, instruction.operand]);
  const sameSource = (
    left: { readonly sourceId: string; readonly start: number; readonly end: number } | null,
    right: { readonly sourceId: string; readonly start: number; readonly end: number },
  ) =>
    left !== null &&
    left.sourceId === right.sourceId &&
    left.start === right.start &&
    left.end === right.end;
  const labels = (fn: MachineFunction, block: SemanticBlock) =>
    fn.observerBlocks?.find(([source]) => source.id === block.id)?.[1] ?? [];
  const matches: {
    readonly preheader: SemanticBlock;
    readonly header: SemanticBlock;
    readonly body: SemanticBlock;
    readonly update: SemanticBlock;
    readonly initialization: Extract<SemanticOperation, { readonly kind: "store" }>;
    readonly comparison: Extract<SemanticOperation, { readonly kind: "binary" }>;
    readonly updateStore: Extract<SemanticOperation, { readonly kind: "store" }>;
    readonly increment: Extract<SemanticOperation, { readonly kind: "binary" }>;
  }[] = [];
  for (const header of body.blocks) {
    const terminator = header.terminator;
    if (terminator.kind !== "branch") continue;
    const comparison = definitions.get(terminator.condition);
    if (comparison?.kind !== "binary" || comparison.operator !== "<") continue;
    const counterLoad = definitions.get(comparison.left);
    const bound = literal(comparison.right);
    if (
      counterLoad?.kind !== "load" ||
      counterLoad.place.path.length !== 0 ||
      counterLoad.type.kind !== "scalar" ||
      counterLoad.type.name !== "byte" ||
      bound === undefined ||
      bound <= 0n
    )
      continue;
    const counter = counterLoad.place.root;
    const bodyBlock = body.blocks.find((block) => block.id === terminator.whenTrue);
    const exit = body.blocks.find((block) => block.id === terminator.whenFalse);
    if (bodyBlock === undefined || exit === undefined) continue;
    const bodySuccessors = successors.get(bodyBlock.id) ?? [];
    if (bodySuccessors.length !== 1) continue;
    const update = body.blocks.find((block) => block.id === bodySuccessors[0]);
    const updateSuccessors = update === undefined ? [] : (successors.get(update.id) ?? []);
    if (update === undefined || updateSuccessors.length !== 1 || updateSuccessors[0] !== header.id)
      continue;
    const headerPredecessors = body.blocks.filter(
      (block) => block !== update && (successors.get(block.id) ?? []).includes(header.id),
    );
    if (headerPredecessors.length !== 1) continue;
    const preheader = headerPredecessors[0]!;
    const initialization = preheader.operations.find(
      (operation): operation is Extract<SemanticOperation, { readonly kind: "store" }> =>
        operation.kind === "store" &&
        operation.place.path.length === 0 &&
        key(operation.place.root) === key(counter),
    );
    if (initialization === undefined || literal(initialization.value) !== 0n) continue;
    const updateStore = update.operations.find(
      (operation): operation is Extract<SemanticOperation, { readonly kind: "store" }> =>
        operation.kind === "store" &&
        operation.place.path.length === 0 &&
        key(operation.place.root) === key(counter),
    );
    if (updateStore === undefined) continue;
    const increment = definitions.get(updateStore.value);
    if (increment?.kind !== "binary" || increment.operator !== "+") continue;
    const counterWrites = [header, bodyBlock, update].flatMap((block) =>
      block.operations.filter(
        (operation) =>
          operation.kind === "store" &&
          operation.place.path.length === 0 &&
          key(operation.place.root) === key(counter),
      ),
    );
    if (counterWrites.length !== 1 || counterWrites[0] !== updateStore) continue;
    const self = (operation: SemanticOperation | undefined) =>
      operation?.kind === "load" &&
      operation.place.path.length === 0 &&
      key(operation.place.root) === key(counter);
    if (
      !(
        (self(definitions.get(increment.left)) && literal(increment.right) === 1n) ||
        (self(definitions.get(increment.right)) && literal(increment.left) === 1n)
      )
    )
      continue;
    if (
      !bodyBlock.operations.some(
        (operation) => operation.kind === "memory-read" || operation.kind === "memory-write",
      ) &&
      !update.operations.some(
        (operation) => operation.kind === "memory-read" || operation.kind === "memory-write",
      )
    )
      continue;
    const bodyPredecessors = body.blocks.filter((block) =>
      (successors.get(block.id) ?? []).includes(bodyBlock.id),
    );
    const updatePredecessors = body.blocks.filter((block) =>
      (successors.get(block.id) ?? []).includes(update.id),
    );
    if (
      bodyPredecessors.length !== 1 ||
      bodyPredecessors[0] !== header ||
      updatePredecessors.length !== 1 ||
      updatePredecessors[0] !== bodyBlock
    )
      continue;
    matches.push({
      preheader,
      header,
      body: bodyBlock,
      update,
      initialization,
      comparison,
      updateStore,
      increment,
    });
  }
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  if (input.reference.kind !== "feasible") return null;
  const findBody = (functions: readonly MachineFunction[]) =>
    functions.find(
      (fn) => fn.sourceFunction !== undefined && key(fn.sourceFunction) === key(body.id),
    );
  const referenceSymbolic = findBody(input.reference.checked.lowered.program.functions);
  const candidateSymbolic = findBody(input.candidate.lowered.program.functions);
  const referenceLayout = findBody(input.reference.shared.layout.program.functions);
  const candidateLayout = findBody(input.candidate.shared.layout.program.functions);
  if (
    referenceSymbolic === undefined ||
    candidateSymbolic === undefined ||
    referenceLayout === undefined ||
    candidateLayout === undefined
  )
    return null;
  const sourceByLabel = (fn: MachineFunction) => {
    const sources = new Map<string, string>();
    for (const [source, labels] of fn.observerBlocks ?? [])
      for (const label of labels) sources.set(label, source.id);
    return sources;
  };
  const referenceSources = sourceByLabel(referenceLayout),
    candidateSources = sourceByLabel(candidateLayout);
  const machineTerminator = (block: MachineBlock, sources: ReadonlyMap<string, string>) => {
    const terminator = block.terminator;
    const target = (label: string) => sources.get(label) ?? label;
    if (terminator.kind === "branch")
      return JSON.stringify([
        "branch",
        terminator.opcode,
        target(terminator.target),
        target(terminator.fallthrough),
      ]);
    if (terminator.kind === "long-branch")
      return JSON.stringify([
        "long-branch",
        terminator.opcode,
        target(terminator.fallthrough),
        target(terminator.jump.target),
      ]);
    if (terminator.kind === "jump" || terminator.kind === "fallthrough")
      return JSON.stringify([terminator.kind, target(terminator.target)]);
    return JSON.stringify([terminator.kind]);
  };
  const instructionShape = (instruction: MachineInstruction) =>
    JSON.stringify([instruction.opcode, instruction.mode, instruction.operand?.kind]);
  for (const block of [match.preheader, match.header, match.body, match.update]) {
    const referenceLabels = labels(referenceLayout, block),
      candidateLabels = labels(candidateLayout, block);
    if (referenceLabels.length !== 1 || candidateLabels.length !== 1)
      return "Byte-loop source block has no unique actual correspondence";
    const referenceBlock = referenceLayout.blocks.find(
      (entry) => entry.label === referenceLabels[0],
    );
    const candidateBlock = candidateLayout.blocks.find(
      (entry) => entry.label === candidateLabels[0],
    );
    if (referenceBlock === undefined || candidateBlock === undefined)
      return "Byte-loop source block has no actual machine block";
    if (
      machineTerminator(referenceBlock, referenceSources) !==
      machineTerminator(candidateBlock, candidateSources)
    )
      return "Byte-loop control differs between final actual layouts";
    const fullBlock = block === match.header || block === match.update;
    if (!fullBlock && block !== match.preheader) continue;
    const initWindow = (machine: MachineBlock) => {
      const matched = machine.instructions.flatMap((instruction, index) =>
        sameSource(instruction.source, match.initialization.span) ? [index] : [],
      );
      return matched.length === 0
        ? []
        : machine.instructions.slice(matched[0], matched.at(-1)! + 1);
    };
    const before = fullBlock
      ? referenceBlock.instructions.map(instructionShape)
      : initWindow(referenceBlock).map(instructionShape);
    const after = fullBlock
      ? candidateBlock.instructions.map(instructionShape)
      : initWindow(candidateBlock).map(instructionShape);
    if (before.length === 0 || JSON.stringify(before) !== JSON.stringify(after))
      return "Byte-loop control instructions differ between final actual layouts";
    const referenceSymbolicLabels = labels(referenceSymbolic, block),
      candidateSymbolicLabels = labels(candidateSymbolic, block);
    if (referenceSymbolicLabels.length !== 1 || candidateSymbolicLabels.length !== 1)
      return "Byte-loop source block has no unique symbolic correspondence";
    const referenceSymbolicBlock = referenceSymbolic.blocks.find(
      (entry) => entry.label === referenceSymbolicLabels[0],
    );
    const candidateSymbolicBlock = candidateSymbolic.blocks.find(
      (entry) => entry.label === candidateSymbolicLabels[0],
    );
    if (referenceSymbolicBlock === undefined || candidateSymbolicBlock === undefined)
      return "Byte-loop source block has no symbolic machine block";
    const beforeSymbolic = fullBlock
      ? referenceSymbolicBlock.instructions.map(instructionKey)
      : initWindow(referenceSymbolicBlock).map(instructionKey);
    const afterSymbolic = fullBlock
      ? candidateSymbolicBlock.instructions.map(instructionKey)
      : initWindow(candidateSymbolicBlock).map(instructionKey);
    if (
      beforeSymbolic.length === 0 ||
      JSON.stringify(beforeSymbolic) !== JSON.stringify(afterSymbolic)
    )
      return "Byte-loop symbolic control differs between actual layouts";
  }
  return "admitted";
}

/**
 * Byte ranges of module data the source placed at a fixed address.
 * @param globals The program's declared module data.
 * @returns Each placed global's layout identity and its first and last byte.
 */
function placedGlobalRanges(
  globals: readonly SemanticGlobal[],
): readonly { readonly id: string; readonly start: number; readonly end: number }[] {
  return globals.flatMap((global) => {
    const at = global.placement?.at;
    const size = semanticTypeSize(global.type);
    return at === null || at === undefined || size === 0
      ? []
      : [{ id: bindingLabel("global", global.id), start: at, end: at + size - 1 }];
  });
}

/**
 * Resolve a raw address formed from a declared global at a fixed offset.
 * @param operation Raw read whose address the source formed.
 * @param definitions Once-indexed source value definitions of its body.
 * @param literal Existing exact literal/conversion query.
 * @param globals Binding keys of the program's declared module data.
 * @returns The global's data identity and byte offset, or null for any other address.
 */
function declaredObjectAddress(
  operation: RawOperation,
  definitions: ReadonlyMap<string, SemanticOperation>,
  literal: (value: string) => bigint | undefined,
  globals: ReadonlySet<string>,
): { readonly id: string; readonly offset: number } | null {
  const address = definitions.get(operation.address);
  if (address?.kind !== "place-address" || address.place.asset !== undefined) return null;
  const rootType = address.place.rootType;
  if (rootType === undefined || !globals.has(bindingIdentityKey(address.place.root))) return null;
  const offset = constantPlaceOffset(address.place, literal);
  if (offset === null || offset + operation.width > semanticTypeSize(rootType)) return null;
  return { id: bindingLabel("global", address.place.root), offset };
}

/** Conditional source ranges retain their exact semantic owner. */
type RawBoundsByBody = ReadonlyMap<
  SemanticFunction | SemanticGlobal,
  ReturnType<typeof countedRawBounds>
>;

/** Weak program keys retain source hypotheses, never a candidate's final validity. */
const countedPrograms = new WeakMap<
  FinalObserverInput["checked"]["profile"],
  WeakMap<FinalObserverInput["checked"]["program"], RawBoundsByBody>
>();

/**
 * Reuse immutable source/profile queries across candidates of the same program.
 * The caller has already checked reference availability and independent control.
 * Every candidate still checks raw overlap, visibility and access order in both
 * actual layouts; cached ranges do not discharge any of those obligations.
 */
function sourceCountedBounds(
  checked: FinalObserverInput["checked"],
  bodies: readonly (SemanticFunction | SemanticGlobal)[],
): RawBoundsByBody {
  const { program, profile } = checked;
  const programs =
    countedPrograms.get(profile) ??
    new WeakMap<FinalObserverInput["checked"]["program"], RawBoundsByBody>();
  const cached = programs.get(program);
  if (cached !== undefined) return cached;
  const loops = [
    ...deriveFixedLoopFacts(program, undefined, true),
    ...deriveFixedLoopFacts(program, undefined, "cycle-accounting"),
  ].filter(
    (loop) => loop.initial.kind === "constant" && initialized(loop, new Set<FixedLoopFacts>()),
  );
  const result = new Map(
    bodies.map(
      (body) =>
        [
          body,
          countedRawBounds(
            checked,
            loops.filter((loop) => loop.function === body),
          ),
        ] as const,
    ),
  );
  programs.set(program, result);
  countedPrograms.set(profile, programs);
  return result;
}

/**
 * Discharge fixed or source-bounded, template-checked ordinary-RAM accesses in both layouts.
 * A successful result covers these raw members and the specifically discharged Original
 * induction premises. The caller must still validate all remaining typed, state and interrupt
 * obligations. Conditional bounds never escape before both actual layouts pass the raw checks.
 * Other raw/platform classes remain whole-tuple rejections until their stronger proof closes.
 * @param input Authenticated original source and actual reference/candidate closure.
 * @param provedFills The candidate's proved fills, passed on to the protected-write comparison.
 * @returns Tuple-scoped checked raw members, unsupported evidence, or an internal inconsistency.
 * @example const effects = validateResidualEffects(input, fills);
 */
export function validateResidualEffects(
  input: FinalObserverInput,
  provedFills: ProvedFills,
): ResidualEffectsResult {
  const program = input.checked.program;
  const reached = new Set(program.reachableFunctions.map(bindingIdentityKey));
  const bodies = [
    ...program.semantic.functions.filter(({ id }) => reached.has(bindingIdentityKey(id))),
    ...program.semantic.globals.filter(({ entry }) => entry !== null),
  ];
  const raw = bodies.flatMap((body) =>
    body.blocks.flatMap((block) =>
      block.operations
        .filter(
          (operation): operation is RawOperation =>
            operation.kind === "memory-read" || operation.kind === "memory-write",
        )
        .map((operation) => ({ body, block, operation })),
    ),
  );
  const covered = new Set<MachineInstruction>();
  const borrows = validateNamedBorrows(input);
  if (borrows.kind !== "complete") return borrows;
  const operations = new Set(borrows.operations);
  const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
  const originalSpriteEffects =
    input.checked.profile.id === "c64-pal-prg-kernal-6581" &&
    facts?.loopPolicy === "original" &&
    [...operations].some(
      (op) => op.kind === "platform" && op.capability === "c64.vic.vicSpriteBlock",
    );
  // Full entry clears sprite enable. Without an art proof, admit only fixed
  // register effects and stock-screen pointer stores, with no source enable.
  // This is a proof of the writes, not of an incoming DMA schedule.
  const fixedSpriteEffects =
    input.checked.profile.id === "c64-pal-prg-kernal-6581" &&
    facts?.loopPolicy === "original" &&
    facts.startupPolicy === "full" &&
    (facts.spriteCoordinates === true || facts.spritePointers === true) &&
    program.roots.every(({ kind }) => kind !== "interrupt" && kind !== "callable");
  const stockScreenPointers =
    fixedSpriteEffects && facts?.spritePointers === true && !originalSpriteEffects;
  const fills = facts?.orderedScreenFills ?? [];
  const paged = validateScreenFills(input, fills, covered);
  if ("kind" in paged) return paged;
  const held = validateHeldRawRows(input, facts?.heldRawRows ?? [], covered);
  if ("kind" in held) return held;
  const replacedBlocks = new Set([...paged.blocks, ...held.blocks]);
  const replacedWrites = new Set([...paged.writes, ...held.writes]);
  const rawLoops = originalSpriteEffects
    ? deriveFixedLoopFacts(program, input.checked.loopNesting, true)
    : [...(facts?.rawOrdinalRows ?? []), ...fills.map(({ loop }) => loop)];
  if (rawLoops.length > 0) {
    // This observer may rederive the loop facts. Their source reset
    // operations still identify the exact same checked construction.
    const heldResets = new Set(
      (facts?.heldRawRows ?? []).map(({ initialization }) => initialization),
    );
    const rawInduction = validateOriginalRawLoops(
      input,
      rawLoops,
      facts?.rawOrdinalRows !== undefined || fills.length > 0,
      replacedBlocks,
      heldResets,
      new Set([
        ...heldResets,
        ...unmaterializedFillResets(
          input.candidate.shared,
          input.candidate.lowered.program,
          fills,
          paged.blocks,
        ),
      ]),
    );
    if (rawInduction !== null) return rawInduction;
  }
  const loops = new Set(
    [...(facts?.functions.values() ?? [])].flatMap((packet) => packet.objects.rangeObservers),
  );
  const wrappedWrite = wrappingResultClear(input);
  if (wrappedWrite !== null && "reason" in wrappedWrite) return wrappedWrite;
  const composition = validateComposedLowByte(input, wrappedWrite ?? undefined);
  if (composition !== null && "kind" in composition) return composition;
  if (wrappedWrite !== null && composition === null)
    return failure("rejected", "Wrapping result clear lacks the composed source and entry proof");
  const selected = composition?.loops ?? validateSelectedLoops(input);
  if ("kind" in selected) return selected;
  const remaining =
    selected.size === 0 ? loops : new Set([...loops].filter((loop) => !selected.has(loop)));
  const originalCallGuards = new Map<SemanticOperation, ReadonlyMap<string, bigint>>();
  const originalAccessGuards = new Map<SemanticOperation, ReadonlyMap<string, bigint>>();
  for (const [owner, changes] of composition?.functions ?? [])
    for (const [operation, values] of changes.callGuards) {
      if (
        changes.source !== owner ||
        !owner.blocks.some((block) => block.operations.includes(operation)) ||
        originalCallGuards.has(operation) ||
        values.size === 0 ||
        [...values.values()].some((maximum) => maximum < 0n)
      )
        return failure("rejected", "Composed read guards have conflicting or foreign ownership");
      originalCallGuards.set(operation, values);
    }
  for (const [owner, changes] of composition?.functions ?? [])
    for (const [operation, values] of changes.accessGuards) {
      if (
        changes.source !== owner ||
        !owner.blocks.some((block) => block.operations.includes(operation)) ||
        originalAccessGuards.has(operation) ||
        values.size === 0 ||
        [...values.values()].some((maximum) => maximum < 0n)
      )
        return failure(
          "rejected",
          "Composed runtime access guards have conflicting or foreign ownership",
        );
      originalAccessGuards.set(operation, values);
    }
  const induction = originalInduction(input, remaining, borrows, originalCallGuards);
  if (induction !== null) return induction;
  for (const loop of selected) loops.add(loop);
  const bounds = new Map<BindingId, ReadonlyMap<string, bigint>>(
    [...fixedLoopValueBounds(program, [...loops, ...rawLoops]).owners].map(([fn, values]) => [
      fn.id,
      values,
    ]),
  );
  const admittedByteLoops = new Set<BindingId>();
  /**
   * A canonical byte loop can own raw MMIO without a word FixedLoopFact.
   * Admit it only in the object-only canonical scope and only after the same
   * counter/condition/update spans and loop terminators are identical in both
   * final layouts. This publishes no synthetic counter range; the raw template
   * proof below still authenticates every device access.
   */
  if (facts?.objectOnly === true)
    for (const body of bodies) {
      const fn = program.semantic.functions.find((candidate) => candidate === body);
      if (fn === undefined || bounds.has(fn.id)) continue;
      const rawOwner = fn.blocks.some((block) =>
        block.operations.some(
          (operation) => operation.kind === "memory-read" || operation.kind === "memory-write",
        ),
      );
      if (!rawOwner || (fn.blocks.length === 1 && fn.blocks[0]?.terminator.kind === "return"))
        continue;
      const admission = unchangedByteLoopAdmission(input, fn);
      if (admission === "admitted") {
        admittedByteLoops.add(fn.id);
        continue;
      }
      if (typeof admission === "string") return failure("rejected", admission, fn.source);
    }
  if (raw.length === 0)
    return Object.freeze({
      kind: "complete",
      operations,
      instructions: covered,
      loops,
      bounds,
      originalCallGuards,
      originalAccessGuards,
      ...(composition === null ? {} : { lowByteComposition: composition }),
    });
  if (!RAW_RAM_PROFILES.has(input.checked.profile.id))
    return failure("rejected", "Raw RAM visibility is not qualified for this target profile");
  if (input.reference.kind !== "feasible")
    return failure(
      "rejected",
      "Raw observation of unavailable original homes still needs an envelope proof",
    );
  const cycle = rawReadCycle(input, borrows, raw);
  const comparisonReadOwners = new Set(
    (facts?.comparisonTailReturns ?? []).filter(comparisonTailRawReads).map(({ id }) => id),
  );
  // Every reachable body contributes its raw envelope, so an ordinary direct
  // caller cannot hide a callee's observations. Existing final storage closure
  // covers argument/result lifetimes, and the atomic consumer checks internal
  // call targets. Calls inside induction remain excluded by its separate proof.
  // Only raw-owning bodies need this control-shape premise. Typed callees still
  // pass the separate whole-source containment and borrow checks.
  const queries = new Map(
    bodies.map((body) => {
      const definitions = valueDefinitions(body.blocks);
      const literal = literalResolver(definitions);
      const ordinary = ordinalBoundResolver(definitions, literal);
      return [
        body,
        {
          definitions,
          literal,
          bound: (value: string) => bounds.get(body.id)?.get(value) ?? ordinary(value),
        },
      ] as const;
    }),
  );
  // A read-only body keeps the control admission it had before counted envelopes.
  // Learning an address range cannot revoke it. Every access still passes its
  // applicable physical or protected-memory comparison in both builds below.
  // Fixed-address reads and raw writes retain their existing narrower proofs.
  const unboundedReadOwners = new Set(
    bodies
      .filter((body) => {
        const query = queries.get(body)!;
        const accesses = body.blocks.flatMap((block) =>
          block.operations.filter(
            (operation): operation is RawOperation =>
              operation.kind === "memory-read" || operation.kind === "memory-write",
          ),
        );
        return (
          accesses.length > 0 &&
          accesses.every(
            (operation) =>
              operation.kind === "memory-read" &&
              rawAccessFootprint(
                { ...operation, width: 1 },
                query.definitions,
                query.literal,
                query.bound,
              ) === null,
          )
        );
      })
      .map(({ id }) => id),
  );
  /**
   * Vector-only platform controls change the CPU's interrupt entry, not data
   * visibility. Interrupt handlers are already covered by the asynchronous
   * borrow proof above, and their own raw operations join `sites` below. Other
   * platform capabilities and indirect calls stay rejected. A cyclic raw
   * body still needs the control premise below.
   *
   * A raw-owning body without a control-flow cycle, such as an `if`/`else`
   * that pokes different registers in each arm, needs no loop proof: each of
   * its blocks runs at most once per call, and every raw access still passes
   * the address, overlap and block-by-block order proofs below in both builds.
   * A repeated block needs one of the loop proofs above, or the complete
   * raw-owning body must be unchanged. That preserves accesses and their order
   * on an executed path, not sampling times or the resulting trip count.
   * Address visibility, publication, byte/bus effects, overlap and the remaining
   * whole-candidate checks still apply.
   */
  const vectorCapabilities = new Set([
    "c64.system.restoreIRQ",
    "c64.system.restoreRawIRQ",
    "c64.system.restoreNMI",
    "c64.system.setIRQ",
    "c64.system.setIRQExclusive",
    "c64.system.setRawIRQ",
    "c64.system.setNMI",
    "c64.system.setNMIExclusive",
  ]);
  const asyncHandlers = new Set(
    [
      ...(program.interruptRoutes ?? []).map((route) => route.handler),
      ...program.roots.flatMap((root) => (root.kind === "interrupt" ? [root.function] : [])),
    ].map(bindingIdentityKey),
  );
  const asyncProved = program.roots.every(
    (root) => root.kind !== "callable" || asyncHandlers.has(bindingIdentityKey(root.function)),
  );
  if (
    !asyncProved ||
    bodies.some(
      (body) =>
        (!originalSpriteEffects &&
          !bounds.has(body.id) &&
          !admittedByteLoops.has(body.id) &&
          !comparisonReadOwners.has(body.id) &&
          !unboundedReadOwners.has(body.id) &&
          cycle?.main !== body &&
          body.blocks.some((block) =>
            block.operations.some(
              (operation) => operation.kind === "memory-read" || operation.kind === "memory-write",
            ),
          ) &&
          (body.entry === null || hasReachableCycle(body.entry, body.blocks)) &&
          !unchangedRawBody(input, body.id)) ||
        body.blocks.some((block) =>
          block.operations.some(
            (operation) =>
              operation.kind === "indirect-call" ||
              (operation.kind === "platform" &&
                !originalSpriteEffects &&
                !(fixedSpriteEffects && operation.capability === "c64.vic.setSpritePosition") &&
                !(stockScreenPointers && operation.capability === "c64.vic.setSpritePointer") &&
                !vectorCapabilities.has(operation.capability)),
          ),
        ),
    )
  )
    return failure(
      "rejected",
      "Raw indirect calls, control flow, platform or asynchronous observations remain unproved",
    );
  const counted = sourceCountedBounds(input.checked, bodies);
  const sites: RawSite[] = [];
  const ordinalRows = new Map(
    (facts?.rawOrdinalRows ?? []).flatMap((loop) =>
      counterByteWrites(loop).map(({ operation }) => [operation, loop] as const),
    ),
  );
  /**
   * Known C64 device registers share the same exact byte-site discipline as
   * ordinary RAM: the raw template proof still requires one attributed machine
   * access per source access, no read-modify-write, and identical sequences in
   * both layouts. The windows come from the selected machine facts.
   */
  const machine = input.checked.profile.machine;
  const deviceWindows = Object.freeze([
    Object.freeze({ start: machine.spritePositionBase, end: machine.spriteColorBase + 7 }),
    Object.freeze({ start: machine.cia1Base, end: machine.cia1Base + 15 }),
    Object.freeze({ start: machine.cia2Base, end: machine.cia2Base + 15 }),
  ]);
  const rawVicSetup = new Set<number>([
    machine.spriteYExpand,
    machine.spritePriority,
    machine.spriteMulticolor,
    machine.spriteXExpand,
    machine.backgroundColor,
  ]);
  /**
   * An enable can expose the caller's incoming pointer. Count only stores
   * in the executing prefix, including a direct straight-line helper which
   * has already returned. A later or conditional publication buys nothing.
   */
  const publishedBefore = (
    block: SemanticBlock,
    enable: RawOperation,
    literal: (value: string) => bigint | undefined,
  ): number => {
    const pointerBit = (operation: SemanticOperation, resolve: typeof literal): number => {
      if (
        operation.kind !== "platform" ||
        operation.capability !== "c64.vic.setSpritePointer" ||
        !operations.has(operation)
      )
        return 0;
      const slot = resolve(operation.arguments[0]!);
      return slot !== undefined && slot >= 0n && slot <= 7n ? 1 << Number(slot) : 0;
    };
    let mask = 0;
    for (const operation of block.operations) {
      if (operation === enable) break;
      mask |= pointerBit(operation, literal);
      if (operation.kind !== "call") continue;
      const callee = program.semantic.functions.find(
        ({ id }) => bindingIdentityKey(id) === bindingIdentityKey(operation.callee),
      );
      const [entry] = callee?.blocks ?? [];
      if (
        callee === undefined ||
        callee.blocks.length !== 1 ||
        entry === undefined ||
        entry.id !== callee.entry ||
        entry.terminator.kind !== "return"
      )
        continue;
      const calleeLiteral = literalResolver(valueDefinitions([entry]));
      for (const member of entry.operations) mask |= pointerBit(member, calleeLiteral);
    }
    return mask;
  };
  const admittedRaw = (
    range: StorageRange,
    operation: RawOperation,
    block: SemanticBlock,
    value: bigint | undefined,
    literal: (value: string) => bigint | undefined,
  ): boolean => {
    if (admittedRawRam(range)) return true;
    if (c64ColorRam(range) && operation.kind === "memory-write" && paged.writes.has(operation))
      return true;
    if (fixedSpriteEffects && !originalSpriteEffects)
      return (
        stockScreenPointers &&
        operation.kind === "memory-write" &&
        operation.width === 1 &&
        range.start === machine.vicMemoryPointer &&
        range.end === range.start &&
        value === 0x14n
      );
    // The canonical SID has 25 writable registers followed by four readable registers.
    if (!originalSpriteEffects)
      return (
        deviceWindows.some((window) => range.start >= window.start && range.end <= window.end) ||
        (range.start >= machine.sidBase + (operation.kind === "memory-write" ? 0 : 0x19) &&
          range.end <= machine.sidBase + (operation.kind === "memory-write" ? 0x18 : 0x1c))
      );
    if (operation.kind !== "memory-write") return false;
    const address = range.start;
    // Keep the stock text screen and bank relation used by the selector proof.
    // A raw write cannot introduce another screen or enable unproved sprites.
    if (range.end === address && operation.width === 1) {
      if (address === machine.vicRaster - 1) return value === 0x1bn;
      if (address === machine.spriteEnable + 1) return value === 0x08n;
      if (address === machine.vicMemoryPointer) return value === 0x14n;
      if (address === machine.spriteEnable)
        return (
          value !== undefined &&
          value >= 0n &&
          (value === 0n || (value & BigInt(publishedBefore(block, operation, literal))) === value)
        );
    }
    return (
      c64ColorRam(range) ||
      (range.start === range.end &&
        ((operation.width === 1 && rawVicSetup.has(range.start)) ||
          (range.start >= 0xd400 && range.end <= 0xd406) || // SID voice one.
          range.start === 0xd418)) // SID volume/filter mode.
    );
  };
  // Reads whose order against every protected write must match in both builds.
  const comparedReads = new Set<SemanticOperation>();
  const declaredGlobals = new Set(program.semantic.globals.map(({ id }) => bindingIdentityKey(id)));
  const placedObjects = placedGlobalRanges(program.semantic.globals);
  for (const { body, block, operation } of raw) {
    const query = queries.get(body)!;
    const base = rawAccessFootprint(
      { ...operation, width: 1 },
      query.definitions,
      query.literal,
      (value) => counted.get(body)?.get(operation)?.get(value) ?? query.bound(value),
    );
    // Compiler-private homes, generated code, the stack and unplaced data
    // addresses carry no guarantee towards a read whose address is known only
    // at run time. It stays one ordered access in the count and order proof,
    // with no address range, once every store to protected memory is shown to
    // happen at the same point in both builds. A write keeps the refusal.
    if (base === null && operation.kind === "memory-read") {
      // An address formed from declared data (`&data[3]`) is fixed at link
      // time in each build; each layout resolves it to that data's own bytes.
      const object = declaredObjectAddress(
        operation,
        query.definitions,
        query.literal,
        declaredGlobals,
      );
      comparedReads.add(operation);
      sites.push({ operation, owner: body.id, ranges: [], block, ...(object ? { object } : {}) });
      operations.add(operation);
      continue;
    }
    if (base === null)
      return failure("rejected", "Raw address has no proved ordinary-RAM envelope", operation.span);
    const rawLoop = rawLoops.find((loop) => loop.function === body && loop.members.has(block.id));
    const indexMinimum = rawLoop?.bodyDomain?.minimum ?? 0;
    let ranges = base;
    if (indexMinimum > 0) {
      const address = query.definitions.get(operation.address);
      if (address?.kind === "binary" && address.operator === "+" && base.length === 1) {
        const [left, right] = [address.left, address.right];
        const ordinal = query.literal(left) === undefined ? left : right;
        const definition = query.definitions.get(ordinal);
        const literalBase = query.literal(ordinal === left ? right : left);
        if (
          rawLoop === undefined ||
          definition?.kind !== "load" ||
          definition.place.path.length !== 0 ||
          bindingIdentityKey(definition.place.root) !== bindingIdentityKey(rawLoop.counter) ||
          literalBase !== BigInt(base[0]!.start) ||
          base[0]!.end !== base[0]!.start + rawLoop.bound - 1
        )
          return failure(
            "rejected",
            "Raw loop address has no exact counter displacement",
            operation.span,
          );
        ranges = [{ start: base[0]!.start + indexMinimum, end: base[0]!.end }];
      } else if (query.literal(operation.address) === undefined) {
        return failure(
          "rejected",
          "Raw loop address has no exact counter displacement",
          operation.span,
        );
      }
    }
    // A read at an address the source fixed inside a placed object finds
    // that object in every build; it joins the protected-memory comparison.
    const placed =
      operation.kind === "memory-read"
        ? placedObjects.find(({ start, end }) =>
            ranges.every((range) => range.start >= start && range.end + operation.width - 1 <= end),
          )?.id
        : undefined;
    if (placed !== undefined) comparedReads.add(operation);
    const site = {
      operation,
      owner: body.id,
      ranges,
      block,
      ...(operation.kind === "memory-write" && ordinalRows.has(operation)
        ? { ordinalRow: ordinalRows.get(operation)! }
        : {}),
      ...(ranges === base ? {} : { indexMinimum }),
      ...(placed === undefined ? {} : { placed }),
    };
    for (let byte = 0; byte < operation.width; byte += 1) {
      if (
        byteRanges(site, byte).some(
          (range) =>
            !admittedRaw(
              range,
              operation,
              block,
              operation.kind === "memory-write" ? query.literal(operation.value) : undefined,
              query.literal,
            ) ||
            ((operation.kind === "memory-write" || originalSpriteEffects) &&
              range.start < input.checked.profile.machine.spritePointerBase + 8 &&
              range.end >= input.checked.profile.machine.spritePointerBase),
        )
      )
        return failure(
          "rejected",
          "Raw access needs a device, bank, stack or hardware-publication proof",
          operation.span,
        );
    }
    sites.push(site);
    operations.add(operation);
  }
  /**
   * Vector-only platform controls, CPU flag/stack controls and callback
   * addresses have no ordinary data footprint; the raw/async proofs above own
   * their effects. Publish them as covered source operations so the typed
   * footprint observer need not treat them as opaque.
   */
  // Only raw-owning bodies cross the raw template proof; a conditional-status
  // callee with no raw site keeps its separate rejection.
  const rawOwners = new Set(sites.map((site) => bindingIdentityKey(site.owner)));
  for (const body of bodies) {
    if (!rawOwners.has(bindingIdentityKey(body.id))) continue;
    for (const block of body.blocks)
      for (const operation of block.operations) {
        if (
          (operation.kind === "platform" && vectorCapabilities.has(operation.capability)) ||
          operation.kind === "cpu-control" ||
          operation.kind === "function-address"
        )
          operations.add(operation);
      }
  }
  const candidateWord = cycle && rawReadCycleOwnedWord(input, cycle, input.candidate.shared);
  const originalWord = cycle && rawReadCycleOwnedWord(input, cycle, input.reference.shared);
  const ownedWord =
    cycle && candidateWord && candidateWord === originalWord
      ? { operation: cycle.operation, id: candidateWord }
      : undefined;
  // The sprite-art routes retain their narrower, independently owned device rules.
  const sidAfter: SidDiscardedReads | undefined =
    originalSpriteEffects || fixedSpriteEffects ? undefined : new Map();
  const sidBefore: SidDiscardedReads | undefined = sidAfter === undefined ? undefined : new Map();
  const after = checkLayout(
    input,
    input.candidate.shared,
    input.candidate.lowered.program,
    sites,
    covered,
    ownedWord,
    replacedWrites,
    sidAfter,
  );
  if (after !== null) return after;
  const before = checkLayout(
    input,
    input.reference.shared,
    input.reference.checked.lowered.program,
    sites,
    covered,
    ownedWord,
    undefined,
    sidBefore,
  );
  if (before !== null) return before;
  for (const block of new Set([...(sidAfter?.keys() ?? []), ...(sidBefore?.keys() ?? [])]))
    if (JSON.stringify(sidAfter?.get(block) ?? []) !== JSON.stringify(sidBefore?.get(block) ?? []))
      return failure(
        "rejected",
        "SID discarded-read address, position or count differs between actual layouts",
      );
  if (comparedReads.size > 0) {
    const changed = protectedWriteFailure(input, comparedReads, provedFills);
    if (changed !== null) return changed;
  }
  if (originalSpriteEffects || fixedSpriteEffects) {
    const typed = validateOriginalC64Effects(input, operations, covered, stockScreenPointers);
    if (typed !== null) return typed;
  }
  if (cycle !== null) {
    const checkedCycle =
      validateRawReadCycleLayout(
        input,
        cycle,
        input.reference.shared,
        input.reference.checked.lowered.program,
      ) ??
      validateRawReadCycleLayout(
        input,
        cycle,
        input.candidate.shared,
        input.candidate.lowered.program,
      );
    if (checkedCycle !== null) return checkedCycle;
  }
  return Object.freeze({
    kind: "complete",
    operations,
    instructions: covered,
    loops,
    bounds,
    originalCallGuards,
    originalAccessGuards,
    ...(originalSpriteEffects && rawLoops.length > 0
      ? { originalSpriteLayout: true as const }
      : {}),
    ...(composition === null ? {} : { lowByteComposition: composition }),
  });
}

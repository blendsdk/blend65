import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { plainEntryLabel } from "../machine/call-site-facts.js";
import { placedEdges } from "./entry-cycle-edges.js";
import { directByte, loopRamVisible } from "./entry-loop-state.js";
import { closedDecimal, loopBodyDisjoint, placedWriteDisjoint } from "./entry-loop-memory.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { LOOP_INTERRUPT_VECTORS } from "./entry-loop-environment.js";
import { loopBorrows } from "./entry-loop-borrows.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import { typedStoreEnvelopes } from "./entry-typed-store-ranges.js";
import type { TypedStoreEnvelope } from "./entry-typed-store-ranges.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { evaluateLoopRecurrence } from "./entry-loop-cycles.js";
import type { LoopControlRegion } from "./entry-loop-cycles.js";
import { resultBackingWrites } from "./entry-result-backings.js";
import { storedValueWriteRanges } from "./entry-stored-write-ranges.js";
import { bodyStorageRequest } from "./entry-storage-requests.js";
import { storedCounterMinimum } from "../machine/typed-store-range.js";
import { startupLoopRanges } from "../machine/startup-loop-ranges.js";
import { fillWriteRanges } from "./fill-replay.js";

/**
 * Tightened stride maxima and positive counter floors need the actual initializer
 * and update, not merely a matching comparison. Reuse the finite placed-control
 * evaluator while keeping its numeric checks independent of this joint memory closure.
 */
function recurrenceMatches(
  region: LoopControlRegion,
  fact: FixedLoopFacts,
  blocks: ReadonlyMap<string, MachineBlock>,
  program: MachineProgram,
  low: number,
  mapping: number | undefined,
  charge: (amount: number) => boolean,
): boolean {
  const prefix = program.startup.blocks[0]?.instructions ?? [];
  const clear = prefix.findIndex((i) => i.opcode === "cld");
  if (
    clear < 0 ||
    prefix.slice(0, clear).some((i) => ["jsr", "plp", "rti", "brk", "sed"].includes(i.opcode))
  )
    return false;
  const firstUpdate = [...region.update][0];
  if (!firstUpdate) return false;
  for (const fn of [program.startup, ...program.functions]) {
    if (
      fn.blocks[0] &&
      (region.headers.has(fn.blocks[0].label) || region.update.has(fn.blocks[0].label))
    )
      return false;
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length)) return false;
      for (const target of targets(block)) {
        if (
          region.headers.has(target) &&
          !region.headers.has(block.label) &&
          !(
            target === region.header &&
            (block.label === region.seed || region.update.has(block.label))
          )
        )
          return false;
        if (
          region.update.has(target) &&
          !region.update.has(block.label) &&
          !(target === firstUpdate && region.members.has(block.label))
        )
          return false;
      }
      if (
        block.indirectTargets?.some(
          (target) => region.headers.has(target) || region.update.has(target),
        ) ||
        block.instructions.some(
          (i) =>
            i.operand?.kind === "label" &&
            (region.headers.has(i.operand.label) || region.update.has(i.operand.label)),
        )
      )
        return false;
      if (
        block.instructions.some((i, index) => {
          if (i.opcode === "sed") return !closedDecimal(block.instructions, index);
          if (i.opcode !== "plp") return false;
          const next = block.instructions[index + 1];
          return next
            ? next.opcode !== "cld"
            : fn !== program.startup || block.terminator.kind !== "return";
        })
      )
        return false;
    }
  }
  const budget = { remaining: 2_000_000, used: 0 };
  const result = evaluateLoopRecurrence(region, fact, blocks, program, low, mapping, budget);
  return charge(budget.used) && result !== null;
}

/** Conditional object writers plus the placed code which establishes their range guards. */
export interface GuardedLoopWrites {
  /** Actual calls whose reached writers preserve an authenticated source counter. */
  readonly calls?: ReadonlyMap<
    MachineInstruction,
    readonly {
      readonly address: number;
      readonly bytes: number;
    }[]
  >;
  /** Actual store instructions, never opcode/operand lookalikes elsewhere in the program. */
  readonly writes: ReadonlyMap<MachineInstruction, LoopWriteRange>;
  /** Headers and bodies which every program writer must leave unchanged. */
  readonly code: readonly LoopWriteRange[];
  /** Caller setup must remain encoded, but its ordinary function entry stays callable. */
  readonly setupCode: readonly LoopWriteRange[];
  /** Incoming pointer slots authenticated separately for each emitted body. */
  readonly borrows: ReadonlyMap<string, ReadonlyMap<number, LoopBorrow>>;
}

/** Read actual control-flow destinations, including the inverse branch of a long transfer. */
function targets(block: MachineBlock): readonly string[] {
  const end = block.terminator;
  return end.kind === "branch"
    ? [end.target, end.fallthrough]
    : end.kind === "long-branch"
      ? [end.fallthrough, end.jump.target]
      : "target" in end
        ? [end.target]
        : [];
}

/** Reuse the actual placed call/transfer walk for counter and incoming-pointer lifetimes. */
function reachedInstructionsPreserve(
  roots: readonly MachineBlock[],
  entries: ReadonlyMap<string, MachineBlock>,
  charge: (amount: number) => boolean,
  preserves: (instruction: MachineInstruction) => boolean,
): boolean {
  const pending = [...roots];
  const seen = new Set(pending);
  const enqueue = (label: string | undefined) => {
    const block = label === undefined ? undefined : entries.get(label);
    if (!block) return false;
    if (!seen.has(block)) {
      seen.add(block);
      pending.push(block);
    }
    return true;
  };
  for (let at = 0; at < pending.length; at++) {
    const block = pending[at]!;
    if (!charge(1 + block.instructions.length)) return false;
    for (const instruction of block.instructions) {
      if (!preserves(instruction)) return false;
      if (instruction.opcode === "jsr" && !enqueue(plainEntryLabel(instruction))) return false;
    }
    for (const target of targets(block)) if (!enqueue(target)) return false;
  }
  return true;
}

/**
 * Authenticate object stores in other counted regions without assuming their
 * trip counts. The actual unsigned header bounds every entry to the body, and
 * the body cannot change those counter bytes before forming the pointer.
 * The caller must protect every returned guard/body byte from all writers.
 * Together these are an inductive memory invariant, not a guessed loop bound.
 * @param mapping Proved stable CPU-port pins; unknown banking cannot support banked proof reads.
 */
export function guardedLoopWrites(
  program: MachineProgram,
  blocks: ReadonlyMap<string, MachineBlock>,
  charge: (amount: number) => boolean,
  mapping?: number,
  retained?: readonly TypedStoreEnvelope[],
): GuardedLoopWrites | null {
  const results = resultBackingWrites(program, charge, mapping);
  const envelopes = retained === undefined ? [...results.envelopes] : [...retained];
  const writes = new Map<MachineInstruction, LoopWriteRange>([
    ...envelopes.map((entry) => [entry.instruction, entry.range] as const),
  ]);
  const authenticated: FixedLoopFacts[] = [];
  const calls = new Map<
    MachineInstruction,
    { readonly address: number; readonly bytes: number }[]
  >();
  const guardedOccurrences = new Map<FixedLoopFacts, ReadonlySet<string>>();
  const code: LoopWriteRange[] = [];
  const setupCode: LoopWriteRange[] = [];
  const entries = new Map(blocks);
  for (const fn of [program.startup, ...program.functions])
    if (fn.blocks[0]) entries.set(fn.id, fn.blocks[0]);
  const borrows = new Map<string, ReadonlyMap<number, LoopBorrow>>();
  const protectedBodies = new Set<(typeof program.functions)[number]>();
  for (const fn of program.functions) {
    const source =
      program.cycleSource ??
      program.cycleLoops?.find((fact) => fact.function.id === fn.sourceFunction)?.program;
    const borrowed = new Map(source === undefined ? [] : loopBorrows(program, fn, source, charge));
    const incoming = results.bodies.get(fn.id);
    if (incoming) {
      if (borrowed.has(incoming.home)) return null;
      borrowed.set(incoming.home, incoming);
    }
    borrows.set(fn.id, borrowed);
    if (retained === undefined)
      envelopes.push(...typedStoreEnvelopes(program, fn, borrowed, charge, mapping));
  }
  if (retained === undefined) {
    const candidates = program.functions.flatMap((fn) =>
      typedStoreEnvelopes(
        program,
        fn,
        borrows.get(fn.id)!,
        charge,
        mapping,
        undefined,
        true,
      ).filter((entry) => entry.instruction.storeLabel?.range === undefined),
    );
    const stored = storedValueWriteRanges(program, borrows, envelopes, candidates, charge, mapping);
    if (stored.size) {
      const recovered = program.functions.flatMap((fn) =>
        typedStoreEnvelopes(program, fn, borrows.get(fn.id)!, charge, mapping, stored).filter(
          (entry) => stored.has(entry.instruction),
        ),
      );
      const dependencies = [...envelopes, ...recovered].map((entry) => entry.instruction);
      envelopes.push(
        ...recovered.map((entry) => ({
          ...entry,
          dependencies: dependencies.filter((instruction) => instruction !== entry.instruction),
        })),
      );
      for (const fn of program.functions)
        if (borrows.get(fn.id)!.size) {
          protectedBodies.add(fn);
          for (const borrow of borrows.get(fn.id)!.values()) setupCode.push(...borrow.setupCode);
        }
    }
  }
  for (const entry of envelopes) writes.set(entry.instruction, entry.range);
  // The consumer map is keyed by instruction identity. A shared object at two
  // physical sites must not let one guarded occurrence authorize the other.
  const occurrences = new Map<MachineInstruction, number>();
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length)) return null;
      for (const i of block.instructions) occurrences.set(i, (occurrences.get(i) ?? 0) + 1);
    }
  for (const [writer, range] of startupLoopRanges(program, charge))
    if (occurrences.get(writer) === 1) writes.set(writer, range);
  // A fill's stores are bounded by replaying the fill's own code.
  const fills = fillWriteRanges(program, charge);
  if (fills === null) return null;
  for (const [writer, range] of fills)
    if (occurrences.get(writer) === 1 && !writes.has(writer)) writes.set(writer, range);
  for (const fn of program.functions) {
    const borrowed = new Map(borrows.get(fn.id));
    const incomingResult = results.bodies.get(fn.id);
    if (incomingResult) {
      protectedBodies.add(fn);
      setupCode.push(...incomingResult.setupCode);
    }
    borrows.set(fn.id, borrowed);
    // Fixed struct members need the same incoming-pointer lifetime proof as
    // counted array writes, even when the routine contains no source loop.
    if (borrowed.size && envelopes.some((entry) => fn.blocks.includes(entry.block))) {
      protectedBodies.add(fn);
      for (const borrow of borrowed.values()) setupCode.push(...borrow.setupCode);
    }
    const sourceMapping = fn.cycleBlocks ?? fn.observerBlocks;
    const mapped = new Map(sourceMapping?.map(([source, labels]) => [source.id, labels] as const));
    if (mapped.size !== (sourceMapping?.length ?? 0)) continue;
    const labels = (id: string) => mapped.get(id) ?? [id];
    for (const fact of program.cycleLoops ?? []) {
      if (!charge(1)) return null;
      if (fact.function.id !== fn.sourceFunction) continue;
      if ((fact.step ?? 1) < 0) continue;
      const headers = labels(fact.header.id);
      if (headers.length !== 1) continue;
      const header = blocks.get(headers[0]!);
      const end = header?.terminator;
      if (!header || (end?.kind !== "branch" && end?.kind !== "long-branch")) continue;
      // A word comparison with 256 needs only its high byte: high == 0.
      // This remains a word counter; the loaded byte is not its low home.
      const highTest = fact.bound === 256 && header.instructions.length === 1;
      const firstByte = directByte(header.instructions[0]);
      const low = highTest && firstByte !== undefined ? firstByte - 1 : firstByte;
      const width = !highTest && header.instructions.length === 2 && fact.bound <= 256 ? 1 : 2;
      const immediate = (i: MachineInstruction | undefined, opcode: string, value: number) =>
        i?.opcode === opcode &&
        i.mode === "immediate" &&
        i.operand?.kind === "immediate" &&
        i.operand.value === value;
      if (
        low === undefined ||
        !loopRamVisible(low, mapping) ||
        !loopRamVisible(low + width - 1, mapping) ||
        header.instructions[0]?.opcode !== "lda" ||
        (!highTest && !immediate(header.instructions[1], "cmp", fact.bound & 255)) ||
        (!highTest && header.instructions.length !== (width === 1 ? 2 : 4)) ||
        (!highTest &&
          width === 2 &&
          (header.instructions[2]?.opcode !== "lda" ||
            directByte(header.instructions[2]) !== low + 1 ||
            !immediate(header.instructions[3], "sbc", fact.bound >> 8)))
      )
        continue;
      const endpoint = (start: string | undefined) => {
        let label = start;
        const seen = new Set<string>();
        while (label !== undefined && !seen.has(label)) {
          if (!charge(1)) return undefined;
          seen.add(label);
          const block = blocks.get(label);
          if (!block || block.instructions.length || block.terminator.kind !== "fallthrough") break;
          label = block.terminator.target;
        }
        return label;
      };
      const bodyEntry = endpoint(labels(fact.body.id)[0]);
      const exit = endpoint(labels(fact.exit.id)[0]);
      const edges = placedEdges(header, blocks);
      const successOpcode = highTest ? "beq" : "bcc";
      const failureOpcode = highTest ? "bne" : "bcs";
      const success =
        end.opcode === successOpcode
          ? edges?.[0]
          : end.opcode === failureOpcode
            ? edges?.[1]
            : undefined;
      const failure =
        end.opcode === successOpcode
          ? edges?.[1]
          : end.opcode === failureOpcode
            ? edges?.[0]
            : undefined;
      if (!bodyEntry || !exit || success?.target !== bodyEntry || failure?.target !== exit)
        continue;
      const update = new Set(labels(fact.update.id));
      const body = new Set([...fact.members].flatMap(labels).filter((label) => !update.has(label)));
      if (!body.has(bodyEntry)) continue;
      let closed = true;
      for (const owner of [program.startup, ...program.functions]) {
        if (owner.blocks[0] && body.has(owner.blocks[0].label)) closed = false;
        for (const block of owner.blocks) {
          if (!charge(1 + block.instructions.length)) return null;
          if (
            targets(block).some(
              (target) =>
                body.has(target) &&
                !body.has(block.label) &&
                !(block === header && target === bodyEntry),
            )
          )
            closed = false;
          if (
            block.indirectTargets?.some((target) => body.has(target)) ||
            block.instructions.some((i) => {
              const target = plainEntryLabel(i);
              return (
                i.opcode === "jmp" ||
                (i.opcode === "jsr" && target === undefined) ||
                (i.operand?.kind === "label" && body.has(i.operand.label))
              );
            })
          )
            closed = false;
        }
      }
      if (!closed) continue;
      const guardedCode: LoopWriteRange[] = [];
      // A header proves an upper bound but says nothing about a positive floor.
      // Keep the original zero-floor envelope available if seed/update recovery
      // fails, then reclose all writers against that wider physical range.
      const positiveFloor = storedCounterMinimum(fact) > 0;
      if (
        positiveFloor &&
        !charge(envelopes.reduce((work, entry) => work + 1 + entry.premises.length, 0))
      )
        return null;
      const floorEntries = new Set(
        positiveFloor
          ? envelopes.filter(
              (entry) =>
                (entry.zeroFloorRange === undefined ||
                  entry.range.start > entry.zeroFloorRange.start) &&
                entry.premises.some(
                  (premise) =>
                    premise.program === fact.program &&
                    premise.function === fact.function &&
                    premise.header === fact.header,
                ),
            )
          : [],
      );
      const recurrence = (fact.step ?? 1) !== 1 || floorEntries.size > 0;
      const seed = labels(fact.preheader.id).at(-1);
      const matches = () =>
        seed !== undefined &&
        recurrenceMatches(
          {
            seed,
            header: header.label,
            headers: new Set(headers),
            body: bodyEntry,
            exit,
            update,
            members: new Set([...body, ...update]),
            bottom: false,
            trips: fact.tripDomain.maximum,
          },
          fact,
          blocks,
          program,
          low,
          mapping,
          charge,
        );
      // Other strides keep their existing lazy check after body/storage closure.
      // A positive unit-step floor must close first so fallback can widen and retry.
      const matchedFloor = floorEntries.size ? matches() : undefined;
      if ((fact.step ?? 1) === 1 && floorEntries.size && !matchedFloor) {
        const widened = envelopes.flatMap((entry) =>
          !floorEntries.has(entry)
            ? [entry]
            : entry.zeroFloorRange === undefined
              ? []
              : [{ ...entry, range: entry.zeroFloorRange }],
        );
        return guardedLoopWrites(program, blocks, charge, mapping, widened);
      }
      if (recurrence && !seed) continue;
      for (const label of new Set([
        ...headers,
        ...body,
        ...(recurrence ? [...update, seed!] : []),
      ])) {
        const block = blocks.get(label);
        if (!block || block.origin === undefined) {
          closed = false;
          break;
        }
        const length =
          block.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
          ("cost" in block.terminator ? block.terminator.cost.bytes : 0);
        if (
          !Number.isSafeInteger(block.origin) ||
          block.origin < 0 ||
          !Number.isSafeInteger(length) ||
          length < 0 ||
          block.origin + length > 65536
        ) {
          closed = false;
          break;
        }
        guardedCode.push({ start: block.origin, length });
      }
      if (!closed) continue;
      if (
        !charge(
          [...body].reduce((n, label) => n + (blocks.get(label)?.instructions.length ?? 1), 0) *
            (guardedCode.length + LOOP_INTERRUPT_VECTORS.length + 2),
        )
      )
        return null;
      const candidate = new Map<MachineInstruction, LoopWriteRange>();
      const preservedCalls = new Set<MachineInstruction>();
      const disjoint = loopBodyDisjoint(
        body,
        blocks,
        program,
        low,
        width,
        fact.bound,
        [...guardedCode, { start: low, length: width }, ...LOOP_INTERRUPT_VECTORS],
        candidate,
        mapping,
        borrowed,
        writes,
        (instruction) => {
          const entry = entries.get(plainEntryLabel(instruction) ?? "");
          const protectedRanges = [
            { start: 0, length: 2 },
            { start: low, length: width },
            ...guardedCode,
            ...LOOP_INTERRUPT_VECTORS,
          ];
          const preserved =
            entry !== undefined &&
            reachedInstructionsPreserve(
              [entry],
              entries,
              charge,
              (instruction) =>
                !["sed", "plp", "rti", "brk"].includes(instruction.opcode) &&
                protectedRanges.every(
                  ({ start, length }) =>
                    charge(1) && placedWriteDisjoint(instruction, start, length, program, writes),
                ),
            );
          if (preserved) preservedCalls.add(instruction);
          return preserved;
        },
      );
      if (disjoint) {
        // A source-derived index range belongs to its source counter, not any
        // RAM byte that happens to appear in an otherwise matching header.
        // The legacy pointer matcher below is separately tied to physical bytes.
        if (!charge(program.certifiedStorage?.length ?? 0)) return null;
        const counter = bodyStorageRequest(program, fn, fact.counter);
        const home = program.cycleStorage?.homes.find((home) => home.requestId === counter?.id);
        if (
          counter &&
          home?.address === low &&
          home.bytes === counter.bytes &&
          home.bytes === width &&
          (!recurrence || (matchedFloor ?? matches()))
        ) {
          authenticated.push(fact);
          guardedOccurrences.set(fact, body);
          for (const instruction of preservedCalls) {
            if (!charge(1 + envelopes.length + program.functions.length)) return null;
            const label = plainEntryLabel(instruction);
            const entry = entries.get(label ?? "");
            const callee = program.functions.find((owner) => owner.blocks[0] === entry);
            const storedCounter = envelopes.some(
              (envelope) =>
                envelope.dependencies !== undefined &&
                ((envelope.premises.includes(fact) && fn.blocks.includes(envelope.block)) ||
                  callee?.blocks.includes(envelope.block) === true),
            );
            // Only a call used by a stored-value or result-delivery proof gains
            // this handoff. Unrelated ordinary call-loop summaries retain their
            // own admission boundary.
            if (!results.bodies.has(label ?? "") && !storedCounter) continue;
            // This actual call's reached writers preserved this exact counter
            // and every protected code/vector range. Another call or counter
            // must close its own proof; a callee name alone grants nothing.
            calls.set(instruction, [
              ...(calls.get(instruction) ?? []),
              { address: low, bytes: width },
            ]);
          }
        }
      }
      if (disjoint && candidate.size) {
        for (const [instruction, range] of candidate)
          if (occurrences.get(instruction) === 1) writes.set(instruction, range);
        code.push(...guardedCode);
        if (borrowed.size) {
          protectedBodies.add(fn);
          for (const borrow of borrowed.values()) setupCode.push(...borrow.setupCode);
        }
      }
    }
  }
  let closed = envelopes.filter(
    (entry) =>
      occurrences.get(entry.instruction) === 1 &&
      entry.premises.every((premise) =>
        authenticated.some(
          (fact) =>
            fact.program === premise.program &&
            fact.function === premise.function &&
            fact.header === premise.header &&
            (entry.premiseSites?.filter(({ premise: site }) => site === premise).length
              ? entry.premiseSites
                  .filter(({ premise: site }) => site === premise)
                  .every(({ block }) => guardedOccurrences.get(fact)?.has(block) === true)
              : guardedOccurrences.get(fact)?.has(entry.block.label) === true),
        ),
      ),
  );
  while (
    closed.some((entry) =>
      entry.dependencies?.some(
        (instruction) => !closed.some((other) => other.instruction === instruction),
      ),
    )
  ) {
    const present = new Set(closed.map((entry) => entry.instruction));
    closed = closed.filter(
      (entry) => entry.dependencies?.every((instruction) => present.has(instruction)) ?? true,
    );
  }
  // All provisional envelopes form one inductive invariant. If one guard fails,
  // repeat without its dependent writers; none may rely on a withdrawn range.
  if (closed.length !== envelopes.length)
    return guardedLoopWrites(program, blocks, charge, mapping, closed);
  // The range/guard proof and immutable incoming slots are one memory invariant.
  // A helper reached before the loop can rewrite its caller's incoming slots too.
  if (!charge(program.functions.reduce((count, fn) => count + 1 + fn.blocks.length, 0)))
    return null;
  for (const root of protectedBodies) {
    if (
      !reachedInstructionsPreserve(root.blocks, entries, charge, (instruction) =>
        [...borrows.get(root.id)!.values()].every((borrow) => {
          const update = results.updates.get(instruction);
          return (
            charge(1) &&
            ((update?.bodyId === root.id && update.home === borrow.home) ||
              placedWriteDisjoint(instruction, borrow.home, 2, program, writes))
          );
        }),
      )
    )
      return null;
  }
  // Incoming values are only usable after their writers and pointer homes close
  // together. A skipped guard shape must not leak provisional borrow facts.
  const closedBorrows = new Map([...protectedBodies].map((fn) => [fn.id, borrows.get(fn.id)!]));
  return { writes, code, setupCode, borrows: closedBorrows, calls };
}

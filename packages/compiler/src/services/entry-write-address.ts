import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { directCallSites } from "../machine/call-site-facts.js";
import {
  literalResolver,
  rawAccessFootprint,
  rawAddressBoundResolver,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import { interruptWriteAddresses } from "../semantic/interrupt-address-facts.js";
import type {
  MemoryWriteOperation,
  SemanticOperation,
  StoreOperation,
} from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageRange } from "../storage/storage-types.js";
import { evaluateControlInstruction } from "./entry-loop-state.js";
import type { LoopMachineState } from "./entry-loop-state.js";
import { writeProvenanceResolver } from "./entry-write-provenance.js";
import type { WriteProvenanceInput } from "./entry-write-provenance.js";
import { writeBlockEntries } from "./entry-write-predecessors.js";
import { plainRamSource, readSourceMapping } from "./entry-write-read-source.js";
import { unboundedTypedStore } from "./entry-unbounded-store.js";
import { guardedOrdinalBounds } from "../semantic/guarded-place-proof.js";
import { rawStoreRanges } from "./entry-raw-store-ranges.js";

/** Address knowledge, not the spelling of an indirect operand. */
export type CycleWriteAddress =
  | { readonly kind: "bounded"; readonly ranges: readonly StorageRange[] }
  | { readonly kind: "unbounded" }
  | { readonly kind: "unknown" };

/** Source constraints remain relevant when the final pointer cannot be decoded locally. */
interface SourceWrite {
  readonly operation: MemoryWriteOperation | StoreOperation;
  /** Complete logical write width, independent of how many machine stores remain. */
  readonly width: number;
  readonly address: CycleWriteAddress;
  readonly parameters: readonly BindingId[];
  /** Actual source homes whose copied values must survive bounded raw writers. */
  readonly bindings: readonly BindingId[];
  /** Runtime input bytes must also survive writes recovered from final machine setup. */
  readonly readBytes: readonly number[];
}

/** Per-program instruction identities and raw source associations; neither changes emitted code. */
interface WriteFacts {
  /** Conservatively reserved source-dataflow work plus actual machine scans. */
  readonly work: number;
  readonly instructions: ReadonlyMap<MachineInstruction, CycleWriteAddress>;
  readonly source: ReadonlyMap<string, SourceWrite>;
  readonly privateBytes: ReadonlySet<number>;
}

const UNKNOWN: CycleWriteAddress = { kind: "unknown" };
const UNBOUNDED: CycleWriteAddress = { kind: "unbounded" };
const facts = new WeakMap<MachineProgram, WriteFacts>();
const MAX_WRITE_WORK = 2_000_000;

/** Source spans identify complete raw operations, not just their generated pointer homes. */
function spanKey(span: {
  readonly sourceId: string;
  readonly start: number;
  readonly end: number;
}) {
  return `${span.sourceId}:${span.start}:${span.end}`;
}

/** Include all accessed bytes and split a wrapped sixteen-bit interval. */
function bounded(
  start: number,
  length: number,
): {
  readonly kind: "bounded";
  readonly ranges: readonly StorageRange[];
} {
  if (length >= 65536) return { kind: "bounded", ranges: [{ start: 0, end: 65535 }] };
  const first = start & 0xffff;
  const last = first + length - 1;
  return {
    kind: "bounded",
    ranges:
      last <= 65535
        ? [{ start: first, end: last }]
        : [
            { start: first, end: 65535 },
            { start: 0, end: last & 0xffff },
          ],
  };
}

/** Reuse existing exact-address and interval proofs before considering an unbounded raw operation. */
function sourceWrites(
  program: MachineProgram,
  source: WholeProgram | undefined,
  charge: (amount: number) => boolean,
  mapping: number | undefined,
): Map<string, SourceWrite> {
  const result = new Map<string, SourceWrite>();
  if (!source) return result;
  const typedSources = new Set(
    program.functions.flatMap((fn) =>
      fn.blocks.flatMap((block) =>
        block.instructions.flatMap((instruction) => {
          const label = instruction.storeLabel;
          return label?.unboundedIndex && label.access?.operation.kind === "store"
            ? [label.access.operation]
            : [];
        }),
      ),
    ),
  );
  const semantic = source.semanticBeforeProjection ?? source.semantic;
  const main = source.roots.find((root) => root.kind === "main");
  const functions = new Map(semantic.functions.map((fn) => [bindingIdentityKey(fn.id), fn]));
  const boundedParameters = new Set<string>();
  const forwardedParameters = new Map<string, Set<string>>();
  const parameterReadBytes = new Map<string, Set<number>>();
  const bodies = [...semantic.functions, ...semantic.globals];
  const definitionsByBody = new Map<string, ReadonlyMap<string, SemanticOperation>>();
  const footprints = new Map<SemanticOperation, readonly StorageRange[]>();
  const writtenRanges: StorageRange[] = [];
  const copiedBindings = new Set<string>();
  for (const body of bodies) {
    const count = body.blocks.reduce((n, block) => n + 1 + block.operations.length, 0);
    if (!charge((count + 1) * (count + semantic.globals.length + 3))) return new Map();
    const definitions = valueDefinitions(body.blocks);
    definitionsByBody.set(bindingIdentityKey(body.id), definitions);
    const literal = literalResolver(definitions);
    const upper = rawAddressBoundResolver(definitions, literal);
    const addresses =
      body.entry === null
        ? undefined
        : interruptWriteAddresses(
            semantic,
            body.entry,
            body.blocks,
            main?.kind === "main" &&
              bindingIdentityKey(main.function) === bindingIdentityKey(body.id),
            { irq: new Set(), nmi: new Set() },
            program.storageProfile,
            source.indirectTargets,
          );
    for (const block of body.blocks)
      for (const op of block.operations)
        if (op.kind === "store") copiedBindings.add(bindingIdentityKey(op.place.root));
        else if (op.kind === "memory-write") {
          const exact = addresses?.get(op);
          const ranges =
            typeof exact === "bigint"
              ? bounded(Number(exact), op.width).ranges
              : exact?.ranges.flatMap(
                  (range) => bounded(range.start, range.end - range.start + op.width).ranges,
                );
          const footprint = ranges ?? rawAccessFootprint(op, definitions, literal, upper);
          if (footprint !== null) {
            footprints.set(op, footprint);
            writtenRanges.push(...footprint);
          }
        }
  }
  if (!charge(program.cycleData?.length ?? 0)) return new Map();
  const dataAddresses = new Map(program.cycleData);
  // Module values need interprocedural alias facts. A private copy also cannot
  // ignore a pinned source write covering a home the compiler actually chose.
  const constrainedPlaces = new Set(
    semantic.globals.map((global) => bindingIdentityKey(global.id)),
  );
  if (writtenRanges.length > 0) {
    if (
      !charge((program.certifiedStorage?.length ?? 0) + (program.cycleStorage?.homes.length ?? 0))
    )
      return new Map();
    const homes = new Map(program.cycleStorage?.homes.map((home) => [home.requestId, home]));
    const placedBindings = new Set<string>();
    const clobberedBindings = new Set<string>();
    for (const request of program.certifiedStorage ?? []) {
      if (request.binding === null) continue;
      if (!charge(1 + writtenRanges.length)) return new Map();
      const binding = bindingIdentityKey(request.binding);
      const home = homes.get(request.id);
      if (
        !home ||
        !Number.isSafeInteger(home.address) ||
        !Number.isSafeInteger(home.bytes) ||
        home.address < 0 ||
        home.bytes < 0 ||
        home.address + home.bytes > 65536
      ) {
        clobberedBindings.add(binding);
        continue;
      }
      placedBindings.add(binding);
      if (
        writtenRanges.some(
          (range) => range.start < home.address + home.bytes && range.end >= home.address,
        )
      )
        clobberedBindings.add(binding);
    }
    for (const binding of copiedBindings)
      if (!placedBindings.has(binding) || clobberedBindings.has(binding))
        constrainedPlaces.add(binding);
  }
  for (const body of bodies) {
    const definitions = definitionsByBody.get(bindingIdentityKey(body.id))!;
    const literal = literalResolver(definitions);
    const upper = rawAddressBoundResolver(definitions, literal);
    const counters = new Set(
      program.cycleLoops
        ?.filter((loop) => bindingIdentityKey(loop.function.id) === bindingIdentityKey(body.id))
        .flatMap((loop) => [...loop.valueBounds.keys()]),
    );
    const loopUpper = new Map(
      program.cycleLoops
        ?.filter((loop) => bindingIdentityKey(loop.function.id) === bindingIdentityKey(body.id))
        .flatMap((loop) => [...loop.valueBounds]),
    );
    const parameters = new Map(
      ("parameters" in body ? body.parameters : [])
        .filter((parameter) => parameter.type.kind !== "array" && parameter.type.kind !== "struct")
        .map((parameter) => [bindingIdentityKey(parameter.id), parameter.id] as const),
    );
    const provenanceInput: WriteProvenanceInput = {
      entry: body.entry,
      blocks: body.blocks,
      definitions,
      parameters,
      constrainedPlaces,
      counters,
      literal,
      charge,
      runtimeRead: (op) => {
        const address = literal(op.address);
        if (address === undefined || !charge(program.data.length + writtenRanges.length))
          return false;
        const bytes = Array.from(
          { length: op.width },
          (_, offset) => (Number(address) + offset) & 65535,
        );
        if (!bytes.every((byte) => plainRamSource(byte, mapping))) return false;
        if (
          writtenRanges.some((range) =>
            bytes.some((byte) => byte >= range.start && byte <= range.end),
          )
        )
          return false;
        // Resident declared bytes are not opaque runtime inputs. Their values
        // need a separate memory proof rather than a blanket volatile-read rule.
        return program.data.every((data) => {
          const start = dataAddresses.get(data.id);
          return (
            start === undefined ||
            bytes.every((byte) => byte < start || byte >= start + data.bytes.length)
          );
        });
      },
    };
    const provenance = writeProvenanceResolver(provenanceInput);
    const typedProvenance = body.blocks.some((block) =>
      block.operations.some(
        (operation) => operation.kind === "store" && typedSources.has(operation),
      ),
    )
      ? writeProvenanceResolver({ ...provenanceInput, typedIndex: true })
      : provenance;
    const guardedArguments = new Map<SemanticOperation, ReadonlySet<string>>();
    const guardedRawWrites = new Set<SemanticOperation>();
    if (
      body.entry !== null &&
      body.blocks.some((block) => block.terminator.kind === "branch") &&
      body.blocks.some((block) =>
        block.operations.some(
          (operation) => operation.kind === "call" || operation.kind === "memory-write",
        ),
      )
    ) {
      const count = body.blocks.reduce((n, block) => n + 1 + block.operations.length, 0);
      if (!charge((count + 1) * (count + 1))) return new Map();
      const unstable = new Set(constrainedPlaces);
      for (const block of body.blocks)
        for (const operation of block.operations)
          if (operation.kind === "place-address")
            unstable.add(bindingIdentityKey(operation.place.root));
      // These are denial-only constraints, like the local indexed-store
      // exclusions. They never authorize a physical envelope or remove an alias
      // obligation. The observer's final replay replaces provisional answers.
      guardedOrdinalBounds(
        body.entry,
        body.blocks,
        definitions,
        unstable,
        literal,
        upper,
        () => false,
        (operation, bound) => {
          if (operation.kind === "call")
            guardedArguments.set(
              operation,
              new Set(operation.arguments.filter((argument) => bound(argument) !== undefined)),
            );
          if (
            operation.kind === "memory-write" &&
            rawAccessFootprint(operation, definitions, literal, bound) !== null
          )
            guardedRawWrites.add(operation);
        },
        true,
        new Map(),
        new Set(
          body.blocks.filter((block) => block.terminator.kind === "branch").map(({ id }) => id),
        ),
      );
    }
    for (const block of body.blocks)
      for (const operation of block.operations) {
        if (operation.kind === "call") {
          const callee = functions.get(bindingIdentityKey(operation.callee));
          for (const [index, argument] of operation.arguments.entries()) {
            const parameter = callee?.parameters[index];
            if (!parameter || parameter.type.kind === "array" || parameter.type.kind === "struct")
              continue;
            const key = bindingIdentityKey(parameter.id);
            const constraints = provenance(argument);
            const reads = parameterReadBytes.get(key) ?? new Set<number>();
            for (const byte of constraints.readBytes) reads.add(byte);
            parameterReadBytes.set(key, reads);
            if (
              literal(argument) !== undefined ||
              upper(argument) !== undefined ||
              guardedArguments.get(operation)?.has(argument) ||
              !constraints.runtime
            )
              boundedParameters.add(key);
            for (const input of constraints.parameters) {
              const from = bindingIdentityKey(input);
              const targets = forwardedParameters.get(from) ?? new Set<string>();
              targets.add(key);
              forwardedParameters.set(from, targets);
            }
          }
        }
        if (
          operation.kind !== "memory-write" &&
          !(operation.kind === "store" && typedSources.has(operation))
        )
          continue;
        const width =
          operation.kind === "memory-write" ? operation.width : semanticTypeSize(operation.type);
        const footprint =
          operation.kind === "memory-write" ? (footprints.get(operation) ?? null) : null;
        const conditional =
          footprint === null && operation.kind === "memory-write"
            ? rawAccessFootprint(
                operation,
                definitions,
                literal,
                (value) => loopUpper.get(value) ?? upper(value),
              )
            : null;
        const indexes =
          operation.kind === "store"
            ? operation.place.path.flatMap((part) =>
                part.kind === "index" && literal(part.value) === undefined
                  ? [typedProvenance(part.value)]
                  : [],
              )
            : [];
        const constraints =
          operation.kind === "memory-write"
            ? provenance(operation.address)
            : {
                runtime: indexes.length > 0 && indexes.every((index) => index.runtime),
                parameters: indexes.flatMap((index) => index.parameters),
                bindings: indexes.flatMap((index) => index.bindings),
                readBytes: indexes.flatMap((index) => index.readBytes),
              };
        const address: CycleWriteAddress =
          footprint !== null
            ? { kind: "bounded", ranges: footprint }
            : constraints.runtime && conditional === null && !guardedRawWrites.has(operation)
              ? UNBOUNDED
              : UNKNOWN;
        const key = spanKey(operation.span);
        result.set(
          key,
          result.has(key)
            ? { operation, width, address: UNKNOWN, parameters: [], bindings: [], readBytes: [] }
            : {
                operation,
                width,
                address,
                parameters: constraints.parameters,
                bindings: constraints.bindings,
                readBytes: constraints.readBytes,
              },
        );
      }
  }
  // An argument may carry a bounded address even when its bytewise addition has
  // no locally known byte. Follow scalar forwarding without inventing a physical
  // envelope for the callee; it still needs actual machine or object proof.
  const pending = [...new Set([...boundedParameters, ...parameterReadBytes.keys()])];
  for (let at = 0; at < pending.length; at++) {
    const from = pending[at]!;
    const targets = forwardedParameters.get(from);
    const reads = parameterReadBytes.get(from) ?? new Set<number>();
    if (!charge(1 + (targets?.size ?? 0) * (1 + reads.size))) return new Map();
    for (const target of targets ?? []) {
      const bounded = boundedParameters.has(from) && !boundedParameters.has(target);
      if (bounded) boundedParameters.add(target);
      const inputs = parameterReadBytes.get(target) ?? new Set<number>();
      const before = inputs.size;
      for (const byte of reads) inputs.add(byte);
      parameterReadBytes.set(target, inputs);
      if (bounded || inputs.size !== before) pending.push(target);
    }
  }
  for (const [key, origin] of result) {
    if (!charge(1 + origin.parameters.length)) return new Map();
    const readBytes = new Set(origin.readBytes);
    for (const parameter of origin.parameters) {
      const reads = parameterReadBytes.get(bindingIdentityKey(parameter));
      if (!charge(reads?.size ?? 0)) return new Map();
      for (const byte of reads ?? []) readBytes.add(byte);
    }
    if (
      origin.address.kind === "unbounded" &&
      origin.parameters.some((parameter) => boundedParameters.has(bindingIdentityKey(parameter)))
    )
      result.set(key, { ...origin, address: UNKNOWN, readBytes: [...readBytes] });
    else result.set(key, { ...origin, readBytes: [...readBytes] });
  }
  return result;
}

/** Known bytes of the actual zero-page pair also bound an indirect destination. */
function indirectAddress(i: MachineInstruction, state: LoopMachineState): CycleWriteAddress {
  if (
    i.operand?.kind !== "absolute" ||
    i.mode !== "indirect-indexed-y" ||
    !Number.isInteger(i.operand.value) ||
    i.operand.value < 0 ||
    i.operand.value > 255
  )
    return UNKNOWN;
  const low = state.memory.get(i.operand.value);
  const high = state.memory.get((i.operand.value + 1) & 255);
  if (high === undefined) return low === undefined ? UNBOUNDED : UNKNOWN;
  const y = state.y;
  const first = (high << 8) + (low ?? 0) + (y ?? 0);
  return bounded(first, (low === undefined ? 256 : 1) + (y === undefined ? 255 : 0));
}

/** Public object bytes remain mutable through opaque writes; only private facts survive. */
function privateBytes(program: MachineProgram, charge: (amount: number) => boolean): Set<number> {
  const result = new Set<number>();
  if (!charge(program.cycleData?.length ?? 0)) return result;
  const dataAddresses = new Map(program.cycleData);
  for (const home of program.cycleStorage?.homes ?? []) {
    if (
      !Number.isSafeInteger(home.address) ||
      !Number.isSafeInteger(home.bytes) ||
      home.address < 0 ||
      home.bytes < 0 ||
      home.address + home.bytes > 65536
    )
      continue;
    if (!charge(home.bytes)) return new Set();
    for (let offset = 0; offset < home.bytes; offset++) result.add(home.address + offset);
  }
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks)
      for (const i of block.instructions) {
        if (!charge(1)) return new Set();
        if (i.mode === "indirect-indexed-y" && i.operand?.kind === "absolute") {
          result.add(i.operand.value);
          result.add((i.operand.value + 1) & 255);
        }
      }
  for (const data of program.data) {
    const start = dataAddresses.get(data.id);
    if (start === undefined) continue;
    if (!charge(data.bytes.length)) return new Set();
    for (let offset = 0; offset < data.bytes.length; offset++) result.delete(start + offset);
  }
  return result;
}

/** Track actual local byte setup; calls and public-memory writes do not invent constants. */
function collect(program: MachineProgram): WriteFacts {
  let work = 0;
  const charge = (amount: number) => (work += amount) <= MAX_WRITE_WORK;
  // A graph containing only source-free direct instructions has no pointer or
  // source association for this query to recover. Direct physical footprints
  // are proved by its callers. Avoid repeatedly rebuilding a predecessor graph
  // full of empty aliases when every answer here is necessarily unknown.
  let needsProvenance = false;
  provenanceSearch: for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length))
        return { work, instructions: new Map(), source: new Map(), privateBytes: new Set() };
      needsProvenance = block.instructions.some(
        (i) =>
          i.mode === "indirect-indexed-y" ||
          i.source !== null ||
          i.storeLabel !== undefined ||
          !!i.observerOrigins?.length,
      );
      if (needsProvenance) break provenanceSearch;
    }
  const original = program.cycleSource ?? program.cycleLoops?.[0]?.program;
  if (!needsProvenance)
    sourceSearch: for (const semantic of new Set([
      original?.semantic,
      original?.semanticBeforeProjection,
    ]))
      for (const body of [...(semantic?.functions ?? []), ...(semantic?.globals ?? [])])
        for (const block of body.blocks) {
          if (!charge(1 + block.operations.length))
            return { work, instructions: new Map(), source: new Map(), privateBytes: new Set() };
          needsProvenance = block.operations.some((operation) => operation.kind === "memory-write");
          if (needsProvenance) break sourceSearch;
        }
  if (!needsProvenance)
    return { work, instructions: new Map(), source: new Map(), privateBytes: new Set() };
  let mapping = readSourceMapping(program, charge);
  let rawStoreBounds = rawStoreRanges(program, charge, mapping);
  const source = sourceWrites(
    program,
    program.cycleSource ?? program.cycleLoops?.[0]?.program,
    charge,
    mapping,
  );
  const privateSet = privateBytes(program, charge);
  const instructions = new Map<MachineInstruction, CycleWriteAddress>();
  const calls = new Map<MachineInstruction, ReadonlyMap<number, number>>();
  const machineBounds = new Map<string, readonly StorageRange[]>();
  const bodies = [program.startup, ...program.functions];
  /** Re-evaluate the same immutable instructions when a source constraint becomes stronger. */
  const scan = () => {
    instructions.clear();
    calls.clear();
    for (const fn of bodies) {
      const entries = writeBlockEntries(program, fn, charge);
      if (!entries) return false;
      // Clone carried values at each unique predecessor edge. An unresolved
      // boundary needs a complete new pointer setup before source evidence can
      // discharge its address obligation.
      const exits = new Map<
        string,
        {
          state: LoopMachineState;
          written: ReadonlySet<number>;
          unresolved: boolean;
        }
      >();
      for (const entry of entries) {
        const block = entry.block;
        const previous = entry.predecessor && exits.get(entry.predecessor.label);
        if (previous && !charge(previous.state.memory.size + previous.written.size)) return false;
        let state: LoopMachineState = previous
          ? { ...previous.state, memory: new Map(previous.state.memory) }
          : { d: 0, memory: new Map(), mapping };
        let unresolved = previous ? previous.unresolved : entry.unresolved;
        const written = new Set(previous ? previous.written : []);
        for (const [index, i] of block.instructions.entries()) {
          if (!charge(1)) return false;
          let address = indirectAddress(i, state);
          const rawRange = rawStoreBounds.get(i);
          if (rawRange !== undefined) address = { kind: "bounded", ranges: rawRange };
          const origin = i.source === null ? undefined : source.get(spanKey(i.source));
          if (address.kind === "unbounded") {
            // Source constraints prevent the exception; only actual machine
            // setup or a separately closed object envelope proves separation.
            const typed =
              i.storeLabel !== undefined ||
              i.observerOrigins?.some((origin) => origin.kind !== "raw");
            const pointer = i.operand?.kind === "absolute" ? i.operand.value : undefined;
            const incomingClosed =
              !unresolved ||
              (pointer !== undefined && written.has(pointer) && written.has((pointer + 1) & 255));
            const raw =
              typed || !incomingClosed
                ? undefined
                : ((origin?.operation.kind === "memory-write" ? origin : undefined) ??
                  i.observerOrigins
                    ?.flatMap((origin) =>
                      origin.kind === "raw" && origin.operation.kind === "memory-write"
                        ? [source.get(spanKey(origin.operation.span))]
                        : [],
                    )
                    .find((origin) => origin?.operation.kind === "memory-write"));
            address =
              origin?.operation.kind === "store" &&
              origin.address.kind === "unbounded" &&
              unboundedTypedStore(program, fn, block, index, charge)
                ? UNBOUNDED
                : raw?.address.kind === "bounded"
                  ? UNKNOWN
                  : (raw?.address ?? UNKNOWN);
          }
          const previous = instructions.get(i);
          instructions.set(
            i,
            previous === undefined
              ? address
              : previous.kind === "bounded" && address.kind === "bounded"
                ? { kind: "bounded", ranges: [...previous.ranges, ...address.ranges] }
                : previous.kind === "unbounded" && address.kind === "unbounded"
                  ? UNBOUNDED
                  : UNKNOWN,
          );
          if (i.opcode === "jsr") {
            // A shared instruction identity may occur at several physical sites.
            // Any caller's known setup must survive, rather than the last site winning.
            const known = new Map(calls.get(i));
            if (!charge(known.size + state.memory.size)) return false;
            for (const [byte, value] of state.memory) known.set(byte, value);
            calls.set(i, known);
            state = { d: 0, memory: new Map(), mapping };
            written.clear();
            unresolved = true;
            continue;
          }
          if (
            ["sta", "stx", "sty"].includes(i.opcode) &&
            (i.mode === "absolute" || i.mode === "zero-page") &&
            i.operand?.kind === "absolute"
          )
            written.add(i.operand.value);
          if (evaluateControlInstruction(i, state)) continue;
          for (const register of i.defines.registers)
            if (register === "a" || register === "x" || register === "y")
              state[register] = undefined;
          for (const flag of i.defines.flags)
            if (flag === "c" || flag === "z" || flag === "n" || flag === "v" || flag === "d")
              state[flag] = undefined;
          if (
            ["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode) &&
            i.mode !== "accumulator"
          ) {
            const direct =
              (i.mode === "absolute" || i.mode === "zero-page") && i.operand?.kind === "absolute"
                ? i.operand.value
                : undefined;
            if (direct !== undefined) state.memory.delete(direct);
            else {
              if (!charge(state.memory.size)) return false;
              for (const byte of state.memory.keys())
                if (
                  address.kind === "unbounded"
                    ? !privateSet.has(byte)
                    : address.kind !== "bounded" ||
                      address.ranges.some((range) => byte >= range.start && byte <= range.end)
                )
                  state.memory.delete(byte);
            }
          }
        }
        exits.set(block.label, { state, written, unresolved });
      }
    }
    return true;
  };
  if (!scan())
    return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
  // A scalar parameter with a known setup at any direct caller is not an
  // unconstrained runtime word, even if this callee reads it in another block.
  let changed = true;
  while (changed) {
    changed = false;
    // Startup pins are a premise, not a result. Confirm that every writer
    // preserves them; otherwise no provisional read-based exemption survives.
    if (mapping !== undefined && readSourceMapping(program, charge, instructions) !== mapping) {
      mapping = undefined;
      // These regions authenticated address calculations under the old read
      // mapping. Revalidate them before rescanning; stores still reach RAM
      // beneath ROM, but subsequent address loads can read different bytes.
      rawStoreBounds = rawStoreRanges(program, charge, mapping);
      changed = true;
    }
    // Machine setup can reveal bounds which the source expression query cannot
    // recover. Such a raw writer still invalidates copied values in the actual
    // placed homes it may cover; source-level opacity cannot hide that overlap.
    const rawRanges: StorageRange[] = [];
    const readExclusions: StorageRange[] = [];
    const recovered = new Map<
      string,
      { count: number; bounded: boolean; ranges: StorageRange[] }
    >();
    for (const [i, address] of instructions) {
      if (!charge(1))
        return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
      if (
        !["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode) ||
        i.mode === "accumulator"
      )
        continue;
      let ranges = address.kind === "bounded" ? address.ranges : undefined;
      if (!ranges && i.operand?.kind === "absolute") {
        if (i.mode === "absolute" || i.mode === "zero-page")
          ranges = bounded(i.operand.value, 1).ranges;
        else if (i.mode === "absolute-x" || i.mode === "absolute-y")
          ranges = bounded(i.operand.value, 256).ranges;
        else if (i.mode === "zero-page-x" || i.mode === "zero-page-y")
          ranges = [{ start: 0, end: 255 }];
      }
      if (ranges) readExclusions.push(...ranges);
      if (i.opcode !== "sta" || (i.storeLabel !== undefined && i.storeLabel.access?.kind !== "raw"))
        continue;
      // Source spans can also mark pointer setup. Only indirect destination
      // stores or explicitly volatile direct stores count toward raw byte coverage.
      const operations = i.observerOrigins?.length
        ? i.observerOrigins.flatMap((origin) =>
            origin.kind === "raw" &&
            origin.operation.kind === "memory-write" &&
            origin.byte !== null
              ? [origin.operation]
              : [],
          )
        : i.source === null ||
            (i.mode !== "indirect-indexed-y" &&
              !i.memory.some((effect) => effect.kind === "write" && effect.volatile))
          ? []
          : [source.get(spanKey(i.source))?.operation].flatMap((op) =>
              op?.kind === "memory-write" ? [op] : [],
            );
      if (!charge(operations.length))
        return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
      if (operations.length > 0 && ranges) rawRanges.push(...ranges);
      for (const operation of operations) {
        const key = spanKey(operation.span);
        const proof = recovered.get(key) ?? { count: 0, bounded: true, ranges: [] };
        proof.count++;
        proof.bounded &&= ranges !== undefined;
        if (ranges) proof.ranges.push(...ranges);
        recovered.set(key, proof);
      }
    }
    // Unknown writers cannot authenticate opaque input bytes. A recovered range
    // must cover every emitted byte before it can establish read separation.
    if (!charge(source.size))
      return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
    const unresolvedReadWriter = [...source].some(([key, origin]) => {
      const proof = recovered.get(key);
      return origin.address.kind === "unknown" && !(proof?.bounded && proof.count >= origin.width);
    });
    const clobbered = new Set<string>();
    if (!charge(program.cycleStorage?.homes.length ?? 0))
      return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
    const homes = new Map(program.cycleStorage?.homes.map((home) => [home.requestId, home]));
    for (const request of program.certifiedStorage ?? []) {
      if (!charge(1 + rawRanges.length))
        return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
      if (request.binding === null) continue;
      const home = homes.get(request.id);
      if (
        !home ||
        rawRanges.some(
          (range) => range.start < home.address + home.bytes && range.end >= home.address,
        )
      )
        clobbered.add(bindingIdentityKey(request.binding));
    }
    machineBounds.clear();
    for (const [key, origin] of source) {
      if (!charge(1 + origin.bindings.length + origin.readBytes.length * readExclusions.length))
        return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
      const physical = recovered.get(key);
      if (physical?.bounded && physical.count >= origin.width)
        machineBounds.set(key, physical.ranges);
      if (origin.address.kind !== "unbounded") continue;
      const copiedValueChanged = origin.bindings.some((binding) =>
        clobbered.has(bindingIdentityKey(binding)),
      );
      const constrained =
        copiedValueChanged ||
        origin.readBytes.length === 0 ||
        mapping === undefined ||
        (origin.readBytes.length > 0 &&
          (unresolvedReadWriter ||
            origin.readBytes.some((byte) =>
              readExclusions.some((range) => byte >= range.start && byte <= range.end),
            ))) ||
        origin.parameters.some((parameter) => {
          const request = program.certifiedStorage?.find(
            (request) =>
              request.storageClass === "parameter" &&
              request.binding !== null &&
              bindingIdentityKey(request.binding) === bindingIdentityKey(parameter),
          );
          const home = program.cycleStorage?.homes.find((home) => home.requestId === request?.id);
          const owner = program.functions.find(
            (fn) =>
              fn.sourceFunction !== undefined &&
              request !== undefined &&
              bindingIdentityKey(fn.sourceFunction) === bindingIdentityKey(request.owner),
          );
          if (!home || !owner) return true;
          if (!charge(instructions.size + bodies.reduce((sum, fn) => sum + fn.blocks.length, 0)))
            return true;
          const sites = directCallSites(bodies, owner);
          return (
            sites === null ||
            sites.some((site) => {
              const values = calls.get(site.block.instructions[site.index]!);
              return Array.from({ length: home.bytes }, (_, offset) => home.address + offset).some(
                (byte) => values?.has(byte),
              );
            })
          );
        });
      if (constrained) {
        source.set(key, { ...origin, address: UNKNOWN });
        changed = true;
      }
    }
    // Rebuild facts after tightening a source address. Otherwise a private byte
    // preserved under the provisional exception could become a stale constant.
    if (changed && !scan())
      return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
  }
  // Publish independent complete machine bounds only after the fixed point.
  // An unknown read source forbids an exemption, not a separately proved range.
  // These facts never feed back into the scan that established their bytes.
  if (!charge(machineBounds.size))
    return { work, instructions: new Map(), source: new Map(), privateBytes: privateSet };
  for (const [key, ranges] of machineBounds) {
    const origin = source.get(key);
    if (origin && origin.address.kind !== "bounded")
      source.set(key, { ...origin, address: { kind: "bounded", ranges } });
  }
  return { work, instructions, source, privateBytes: privateSet };
}

/** Cache only immutable program identities, never a lookalike opcode/operand pair. */
function writeFacts(program: MachineProgram): WriteFacts {
  const cached = facts.get(program);
  if (cached) return cached;
  const result = collect(program);
  facts.set(program, result);
  return result;
}

/**
 * Classify a cost-proof write by available address evidence. A genuinely
 * unbounded runtime raw write or authenticated unchecked typed index receives an
 * exception only after positive ordinary-RAM input provenance and the absence
 * of any proved index bound have been established. It is then assumed not to hit
 * generated code, private execution storage, the hardware stack, banking pins,
 * interrupt vectors or other stock interrupt-routing configuration bytes:
 * otherwise those implementation details would prevent costing ordinary pointer
 * code at all. This assumption never applies to a known address, a bounded indexed or
 * borrowed envelope, or an unsupported typed-object proof. Such writes retain
 * their actual interference obligations.
 *
 * This query is only for those private-state cost obligations. It does not
 * remove or move a store, change volatile effects, or discharge ordering against
 * declared objects, placed data, assets or general MMIO. Preserving stock
 * routing configuration is a timing assumption, not a stored-value guarantee.
 *
 * @param program Actual immutable placed program.
 * @param instruction Actual store identity in that program.
 * @returns A physical interval, an authenticated unbounded destination, or missing proof.
 */
export function cycleWriteAddress(
  program: MachineProgram,
  instruction: MachineInstruction,
): CycleWriteAddress {
  return writeFacts(program).instructions.get(instruction) ?? UNKNOWN;
}

/** Apply the same raw-source classification to the source-side vector obligation. */
export function cycleRawWriteAddress(
  program: MachineProgram,
  operation: MemoryWriteOperation,
): CycleWriteAddress {
  return writeFacts(program).source.get(spanKey(operation.span))?.address ?? UNKNOWN;
}

/** Only private execution bytes, not declared object values, survive an unbounded raw store. */
export function cycleWritePreservesByte(
  program: MachineProgram,
  instruction: MachineInstruction,
  byte: number,
): boolean {
  const proof = writeFacts(program);
  return proof.instructions.get(instruction)?.kind === "unbounded" && proof.privateBytes.has(byte);
}

/** Charge cached address-analysis work to the caller's existing finite proof budget. */
export function cycleWriteProofWork(program: MachineProgram): number {
  return writeFacts(program).work;
}

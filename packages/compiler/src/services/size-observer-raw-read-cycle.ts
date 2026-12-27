import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { bindingLabel, entersRestoration } from "../machine/lower-control.js";
import {
  instructionAccessEnvelope,
  operandAddress,
  wrappedRange,
} from "../machine/nmos6510-access.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { SourceSpan } from "../project/types.js";
import type {
  CallOperation,
  LoadOperation,
  MemoryReadOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticGlobal,
  StoreOperation,
} from "../semantic/operations.js";
import type { StorageRange } from "../storage/storage-types.js";
import { findNamedObjectBacking } from "./size-observer-backing.js";
import type { BorrowValidation } from "./size-observer-borrows.js";
import {
  body,
  direct,
  immediate,
  request,
  scalar,
  side,
  storage,
} from "./size-observer-complement-field-layout.js";
import type { Body, Item } from "./size-observer-complement-field-layout.js";
import { admittedRawRam, failure } from "./size-observer-raw-layout.js";
import type { RawOperation, ResidualFailure } from "./size-observer-raw-layout.js";
import type { FinalObserverInput } from "./size-observers.js";

/** Source identities for one entry and one unconditional raw-read cycle. */
interface RawReadCycle {
  readonly main: SemanticFunction;
  readonly entry: SemanticBlock;
  readonly condition: SemanticBlock;
  readonly loop: SemanticBlock;
  /** The empty block after the loop, or null when it was left out because nothing reaches it. */
  readonly exit: SemanticBlock | null;
  readonly operation: MemoryReadOperation;
  readonly range: StorageRange;
  readonly rows: SemanticGlobal;
  readonly result: StoreOperation;
  readonly rowCall: CallOperation;
  readonly row: SemanticFunction;
  readonly rowRead: LoadOperation;
  readonly mask: number;
  readonly observeCall: CallOperation;
  readonly observer: SemanticFunction;
}

type Shared = FinalObserverInput["candidate"]["shared"];

/** Match a single source block that performs the entire body and returns directly. */
function returnedBlock(source: SemanticFunction): SemanticBlock | null {
  const [entry] = source.blocks;
  return source.blocks.length === 1 &&
    entry?.id === source.entry &&
    entry.terminator.kind === "return"
    ? entry
    : null;
}

/** Verify the leaf reads a byte at a mask-bounded index from its unique borrowed argument. */
function rowRead(fn: SemanticFunction) {
  const block = returnedBlock(fn);
  if (block?.terminator.kind !== "return" || block.operations.length !== 4) return null;
  const [column, mask, index, load] = block.operations;
  const [backing, ordinal] = fn.parameters;
  const type = backing?.type;
  if (
    fn.parameters.length !== 2 ||
    backing === undefined ||
    type?.kind !== "array" ||
    type.element.kind !== "scalar" ||
    type.element.name !== "byte" ||
    column?.kind !== "load" ||
    column.place.root !== ordinal?.id ||
    column.place.path.length !== 0 ||
    mask?.kind !== "constant" ||
    typeof mask.value !== "bigint" ||
    mask.value < 0n ||
    mask.value >= BigInt(type.length) ||
    mask.value > 0xffn ||
    index?.kind !== "binary" ||
    index.operator !== "&" ||
    index.left !== column.result ||
    index.right !== mask.result ||
    load?.kind !== "load" ||
    load.place.root !== backing.id ||
    load.place.path.length !== 1 ||
    load.place.path[0]?.kind !== "index" ||
    load.place.path[0].value !== index.result ||
    load.result !== block.terminator.value
  )
    return null;
  return { load, mask: Number(mask.value) };
}

/**
 * Recognize a word sample, one bounded borrowed read, a fixed result store and a returning
 * observation call in a single-entry loop. Source topology alone never admits the construction.
 * @param input Closed source and selected cooperative target facts.
 * @param borrows Named backing already proved on both layouts.
 * @param raw All reachable raw operations, with their original block identities.
 * @returns The exact source trace to check in each final layout, or null for fallback.
 * @example const cycle = rawReadCycle(input, borrows, raw);
 */
export function rawReadCycle(
  input: FinalObserverInput,
  borrows: Extract<BorrowValidation, { readonly kind: "complete" }>,
  raw: readonly { readonly operation: RawOperation; readonly block: SemanticBlock }[],
): RawReadCycle | null {
  const [site] = raw;
  const program = input.checked.program;
  const main = program.semantic.functions.find(({ id }) => id === program.semantic.main);
  const [entry, condition, loop, exit] = main?.blocks ?? [];
  if (
    raw.length !== 1 ||
    site?.operation.kind !== "memory-read" ||
    site.operation.width !== 2 ||
    site.operation.byteOrder !== "low-first" ||
    !site.operation.volatile ||
    main === undefined ||
    main.blocks.length !== (exit === undefined ? 3 : 4) ||
    program.reachableFunctions.length !== 3 ||
    (program.interruptRoutes?.length ?? 0) !== 0 ||
    program.roots.some(({ kind }) => kind === "callable" || kind === "interrupt") ||
    entry?.id !== main.entry ||
    entry.operations.length !== 0 ||
    entry.terminator.kind !== "jump" ||
    entry.terminator.target !== condition?.id ||
    condition.terminator.kind !== "jump" ||
    condition.terminator.target !== loop?.id ||
    condition.operations.length !== 1 ||
    condition.operations[0]?.kind !== "constant" ||
    condition.operations[0].value !== true ||
    loop !== site.block ||
    loop.terminator.kind !== "jump" ||
    loop.terminator.target !== condition.id ||
    loop.operations.length !== 8 ||
    (exit !== undefined &&
      (exit.operations.length !== 0 ||
        exit.terminator.kind !== "return" ||
        exit.terminator.value !== null))
  )
    return null;
  const [address, rawRead, save, borrow, column, rowCall, result, observeCall] = loop.operations;
  if (
    address?.kind !== "constant" ||
    typeof address.value !== "bigint" ||
    rawRead !== site.operation ||
    rawRead.address !== address.result ||
    save?.kind !== "store" ||
    save.place.path.length !== 0 ||
    save.value !== rawRead.result ||
    borrow?.kind !== "place-address" ||
    borrow.place.path.length !== 0 ||
    !borrows.operations.has(borrow) ||
    column?.kind !== "load" ||
    column.place.root !== save.place.root ||
    column.place.path.length !== 0 ||
    rowCall?.kind !== "call" ||
    rowCall.arguments.length !== 2 ||
    rowCall.arguments[0] !== borrow.result ||
    rowCall.arguments[1] !== column.result ||
    result?.kind !== "store" ||
    result.place.path.length !== 0 ||
    result.type.kind !== "scalar" ||
    result.type.name !== "byte" ||
    result.value !== rowCall.result ||
    observeCall?.kind !== "call" ||
    observeCall.arguments.length !== 0 ||
    observeCall.result !== null
  )
    return null;
  const range = { start: Number(address.value), end: Number(address.value) + 1 };
  const { returningBodies } = program.interruptOwnership ?? {};
  const row = program.semantic.functions.find(({ id }) => id === rowCall.callee);
  const observer = program.semantic.functions.find(({ id }) => id === observeCall.callee);
  const rows = program.semantic.globals.find(({ id }) => id === borrow.place.root);
  const resultGlobal = program.semantic.globals.find(({ id }) => id === result.place.root);
  if (
    !admittedRawRam(range) ||
    !input.checked.profile.storage.ram.some(
      ({ start, end }) => start <= range.start && range.end <= end,
    ) ||
    row === undefined ||
    observer === undefined ||
    row === observer ||
    row === main ||
    observer === main ||
    rows === undefined ||
    rows.type.kind !== "array" ||
    rows.placement?.at == null ||
    resultGlobal?.placement?.at == null ||
    returningBodies?.get(bindingIdentityKey(row.id)) !== true ||
    returningBodies?.get(bindingIdentityKey(observer.id)) !== true ||
    row.parameters[0] === undefined ||
    !borrows.parameters.has(bindingIdentityKey(row.parameters[0].id)) ||
    returnedBlock(observer)?.operations.length !== 0
  )
    return null;
  const load = rowRead(row);
  if (load === null) return null;
  return {
    main,
    entry,
    condition,
    loop,
    exit: exit ?? null,
    operation: rawRead,
    range,
    rows,
    result,
    rowCall,
    row,
    rowRead: load.load,
    mask: load.mask,
    observeCall,
    observer,
  };
}

/** Inclusive overlap: both bytes must belong to the one exact declared object, or neither may. */
function overlaps(left: StorageRange, right: StorageRange): boolean {
  return left.start <= right.end && right.start <= left.end;
}

/**
 * Recognize the optional whole-word BSS overlap. A byte, larger object, initializer, other
 * interval, or missing backing never grants permission to bypass the general overlap guard.
 * @param input Original checked placement and type declarations.
 * @param cycle Source operation whose two bytes must agree.
 * @param shared One independently placed layout.
 * @returns The actual object identity, or undefined if there is no exact overlap proof.
 * @example const owner = rawReadCycleOwnedWord(input, cycle, shared);
 */
export function rawReadCycleOwnedWord(
  input: FinalObserverInput,
  cycle: RawReadCycle,
  shared: Shared,
): string | undefined {
  const declared = input.checked.program.semantic.globals.filter(
    ({ placement, type, storage, entry }) =>
      placement?.at === cycle.range.start &&
      type.kind === "scalar" &&
      type.name === "word" &&
      storage === "module" &&
      entry === null,
  );
  if (declared.length !== 1) return undefined;
  const id = bindingLabel("global", declared[0]!.id);
  const intervals = shared.layout.intervals.filter((interval) => overlaps(interval, cycle.range));
  const [interval] = intervals;
  const data = shared.layout.program.data.filter((object) => object.id === id);
  return intervals.length === 1 &&
    interval?.id === id &&
    interval.kind === "bss" &&
    interval.start === cycle.range.start &&
    interval.end === cycle.range.end &&
    data.length === 1 &&
    data[0]?.kind === "bss" &&
    data[0].bytes.length === 2
    ? id
    : undefined;
}

/** Each source position must retain its one exact emitted block, even for empty aliases. */
function sourceBlock(fn: Body, source: SemanticBlock): MachineBlock | undefined {
  const labels = fn.mapping.get(source);
  return labels?.length === 1 ? fn.blocks.get(labels[0]!) : undefined;
}

/** An empty adjacent alias has no instructions or control-transfer bus effects. */
function alias(first: MachineBlock, next: MachineBlock): boolean {
  return (
    first.instructions.length === 0 &&
    first.origin === next.origin &&
    first.terminator.kind === "fallthrough" &&
    first.terminator.target === next.label
  );
}

function sameSpan(actual: SourceSpan | null, source: SourceSpan): boolean {
  return (
    actual?.sourceId === source.sourceId &&
    actual.start === source.start &&
    actual.end === source.end
  );
}

/** Validate a real JSR whose normal return reaches the following machine instruction. */
function exactCall(item: Item | undefined, call: CallOperation, callee: Body): boolean {
  const operand = item?.instruction.operand;
  return (
    item?.instruction.opcode === "jsr" &&
    item.instruction.mode === "absolute" &&
    operand?.kind === "label" &&
    operand.label === callee.actual.id &&
    (operand.offset ?? 0) === 0 &&
    operand.addressByte === undefined &&
    operand.transform === undefined &&
    operand.addressTransform === undefined &&
    sameSpan(item.instruction.source, call.span)
  );
}

/** Control transfers are valid only as checked calls or structured block edges. */
const INLINE_TRANSFERS = new Set([
  "bcc",
  "bcs",
  "beq",
  "bmi",
  "bne",
  "bpl",
  "bvc",
  "bvs",
  "brk",
  "jmp",
  "jsr",
  "rti",
  "rts",
]);

/** Restrict application instructions to the state-preserving ABI used by these three bodies. */
function applicationInstruction(instruction: MachineInstruction): boolean {
  return (
    !INLINE_TRANSFERS.has(instruction.opcode) &&
    !instruction.defines.registers.includes("s") &&
    !instruction.defines.flags.some((flag) => flag === "d" || flag === "i") &&
    !instruction.memory.some((effect) => effect.volatile)
  );
}

/** The only input reads and result write permitted by the physical footprint check. */
interface CallerTrace {
  readonly loop: MachineBlock;
  readonly result: Item;
  readonly resultAddress: number;
}

/** Match actual effects in executing order, without relying on instruction identity deduplication. */
function orderedCaller(
  input: FinalObserverInput,
  cycle: RawReadCycle,
  main: Body,
  row: Body,
  observed: Body,
): CallerTrace | null {
  const entry = sourceBlock(main, cycle.entry);
  const condition = sourceBlock(main, cycle.condition);
  const loop = sourceBlock(main, cycle.loop);
  const exit = cycle.exit === null ? null : sourceBlock(main, cycle.exit);
  const result = scalar(main.view, cycle.result.place.root, cycle.main.id);
  if (
    entry === undefined ||
    condition === undefined ||
    loop === undefined ||
    exit === undefined ||
    new Set([entry, condition, loop, exit]).size !== 4 ||
    main.blocks.size !== (exit === null ? 3 : 4) ||
    main.actual.blocks[0] !== entry ||
    main.actual.origin !== entry.origin ||
    !alias(entry, condition) ||
    !alias(condition, loop) ||
    loop.terminator.kind !== "jump" ||
    loop.terminator.opcode !== "jmp" ||
    loop.terminator.target !== loop.label ||
    (exit !== null &&
      (exit.instructions.length !== 0 ||
        (exit.terminator.kind !== "unreachable" && !entersRestoration(exit.terminator)))) ||
    result === null
  )
    return null;
  const items = main.items.filter(({ block }) => block === loop);
  const calls = items.filter(({ instruction }) => instruction.opcode === "jsr");
  const [rowItem, observedItem] = calls;
  const store = rowItem === undefined ? undefined : items[rowItem.index + 1];
  if (
    calls.length !== 2 ||
    !exactCall(rowItem, cycle.rowCall, row) ||
    !exactCall(observedItem, cycle.observeCall, observed) ||
    observedItem !== items.at(-1) ||
    store === undefined ||
    store.index + 1 !== observedItem?.index ||
    !direct(main, store, "sta", result.address, input) ||
    !sameSpan(store.instruction.source, cycle.result.span)
  )
    return null;
  for (const [index, item] of items.entries()) {
    const { instruction } = item;
    if (index < 2) {
      const [origin] = instruction.observerOrigins ?? [];
      if (
        instruction.observerOrigins?.length !== 1 ||
        origin?.operation !== cycle.operation ||
        origin.recipe !== "raw-fixed" ||
        origin.kind !== "raw" ||
        origin.byte !== index ||
        origin.position !== index ||
        origin.length !== 2
      )
        return null;
    } else if (item !== rowItem && item !== observedItem && !applicationInstruction(instruction))
      return null;
  }
  return { loop, result: store, resultAddress: result.address };
}

/** Exact address domains used by one verified final indexed read. */
type ReadDomain = {
  readonly load: Item;
  readonly index: StorageRange;
  readonly pointees?: readonly StorageRange[];
  readonly delivery?: {
    readonly call: Item;
    readonly bytes: readonly { readonly address: number; readonly store: Item }[];
  };
};

/** Block exit is an actual RTS; there are no tail transfers, hidden calls or side entries. */
function ordinaryLeaf(fn: Body, source: SemanticFunction): boolean {
  const block = sourceBlock(fn, source.blocks[0]!);
  return (
    fn.blocks.size === 1 &&
    block !== undefined &&
    fn.actual.origin === block.origin &&
    block.terminator.kind === "return" &&
    block.terminator.opcode === "rts" &&
    block.instructions.every(applicationInstruction)
  );
}

/** Match a named request only when the bound instruction accesses the exact byte directly. */
function directStorage(
  fn: Body,
  item: Item | undefined,
  opcode: string,
  id: string,
  input: FinalObserverInput,
  byte = 0,
): boolean {
  const home = fn.view.homes.get(id);
  return (
    home !== undefined &&
    storage(item, opcode, id, byte) &&
    direct(fn, item, opcode, home.address + byte, input)
  );
}

/** Resolve the exact borrowed object assigned at this layout's one call site. */
function rowDomain(
  input: FinalObserverInput,
  cycle: RawReadCycle,
  main: Body,
  leaf: Body,
): ReadDomain | null {
  if (!ordinaryLeaf(leaf, cycle.row) || cycle.rows.type.kind !== "array") return null;
  const view = leaf.view;
  const data = findNamedObjectBacking(
    { binding: cycle.rows.id, owner: null, type: cycle.rows.type },
    view.shared,
    view.homes,
  );
  const items = leaf.items;
  const load = items.at(-1);
  const origin = load?.source.observerOrigins?.find((entry) => entry.operation === cycle.rowRead);
  const column = cycle.row.parameters[1];
  const originHome = items[0]?.source.operand;
  if (
    data === null ||
    cycle.mask > data.range.end - data.range.start ||
    load?.instruction.opcode !== "lda" ||
    origin?.kind !== "typed" ||
    origin.byte !== 0 ||
    origin.length !== 1 ||
    originHome?.kind !== "storage" ||
    !directStorage(leaf, items[0], "lda", originHome.requestId, input) ||
    request(view, originHome.requestId, 2, cycle.row.id)?.declared.binding !== column?.id ||
    !immediate(items[1], "and", cycle.mask)
  )
    return null;
  if (load.instruction.mode === "absolute-y" && items.length === 4) {
    const address = operandAddress({
      cpu: input.checked.profile.cpu,
      instruction: load.instruction,
      pc: 0,
      labels: view.labels,
    });
    return address === data.range.start && items[2]?.source.opcode === "tay"
      ? { load, index: { start: 0, end: cycle.mask } }
      : null;
  }
  const pointer = load.source.operand;
  const [formal] = cycle.row.parameters;
  const parameter = [...view.requests.values()].find(({ binding }) => binding === formal!.id);
  const requestId = parameter?.id;
  const target = cycle.rows.placement?.at;
  const parameterHome = requestId === undefined ? null : request(view, requestId, 2, cycle.row.id);
  const pointerHome =
    pointer?.kind === "indirect-y" ? request(view, pointer.requestId, 2, cycle.row.id) : null;
  if (
    items.length !== 10 ||
    load.instruction.mode !== "indirect-indexed-y" ||
    pointer?.kind !== "indirect-y" ||
    (pointer.offset ?? 0) !== 0 ||
    pointerHome?.home.region !== "zero-page" ||
    requestId === undefined ||
    parameterHome === null ||
    pointerHome.home.address > 0xfe ||
    pointerHome.home.address === parameterHome.home.address + 1 ||
    target !== data.range.start ||
    items[2]?.source.opcode !== "clc" ||
    !directStorage(leaf, items[3], "adc", requestId, input) ||
    !directStorage(leaf, items[4], "sta", pointer.requestId, input) ||
    !directStorage(leaf, items[5], "lda", requestId, input, 1) ||
    !immediate(items[6], "adc", 0) ||
    !directStorage(leaf, items[7], "sta", pointer.requestId, input, 1) ||
    !immediate(items[8], "ldy", 0)
  )
    return null;
  const delivery = main.items.filter(
    (item) => storage(item, "sta", requestId) || storage(item, "sta", requestId, 1),
  );
  const call = main.items.find((item) => exactCall(item, cycle.rowCall, leaf));
  if (delivery.length !== 2 || call === undefined) return null;
  for (const [byte, item] of delivery.entries()) {
    const predecessor = main.items.find(
      ({ block, index }) => block === item.block && index + 1 === item.index,
    );
    const operand = predecessor?.source.operand;
    if (
      !directStorage(main, item, "sta", requestId, input, byte) ||
      item.block !== call.block ||
      item.index >= call.index ||
      predecessor?.source.opcode !== "lda" ||
      predecessor.source.mode !== "immediate" ||
      operand?.kind !== "label" ||
      operand.label !== bindingLabel("global", cycle.rows.id) ||
      (operand.offset ?? 0) !== 0 ||
      operand.addressByte !== (byte === 0 ? "low" : "high") ||
      operand.transform !== undefined ||
      operand.addressTransform !== undefined
    )
      return null;
  }
  return {
    load,
    index: { start: 0, end: 0 },
    pointees: [{ start: data.range.start, end: data.range.start + cycle.mask }],
    delivery: {
      call,
      bytes: delivery.map((store, byte) => ({ store, address: parameterHome.home.address + byte })),
    },
  };
}

/** Reject effective and incidental bus traffic that competes with either byte of the word. */
function competingAccess(
  input: FinalObserverInput,
  shared: Shared,
  labels: Body["view"]["labels"],
  cycle: RawReadCycle,
  trace: CallerTrace,
  row: ReadDomain,
): ResidualFailure | null {
  const cpu = input.checked.profile.cpu;
  const program = shared.layout.program;
  const reject = (source: SourceSpan | null) =>
    failure(
      "rejected",
      "A competing machine access overlaps the fixed raw read",
      source ?? cycle.operation.span,
    );
  for (const fn of [program.startup, ...program.functions]) {
    for (const block of fn.blocks) {
      if (block.origin === undefined) return reject(null);
      let pc = block.origin;
      for (const [index, instruction] of block.instructions.entries()) {
        const next = pc + instruction.cost.bytes;
        const stackOnly =
          fn === program.startup &&
          ["pha", "php", "pla", "plp"].includes(instruction.opcode) &&
          instruction.mode === "implied";
        if (instruction.opcode === "jsr" || stackOnly) {
          // The ABI's stack traffic is in page one, disjoint from the fixed raw word.
          if (wrappedRange(pc, next).some((range) => overlaps(range, cycle.range)))
            return reject(instruction.source);
        } else {
          const accesses = instructionAccessEnvelope({
            cpu,
            instruction,
            pc,
            labels,
            // A shared instruction object can execute at an unrelated index value.
            ...(block === row.load.block && index === row.load.index ? row : {}),
          });
          if (accesses === null) return reject(instruction.source);
          for (const access of accesses) {
            const inputRead =
              block === trace.loop && index < 2 && access.role === "data" && access.kind === "read";
            if (!inputRead && access.ranges.some((range) => overlaps(range, cycle.range)))
              return reject(instruction.source);

            if (access.kind !== "write" || access.role !== "data") continue;
            const delivery = row.delivery;
            if (
              block === delivery?.call.block &&
              index < delivery.call.index &&
              delivery.bytes.some(
                ({ store, address }) =>
                  index > store.index &&
                  access.ranges.some(({ start, end }) => start <= address && address <= end),
              )
            )
              return failure(
                "rejected",
                "The delivered borrowed address can be overwritten before its call",
                instruction.source,
              );
            const resultWrite = block === trace.loop && index === trace.result.index;
            if (
              !resultWrite &&
              access.ranges.some(
                ({ start, end }) => start <= trace.resultAddress && trace.resultAddress <= end,
              )
            )
              return failure(
                "rejected",
                "Fixed raw read cycle has an extra result store",
                instruction.source,
              );
            if (
              fn !== program.startup &&
              access.ranges.some(
                ({ start, end }) =>
                  start < 2 ||
                  (start <= 0x01ff && end >= 0x0100) ||
                  (start <= 0x0333 && end >= 0x0300) ||
                  end >= 0xd000,
              )
            )
              return failure(
                "rejected",
                "Fixed raw read cycle can change a platform route",
                instruction.source,
              );
          }
        }
        pc = next;
      }
      const edge = block.terminator;
      if (edge.kind !== "fallthrough" && edge.kind !== "unreachable") {
        if (edge.kind !== "jump" && edge.kind !== "return") return reject(null);
        if (
          wrappedRange(pc, pc + (edge.cost?.bytes ?? 1)).some((range) =>
            overlaps(range, cycle.range),
          )
        )
          return reject(null);
      }
    }
  }
  return null;
}

/**
 * Validate the actual executable cycle and its callees after the normal raw template and overlap
 * checks. The selected and original programs each supply their own physical instruction domains.
 * @param input Checked source and selected CPU opcode forms.
 * @param cycle Exact source operations to match in executing order.
 * @param shared One final layout and its independent storage certificate.
 * @param symbolic The actual unbound instructions used to build that same layout.
 * @returns Null when the layout closes the loop or the first failed obligation.
 * @example const failure = validateRawReadCycleLayout(input, cycle, shared, symbolic);
 */
export function validateRawReadCycleLayout(
  input: FinalObserverInput,
  cycle: RawReadCycle,
  shared: Shared,
  symbolic: MachineProgram,
): ResidualFailure | null {
  const program = shared.layout.program;
  const view = side(shared, symbolic.functions);
  const main = body(view, cycle.main.id, cycle.main);
  const row = body(view, cycle.row.id, cycle.row);
  const observed = body(view, cycle.observer.id, cycle.observer);
  const rejected = () =>
    failure(
      "rejected",
      "Fixed raw read has no exact returning machine cycle",
      cycle.operation.span,
    );
  if (
    main === null ||
    row === null ||
    observed === null ||
    program.functions.length !== 3 ||
    input.checked.program.semantic.initializerOrder.length !== 0 ||
    !ordinaryLeaf(observed, cycle.observer) ||
    observed.items.length !== 0
  )
    return rejected();
  const entry = program.startup.blocks[0];
  if (
    entry?.label !== "startup.entry" ||
    entry.origin !== input.checked.profile.packager.startupAddress ||
    entry.origin !== program.startup.origin ||
    entry.terminator.kind !== "fallthrough" ||
    entry.terminator.target !== main.actual.id ||
    entry.origin + entry.instructions.reduce((bytes, item) => bytes + item.cost.bytes, 0) !==
      main.actual.origin ||
    entry.instructions.some(({ opcode }) => INLINE_TRANSFERS.has(opcode))
  )
    return rejected();
  const trace = orderedCaller(input, cycle, main, row, observed);
  const domain = rowDomain(input, cycle, main, row);
  return trace === null || domain === null
    ? rejected()
    : competingAccess(input, shared, view.labels, cycle, trace, domain);
}

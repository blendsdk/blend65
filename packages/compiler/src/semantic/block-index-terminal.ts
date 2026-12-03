import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { StorageRange } from "../storage/storage-types.js";
import { CBM_PRG } from "../target/c64-kernal.js";
import { couldBeSpritePointer, vicFieldTransformOf } from "../target/vic-fetch.js";
import {
  FIXED_C64_CAPABILITIES,
  literalResolver,
  ordinalBoundResolver,
  placeMayEscapeRoot,
  placeUses,
  rawAccessFootprint,
  rawAddressBoundResolver,
  rawMayObserve,
} from "./aggregate-place-proof.js";
import type { ProgramWalk, ScannedBody } from "./block-index-program.js";
import { constantByteXor, throughConversions } from "./block-index-values.js";
import type { Definitions } from "./block-index-values.js";
import { operationValueUses } from "./lower-control.js";
import type {
  CallOperation,
  LoadOperation,
  MemoryWriteOperation,
  SemanticBlock,
  SemanticOperation,
  StoreOperation,
  TerminalRamWrite,
  ValueId,
} from "./operations.js";

/** Exact accesses whose extent is known from the local array and its borrow. */
type ContainedBorrowAccesses = ReadonlySet<LoadOperation | StoreOperation>;

/** Skip only a typed access recorded in the borrow proof. */
function isContainedBorrowAccess(
  operation: SemanticOperation,
  accesses: ContainedBorrowAccesses | undefined,
): boolean {
  return (
    (operation.kind === "load" || operation.kind === "store") && accesses?.has(operation) === true
  );
}

/** The capability whose second argument is a byte read by the VIC as a sprite pointer. */
export const SPRITE_POINTER_CAPABILITY = "c64.vic.setSpritePointer";

/** The eight pointer bytes in the selected C64 profiles' default screen matrix. */
const DEFAULT_POINTERS = { start: 0x07f8, end: 0x07ff };
const VIC_REGISTER_START = 0xd000;
const VIC_REGISTER_END = 0xd03f;
const VIC_RASTER_LINE = 0xd012;
const VIC_MEMORY_CONTROL = 0xd018;
const VIC_BORDER_COLOR = 0xd020;
const VIC_LAST_SPRITE_COLOR = 0xd02e;
/** Writes to these addresses can change which source object contains the pointer table. */
const VIC_SCREEN_MAPPING_WINDOWS = [
  { start: 0x00, end: 0x01 },
  { start: 0xdd00, end: 0xddff },
  ...Array.from({ length: 16 }, (_, mirror) => ({
    start: VIC_MEMORY_CONTROL + mirror * 0x40,
    end: VIC_MEMORY_CONTROL + mirror * 0x40,
  })),
];
/** Each 64-byte VIC register mirror contains the same palette registers. */
const VIC_PALETTE_WINDOWS = Array.from({ length: 16 }, (_, mirror) => ({
  start: VIC_BORDER_COLOR + mirror * 0x40,
  end: VIC_LAST_SPRITE_COLOR + mirror * 0x40,
}));
/** The ordinary allocator's inclusive CPU window for resident objects. */
const RESIDENT_RAM = { start: CBM_PRG.residentStart, end: CBM_PRG.residentEnd };
/**
 * Reads can recover a selector from RAM, a VIC register, or undriven bus bits.
 * The low raster counter returns the current scan line rather than the byte
 * written to the interrupt comparator, so ordinary frame waits are disjoint.
 */
const MODULE_SELECTOR_READBACK_WINDOWS = [
  RESIDENT_RAM,
  ...Array.from({ length: 16 }, (_, mirror) => {
    const offset = mirror * 0x40;
    return [
      { start: VIC_REGISTER_START + offset, end: VIC_RASTER_LINE + offset - 1 },
      { start: VIC_RASTER_LINE + offset + 1, end: VIC_REGISTER_END + offset },
    ];
  }).flat(),
  { start: 0xd800, end: 0xdbff }, // Color RAM drives only the low nibble.
  { start: 0xde00, end: 0xdfff }, // Expansion I/O may drive neither nibble.
];
/** A borrowed local byte can have a frame home in zero page. */
const LOCAL_SELECTOR_READBACK_WINDOWS = [
  ...MODULE_SELECTOR_READBACK_WINDOWS,
  { start: 0x02, end: 0xff },
];
/** A saved processor status can expose the selector's sign bit. */
const STACK_SELECTOR_READBACK_WINDOWS = [{ start: 0x0100, end: 0x01ff }];
/** Function homes and pointer tables, including the screen at address zero. */
const POSSIBLE_SELECTOR_RAM = [
  { start: 0x02, end: 0xff },
  { start: 0x03f8, end: 0x03ff },
  DEFAULT_POINTERS,
  RESIDENT_RAM,
];
const SELECTOR_READBACK_WINDOWS = [...POSSIBLE_SELECTOR_RAM, ...VIC_PALETTE_WINDOWS];

/**
 * A screen matrix is 1 KiB aligned in any VIC bank. Every possible pointer
 * byte is among the last eight bytes of one such matrix.
 */
function mayTouchSpritePointers({ start, end }: StorageRange): boolean {
  return end >= (start & 0xfc00) + 0x03f8;
}

/**
 * Prove that a computed write of a selector is ordinary CPU work. Its whole
 * access must stay in resident RAM away from pointer bytes, and source code
 * must not provide another route for the RAM value to reach a sprite pointer.
 * The raw write itself is still emitted with its original address and width.
 * Final addresses and any compiler-private overlaps remain the responsibility
 * of the selected-layout check.
 * @param containedBorrowAccesses Exact borrow accesses with proved extents.
 */
export function isBoundedCpuSelectorStore(
  write: MemoryWriteOperation,
  body: ScannedBody,
  walk: ProgramWalk,
  containedBorrowAccesses?: ContainedBorrowAccesses,
): boolean {
  if (walk.hasResidentAssets) return false;
  const literal = literalResolver(body.definitions);
  const ranges = rawAccessFootprint(
    write,
    body.definitions,
    literal,
    rawAddressBoundResolver(body.definitions, literal),
  );
  if (
    ranges === null ||
    ranges.some(
      (range) =>
        range.start < CBM_PRG.residentStart ||
        range.end > CBM_PRG.residentEnd ||
        mayTouchSpritePointers(range),
    ) ||
    walk.placedObjects.some(({ start, size }) => {
      const end = start + size - 1;
      return (
        mayTouchSpritePointers({ start, end }) ||
        ranges.some((range) => range.start <= end && range.end >= start)
      );
    })
  )
    return false;

  for (const scanned of walk.bodies) {
    const exact = literalResolver(scanned.definitions);
    const bound = rawAddressBoundResolver(scanned.definitions, exact);
    for (const { operations } of scanned.blocks) {
      for (const operation of operations) {
        if (operation === write) continue;
        if (
          operation.kind === "load-unit" ||
          (operation.kind === "platform" &&
            (operation.capability === SPRITE_POINTER_CAPABILITY ||
              vicFieldTransformOf(operation.capability) === "vic-screen-select" ||
              (operation.effect !== "pure" &&
                !FIXED_C64_CAPABILITIES.has(operation.capability)))) ||
          (!isContainedBorrowAccess(operation, containedBorrowAccesses) &&
            placeUses(operation).some((use) => placeMayEscapeRoot(use, bound)))
        )
          return false;
        if (operation.kind === "memory-write") {
          const other = rawAccessFootprint(operation, scanned.definitions, exact, bound);
          // A typed write inside a screen object can become a pointer store
          // when software selects that matrix. Its index is still in bounds.
          if (
            other === null ||
            other.some(
              (range) =>
                mayTouchSpritePointers(range) ||
                VIC_SCREEN_MAPPING_WINDOWS.some(
                  ({ start, end }) => range.start <= end && range.end >= start,
                ),
            )
          )
            return false;
        }
      }
    }
  }
  return true;
}

/** A branch or return consumes its operand without an operation in the block. */
function terminatorUsesValue({ terminator }: SemanticBlock, value: ValueId): boolean {
  return (
    (terminator.kind === "return" && terminator.value === value) ||
    (terminator.kind === "branch" && terminator.condition === value)
  );
}

/** Require one operation consuming the value directly; a return can hide further uses. */
export function onlyUse(value: ValueId, body: ScannedBody): SemanticOperation | undefined {
  let use: SemanticOperation | undefined;
  for (const block of body.blocks) {
    if (terminatorUsesValue(block, value)) return undefined;
    for (const operation of block.operations) {
      const count = operationValueUses(operation).filter((operand) => operand === value).length;
      if (count === 0) continue;
      if (count !== 1 || use !== undefined) return undefined;
      use = operation;
    }
  }
  return use;
}

/**
 * Detect reads that can expose a selector outside the typed byte flow. A
 * discarded stack read still executes; it cannot relay the byte when no
 * source operation saves the flags it produces.
 */
export function rawSelectorReadMayObserve(
  operation: SemanticOperation,
  literal: ReturnType<typeof literalResolver>,
  localStorage: boolean,
  body: ScannedBody,
  walk: ProgramWalk,
): boolean {
  if (operation.kind !== "memory-read") return false;
  const address = literal(operation.address);
  const windows = localStorage ? LOCAL_SELECTOR_READBACK_WINDOWS : MODULE_SELECTOR_READBACK_WINDOWS;
  if (rawMayObserve(address, operation.width, windows)) return true;
  if (!rawMayObserve(address, operation.width, STACK_SELECTOR_READBACK_WINDOWS)) return false;
  return (
    body.blocks.some(
      (block) =>
        terminatorUsesValue(block, operation.result) ||
        block.operations.some((use) => operationValueUses(use).includes(operation.result)),
    ) ||
    walk.bodies.some((scanned) =>
      scanned.blocks.some(({ operations }) =>
        operations.some((op) => op.kind === "cpu-control" && op.control === "asm_php"),
      ),
    )
  );
}

/**
 * Classify a typed byte load's sole consumer. Optional borrow accesses have
 * already been proved in bounds for every invocation.
 */
export function terminalSelectorLoad(
  load: LoadOperation,
  body: ScannedBody,
  walk: ProgramWalk,
  containedBorrowAccesses?: ContainedBorrowAccesses,
): "sprite" | "cpu" | undefined {
  const use = onlyUse(load.result, body);
  if (
    use?.kind === "memory-write" &&
    use.value === load.result &&
    isBoundedCpuSelectorStore(use, body, walk, containedBorrowAccesses)
  )
    return "cpu";
  return terminalSelectorUse(load.result, body, walk, "decimal", containedBorrowAccesses) ===
    "sprite"
    ? "sprite"
    : undefined;
}

/**
 * Classify the direct readers of an unaddressed automatic module byte. The
 * byte can be stored in an initializer or a different function, so inspect
 * all bodies. A raw read can name the slot before its home is known, or
 * recover the selector through the VIC. A typed read with an unproved
 * destination also keeps the fallback.
 */
export function moduleByteTerminalUse(
  root: string,
  walk: ProgramWalk,
): "sprite" | "cpu" | undefined {
  if (walk.hasResidentAssets || !walk.automaticRamObjects.has(root) || walk.addressTaken.has(root))
    return undefined;

  let destination: "sprite" | "cpu" | undefined;
  for (const body of walk.bodies) {
    const literal = literalResolver(body.definitions);
    for (const { operations } of body.blocks) {
      for (const operation of operations) {
        if (rawSelectorReadMayObserve(operation, literal, false, body, walk)) return undefined;
        if (operation.kind !== "load" || bindingIdentityKey(operation.place.root) !== root)
          continue;
        const terminal = terminalSelectorLoad(operation, body, walk);
        if (terminal === undefined) return undefined;
        if (terminal === "sprite" || destination === undefined) destination = terminal;
      }
    }
  }
  return destination;
}

/** Recognize a byte XOR here or a direct call that only returns a byte XOR of its copied argument. */
function byteXorStep(
  operation: SemanticOperation | undefined,
  body: ScannedBody,
  walk: ProgramWalk,
): { readonly input: ValueId; readonly mask: number; readonly result: ValueId } | undefined {
  if (operation?.kind === "binary") {
    const xor = constantByteXor(operation, body.definitions);
    return xor === null ? undefined : { ...xor, result: operation.result };
  }
  if (
    operation?.kind !== "call" ||
    operation.result === null ||
    operation.arguments.length !== 1 ||
    operation.type.kind !== "scalar" ||
    operation.type.name !== "byte"
  )
    return undefined;
  const callee = walk.bodiesByOwner.get(bindingIdentityKey(operation.callee));
  const block = callee?.blocks[0];
  const parameter = callee?.parameters[0];
  if (
    callee === undefined ||
    callee.blocks.length !== 1 ||
    block?.terminator.kind !== "return" ||
    block.terminator.value === null ||
    parameter === undefined ||
    parameter.borrowed
  )
    return undefined;
  const returned = callee.definitions.get(block.terminator.value);
  const xor = constantByteXor(returned, callee.definitions);
  if (xor === null) return undefined;
  const input = callee.definitions.get(xor.input);
  if (
    input?.kind !== "load" ||
    input.place.path.length !== 0 ||
    bindingIdentityKey(input.place.root) !== parameter.key ||
    block.operations.some(
      (item) =>
        item !== input && item !== returned && item.kind !== "constant" && item.kind !== "convert",
    )
  )
    return undefined;
  return { input: operation.arguments[0]!, mask: xor.mask, result: operation.result };
}

/** Value written to a possible pointer slot, or undefined for unrelated effects. */
function spritePublicationValue(
  operation: SemanticOperation,
  literal: ReturnType<typeof literalResolver>,
): ValueId | undefined {
  if (operation.kind === "platform" && operation.capability === SPRITE_POINTER_CAPABILITY) {
    return operation.arguments[1];
  }
  if (operation.kind !== "memory-write") return undefined;
  const address = literal(operation.address);
  if (address === undefined) return operation.value;
  const start = Number(BigInt.asUintN(16, address));
  return couldBeSpritePointer(start) || (operation.width === 2 && couldBeSpritePointer(start + 1))
    ? operation.value
    : undefined;
}

/**
 * Trace value dependencies without crossing unknown storage or call boundaries.
 * A pure XOR helper depends only on its argument. Unknown loads, calls and
 * control-flow choices count as possible routes when checking a pointer value.
 */
function spriteReadbackDependency(
  values: Iterable<ValueId>,
  body: ScannedBody,
  walk: ProgramWalk,
  literal: ReturnType<typeof literalResolver>,
  windows: readonly StorageRange[],
  includeOpaque = false,
): boolean {
  const inputs = new Set(values);
  // Set iteration visits new operands once, even through a cyclic merge.
  for (const input of inputs) {
    const operation = body.definitions.get(input);
    if (operation === undefined) {
      if (includeOpaque) return true;
      continue;
    }
    if (
      includeOpaque &&
      (operation.kind === "load" ||
        operation.kind === "indirect-call" ||
        operation.kind === "merge")
    )
      return true;
    if (operation.kind === "memory-read") {
      if (rawMayObserve(literal(operation.address), operation.width, windows)) return true;
    } else if (operation.kind === "call") {
      const xor = byteXorStep(operation, body, walk);
      if (xor !== undefined) inputs.add(xor.input);
      else if (includeOpaque) return true;
    } else {
      for (const operand of operationValueUses(operation)) inputs.add(operand);
    }
  }
  return false;
}

/**
 * Find raw reads that feed a publication or leave the directly traceable
 * expression. A discarded value or a palette write whose value is never read
 * back cannot republish a sprite pointer. The volatile operations still run.
 */
function hasPublishingSelectorRead(
  body: ScannedBody,
  walk: ProgramWalk,
  windows: readonly StorageRange[],
  paletteCanBeRead = false,
): boolean {
  const operations = body.blocks.flatMap(({ operations }) => operations);
  const literal = literalResolver(body.definitions);
  if (
    !operations.some(
      (operation) =>
        operation.kind === "memory-read" &&
        rawMayObserve(literal(operation.address), operation.width, windows),
    )
  )
    return false;
  const inputs = new Set<ValueId>();
  for (const operation of operations) {
    if (operation.kind === "memory-write") {
      const address = literal(operation.address);
      const start = address === undefined ? undefined : Number(BigInt.asUintN(16, address));
      if (
        paletteCanBeRead ||
        start === undefined ||
        start < VIC_BORDER_COLOR ||
        start + operation.width - 1 > VIC_LAST_SPRITE_COLOR
      )
        inputs.add(operation.value);
    } else if (operation.kind === "platform") {
      const value = spritePublicationValue(operation, literal);
      if (value !== undefined) inputs.add(value);
      if (
        paletteCanBeRead &&
        (operation.capability === "c64.vic.setBorderColor" ||
          operation.capability === "c64.vic.setSpriteColor")
      )
        for (const argument of operation.arguments) inputs.add(argument);
    } else if (
      operation.kind === "store" ||
      operation.kind === "aggregate" ||
      operation.kind === "indirect-call" ||
      (operation.kind === "call" && byteXorStep(operation, body, walk) === undefined)
    ) {
      for (const value of operationValueUses(operation)) inputs.add(value);
    }
  }
  for (const { terminator } of body.blocks) {
    if (terminator.kind === "branch") inputs.add(terminator.condition);
    if (terminator.kind === "return" && terminator.value !== null) inputs.add(terminator.value);
  }
  return spriteReadbackDependency(inputs, body, walk, literal, windows);
}

/** Keep the wider demand if a pointer value may recover the selector through RAM. */
function mayRepublishFromRam(walk: ProgramWalk): boolean {
  const paletteCanBeRead = walk.bodies.some((body) =>
    hasPublishingSelectorRead(body, walk, VIC_PALETTE_WINDOWS),
  );
  if (
    !walk.bodies.some((body) =>
      hasPublishingSelectorRead(body, walk, POSSIBLE_SELECTOR_RAM, paletteCanBeRead),
    )
  )
    return false;
  const windows = paletteCanBeRead ? SELECTOR_READBACK_WINDOWS : POSSIBLE_SELECTOR_RAM;
  for (const body of walk.bodies) {
    const literal = literalResolver(body.definitions);
    for (const { operations } of body.blocks) {
      for (const operation of operations) {
        const value = spritePublicationValue(operation, literal);
        if (
          value !== undefined &&
          spriteReadbackDependency([value], body, walk, literal, windows, true)
        )
          return true;
      }
    }
  }
  return false;
}

/**
 * Prove delivery of the restored byte and separately decide whether this route
 * may narrow the full-buffer fallback. Other effects can block the latter
 * without changing the byte that the known sprite store receives.
 * @returns The proved fetch with its fallback status, or undefined if the pair
 * cannot be traced to a typed sprite store.
 */
export function restoredXorSpriteUse(
  operation: SemanticOperation,
  value: ValueId,
  body: ScannedBody,
  walk: ProgramWalk,
): "sprite" | "terminal" | "possible-ram-publication" | undefined {
  const first = byteXorStep(operation, body, walk);
  if (first?.input !== value) return undefined;
  const second = byteXorStep(onlyUse(first.result, body), body, walk);
  if (second?.input !== first.result || second.mask !== first.mask) return undefined;
  const store = onlyUse(second.result, body);
  if (
    store?.kind !== "platform" ||
    store.capability !== SPRITE_POINTER_CAPABILITY ||
    store.arguments[1] !== second.result
  )
    return undefined;
  if (mayRepublishFromRam(walk)) return "possible-ram-publication";
  return terminalSelectorUse(second.result, body, walk, "xor") === "sprite" ? "terminal" : "sprite";
}

/**
 * An automatic object has no address yet, so a typed load, aggregate copy or
 * borrow may read the written byte by name. Merely computing a numeric address
 * (including the original selector) doesn't read the object.
 */
function mayReadAutomaticRam(operation: SemanticOperation, walk: ProgramWalk): boolean {
  if (operation.kind === "embedded-address")
    return operation.type.kind === "array" || operation.type.kind === "struct";
  if (
    operation.kind !== "load" &&
    !(
      operation.kind === "place-address" &&
      (operation.captureValue ||
        operation.type.kind === "array" ||
        operation.type.kind === "struct")
    )
  )
    return false;
  return (
    operation.place.asset !== undefined ||
    walk.automaticRamObjects.has(bindingIdentityKey(operation.place.root))
  );
}

/** A whole Boolean binding and whether the expression inverts it. */
interface BooleanLoad {
  readonly binding: string;
  readonly inverted: boolean;
}

/** Match only a direct copied Boolean or its logical negation. */
function booleanLoad(value: ValueId, definitions: Definitions): BooleanLoad | undefined {
  const definition = throughConversions(value, definitions);
  const inverted = definition?.kind === "unary" && definition.operator === "!";
  const load = inverted ? throughConversions(definition.operand, definitions) : definition;
  return load?.kind === "load" &&
    load.place.path.length === 0 &&
    load.type.kind === "scalar" &&
    load.type.name === "boolean"
    ? { binding: bindingIdentityKey(load.place.root), inverted }
    : undefined;
}

/**
 * Take literal Boolean inputs and at most one copied guard from the current
 * invocation. One forwarded binding gives a call site at most three states:
 * true, false, or unknown, regardless of the number of callers.
 */
export function terminalBooleanArguments(
  call: Pick<CallOperation, "arguments">,
  definitions: Definitions,
  known?: ReadonlyMap<string, boolean>,
): readonly (boolean | undefined)[] {
  const forwarded = call.arguments.map((value) => booleanLoad(value, definitions));
  const keys = new Set(forwarded.flatMap((load) => (load === undefined ? [] : [load.binding])));
  return call.arguments.map((value, index) => {
    const operation = throughConversions(value, definitions);
    if (operation?.kind === "constant" && typeof operation.value === "boolean")
      return operation.value;
    const load = forwarded[index];
    if (load === undefined || keys.size !== 1) return undefined;
    const input = known?.get(load.binding);
    return input === undefined ? undefined : input !== load.inverted;
  });
}

/** A consistent assignment and the CFG edges it selects in one invocation. */
export interface TerminalRamBranchChoice {
  /** Source conditions, keyed by their value within this body. */
  readonly branches: ReadonlyMap<ValueId, boolean>;
  /** Unchanged copied Boolean parameters available to a direct callee. */
  readonly parameters: ReadonlyMap<string, boolean>;
}

/**
 * Correlate every test of an unchanged Boolean parameter within one invocation.
 * A known actual selects one value. A single unknown parameter has exactly
 * two possible values; every test of it must agree within each alternative.
 * Unproved edges stay in the graph without discarding independent inputs.
 * A writer with any unproved branch keeps the existing visibility fallback.
 */
export function terminalRamBranches(
  blocks: readonly SemanticBlock[],
  definitions: Definitions,
  parameters: readonly string[],
  inputs: readonly (boolean | undefined)[],
): { readonly complete: boolean; readonly choices: readonly TerminalRamBranchChoice[] } {
  const takenWhenFalse = new Map<ValueId, boolean>();
  const takenWhenTrue = new Map<ValueId, boolean>();
  let unknownGuard: string | undefined;
  let complete = true;
  const changed = new Set(
    blocks.flatMap(({ operations }) =>
      operations
        .filter((operation) => operation.kind === "store" || operation.kind === "place-address")
        .map(({ place }) => bindingIdentityKey(place.root)),
    ),
  );
  const known = new Map<string, boolean>();
  for (const [index, parameter] of parameters.entries()) {
    const input = inputs[index];
    if (input !== undefined && !changed.has(parameter)) known.set(parameter, input);
  }
  for (const { terminator } of blocks) {
    if (terminator.kind !== "branch") continue;
    const { condition } = terminator;
    const definition = throughConversions(condition, definitions);
    if (definition?.kind === "constant" && typeof definition.value === "boolean") {
      takenWhenFalse.set(condition, definition.value);
      takenWhenTrue.set(condition, definition.value);
      continue;
    }
    const load = booleanLoad(condition, definitions);
    if (load === undefined || !parameters.includes(load.binding) || changed.has(load.binding)) {
      complete = false;
      continue;
    }
    const { binding, inverted } = load;
    const input = known.get(binding);
    if (input !== undefined) {
      const taken = input !== inverted;
      takenWhenFalse.set(condition, taken);
      takenWhenTrue.set(condition, taken);
    } else {
      if (unknownGuard !== undefined && unknownGuard !== binding) {
        complete = false;
        continue;
      }
      unknownGuard = binding;
      takenWhenFalse.set(condition, inverted);
      takenWhenTrue.set(condition, !inverted);
    }
  }
  return {
    complete,
    choices:
      unknownGuard === undefined
        ? [{ branches: takenWhenFalse, parameters: known }]
        : [
            { branches: takenWhenFalse, parameters: new Map([...known, [unknownGuard, false]]) },
            { branches: takenWhenTrue, parameters: new Map([...known, [unknownGuard, true]]) },
          ],
  };
}

/**
 * Allow a restored selector to end at a directly proved consumer.
 *
 * This is a closed screen/RAM check, not a way to follow a selector through
 * memory. Other effects must leave the default pointer table in place and no
 * raw or escaped place read may recover the stored byte. For ordinary RAM,
 * the program must also have no source path that can publish a sprite pointer.
 * The decimal RAM result still requires a final layout check against generated
 * storage. The XOR sprite proof also checks possible pointer readback separately.
 * An undefined result keeps the existing visibility fallback.
 * @param containedBorrowAccesses Exact borrow accesses with proved extents.
 */
export function terminalSelectorUse(
  value: ValueId,
  body: ScannedBody,
  walk: ProgramWalk,
  proof: "decimal" | "xor" = "decimal",
  containedBorrowAccesses?: ContainedBorrowAccesses,
): "sprite" | TerminalRamWrite | undefined {
  const use = onlyUse(value, body);
  const sprite =
    use?.kind === "platform" &&
    use.capability === SPRITE_POINTER_CAPABILITY &&
    use.arguments[1] === value;
  let destination = DEFAULT_POINTERS;
  let terminal: "sprite" | TerminalRamWrite = "sprite";
  if (!sprite) {
    if (use?.kind !== "memory-write" || use.width !== 1 || use.value !== value) return undefined;
    const literal = literalResolver(body.definitions)(use.address);
    if (literal === undefined) return undefined;
    const address = Number(BigInt.asUintN(16, literal));
    if (
      address < CBM_PRG.loadAddress ||
      address >= VIC_REGISTER_START ||
      couldBeSpritePointer(address)
    )
      return undefined;
    destination = { start: address, end: address };
    terminal = { write: use, address };
  }

  // An explicitly placed object can make the same bytes visible to a typed read
  // or write. The ordinary allocator leaves the default screen outside its RAM.
  if (
    walk.placedObjects.some(
      ({ start, size }) =>
        (start <= destination.end && start + size > destination.start) ||
        (start <= DEFAULT_POINTERS.end && start + size > DEFAULT_POINTERS.start),
    )
  ) {
    return undefined;
  }

  for (const scanned of walk.bodies) {
    const literal = literalResolver(scanned.definitions);
    const bound = ordinalBoundResolver(scanned.definitions, literal);
    for (const block of scanned.blocks) {
      for (const operation of block.operations) {
        if (operation === use) continue;
        if (operation.kind === "load-unit") return undefined;
        if (operation.kind === "platform") {
          // Even a pure screen-selector expression can select a different
          // pointer table for the typed store during lowering.
          if (vicFieldTransformOf(operation.capability) === "vic-screen-select") return undefined;
          // In the XOR sprite proof the typed border store has the same
          // disjoint effect as the raw VIC register write checked below.
          if (proof === "xor" && sprite && operation.capability === "c64.vic.setBorderColor")
            continue;
          if (
            operation.effect !== "pure" &&
            !(sprite && operation.capability === SPRITE_POINTER_CAPABILITY)
          )
            return undefined;
        }
        if (
          operation.kind === "memory-read" &&
          rawMayObserve(literal(operation.address), operation.width, [destination])
        ) {
          return undefined;
        }
        // The fixed BASIC stub and its machine entry cannot contain a declared
        // object. Other bytes may alias a typed read.
        if (
          !sprite &&
          destination.start > CBM_PRG.startupAddress &&
          mayReadAutomaticRam(operation, walk)
        )
          return undefined;
        if (operation.kind === "memory-write") {
          const exact = literal(operation.address);
          if (exact === undefined) return undefined;
          const start = Number(BigInt.asUintN(16, exact));
          const end = start + operation.width - 1;
          // Permit ordinary sprite/display register setup. A write elsewhere
          // could change CPU mapping, select a different VIC bank, or publish
          // a new pointer from the byte this proof would stop following.
          if (
            start < VIC_REGISTER_START ||
            end > VIC_REGISTER_END ||
            (start <= VIC_MEMORY_CONTROL && VIC_MEMORY_CONTROL <= end)
          ) {
            return undefined;
          }
        }
        if (
          !isContainedBorrowAccess(operation, containedBorrowAccesses) &&
          placeUses(operation).some((use) => placeMayEscapeRoot(use, bound))
        )
          return undefined;
      }
    }
  }
  return terminal;
}

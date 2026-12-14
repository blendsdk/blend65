import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type {
  MemoryWriteOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticOperation,
  SemanticPlace,
} from "../semantic/operations.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { SemanticGlobal } from "../semantic/operations.js";
import { canReceiveByteArgumentInA } from "./lower-call.js";
import type { BooleanMaskTest, MachineBlock } from "./machine-types.js";
import { typeBytes } from "./lower-state.js";
import {
  directVolatileByteRead,
  forwardableVolatileByteRead,
} from "../semantic/direct-byte-reads.js";
export { selectByteWindows } from "./byte-value-availability.js";

/**
 * Keep an already-zero A for a Boolean function's two constant return arms.
 * Every direct predecessor must reach the zero arm only after a fresh A/N/Z
 * producer tests Z=1. No aliases, unconditional entry, stale flags or other
 * instruction between the producer and branch qualify. The caller excludes
 * startup returns and non-Boolean ABIs before this storage-free selection.
 * The one arm then falls through to the shared RTS; existing layout orders it.
 */
export function selectZeroReturn(blocks: readonly MachineBlock[]): readonly MachineBlock[] {
  const returns = blocks.filter((block) => block.terminator.kind === "return");
  if (returns.length !== 2) return blocks;
  /** Identify only a single effect-free immediate load and an ordinary return. */
  const constantArm = (block: MachineBlock, value: number): boolean => {
    const instruction = block.instructions[0];
    return (
      block.instructions.length === 1 &&
      instruction?.opcode === "lda" &&
      instruction.mode === "immediate" &&
      instruction.operand?.kind === "immediate" &&
      instruction.operand.value === value &&
      instruction.memory.length === 0
    );
  };
  const zero = returns.find((block) => constantArm(block, 0));
  const one = returns.find((block) => constantArm(block, 1));
  if (zero === undefined || one === undefined || blocks[0]?.label === zero.label) return blocks;
  if (new Set(blocks.map(({ label }) => label)).size !== blocks.length) return blocks;
  let incoming = 0;
  for (const block of blocks) {
    // Labels used as instruction operands are not declared direct CFG entries.
    if (
      block.instructions.some(
        ({ operand }) => operand?.kind === "label" && operand.label === zero.label,
      )
    )
      return blocks;
    const edge = block.terminator;
    if (edge.kind === "jump" || edge.kind === "fallthrough") {
      if (edge.target === zero.label) return blocks;
      continue;
    }
    if (edge.kind === "long-branch") {
      if (edge.jump.target === zero.label || edge.fallthrough === zero.label) return blocks;
      continue;
    }
    if (edge.kind !== "branch") continue;
    const taken = edge.target === zero.label;
    const untaken = edge.fallthrough === zero.label;
    if (!taken && !untaken) continue;
    if (taken === untaken || (taken ? edge.opcode !== "beq" : edge.opcode !== "bne")) return blocks;
    const producer = block.instructions.at(-1);
    if (
      producer === undefined ||
      !["lda", "and", "ora", "eor"].includes(producer.opcode) ||
      !producer.defines.registers.includes("a") ||
      !producer.defines.flags.includes("n") ||
      !producer.defines.flags.includes("z")
    )
      return blocks;
    incoming += 1;
  }
  if (incoming === 0) return blocks;
  return Object.freeze(
    blocks.map((block) =>
      block === zero
        ? Object.freeze({ ...block, instructions: Object.freeze([]) })
        : block === one
          ? Object.freeze({
              ...block,
              terminator: Object.freeze({ kind: "fallthrough" as const, target: zero.label }),
            })
          : block,
    ),
  );
}

/**
 * Select adjacent byte loads, complement/bitwise results, captured hardware samples and BCD
 * values that can stay in registers until their only consumer.
 *
 * Constants and conversions of constants emit no machine instructions, so they do not
 * interrupt register ownership. Every other operation ends the forwarding window.
 */
export function selectRegisterForwarding(
  blocks: readonly SemanticBlock[],
  singleUseValues: ReadonlySet<string>,
  ordinalBounds: ReadonlyMap<SemanticOperation, ReadonlyMap<string, bigint>> = new Map(),
  functions: readonly SemanticFunction[] = [],
  noCode?: ReadonlySet<SemanticOperation>,
  addressValues?: ReadonlySet<string>,
  zeroExtensionValues?: ReadonlySet<string>,
  stackRetainedLocalKeys?: ReadonlySet<string>,
  materializedValues: ReadonlySet<string> = new Set(),
  globals: readonly SemanticGlobal[] = [],
): {
  /** Values whose sole adjacent consumer can use their still-live registers. */
  readonly forwardedRegisterValues: ReadonlySet<string>;
  /** Values whose newly established Z may serve an adjacent closed zero test. */
  readonly zeroFlagValues: ReadonlySet<string>;
  /** Values proved to hold exactly `0` or `1` from a `mask == 1` bit test. */
  readonly booleanValues: ReadonlySet<string>;
  /** Values proved Boolean from a single-bit mask, mapped to their normalization shift count. */
  readonly booleanShiftValues: ReadonlyMap<string, number>;
  /** Masked values materialized as a Boolean through an inline expert branch. */
  readonly booleanBranchValues: ReadonlySet<string>;
  /** Masked values whose `==`/`!=` comparison uses the general mask branch. */
  readonly booleanMaskTests: ReadonlyMap<string, BooleanMaskTest>;
  /** Nonwrapping additions consumed only by their next stride-one indexed access. */
  readonly byteOrdinalAdditions: ReadonlySet<string>;
  /** Proved `constant + byte index` addresses consumed only by their next raw read. */
  readonly ordinalRawReads: ReadonlyMap<string, { readonly base: number; readonly index: string }>;
  /** Proved `constant + byte index` addresses consumed only by their next raw write. */
  readonly ordinalRawWrites: ReadonlyMap<string, { readonly base: number; readonly index: string }>;
  /** Word decimal results constructed directly in their final fixed-address destination. */
  readonly directBcdWrites: ReadonlyMap<string, MemoryWriteOperation>;
  /** Static place addresses consumed directly by one raw read or write. */
  /** Fixed-address place results and the byte width of their sole raw consumer. */
  readonly staticRawAddresses: ReadonlyMap<string, 1 | 2>;
  /** Ordinary loads whose byte is already in A from an adjacent raw read of the same home. */
  readonly forwardedPlaceLoads: ReadonlyMap<string, string>;
  /**
   * A fixed element load which repeats the one before it, mapped to that earlier
   * read, where only a store of that same byte to a different object stands
   * between them. The repeat emits nothing and consumes the accumulator.
   */
  readonly repeatedFixedPlaceLoads: ReadonlyMap<string, string>;
  /** Aggregate element loads whose byte is already in A from an adjacent store. */
  readonly forwardedStoreLoads: ReadonlyMap<string, string>;
  /** Element loads whose byte is the last constant left in A by an aggregate. */
  readonly forwardedAggregateLoads: ReadonlyMap<string, string>;
  /** Second byte operands read into X to preserve the first operand in A. */
  readonly subtractRightInX: ReadonlySet<string>;
  /** First word-add operands whose high byte survives the second read in Y. */
  readonly wordAddLeftHighInY: ReadonlySet<string>;
  /** First word-subtract operands whose high byte survives the second read in Y. */
  readonly wordSubtractLeftHighInY: ReadonlySet<string>;
  /** Second word-subtract operands needing one low-byte staging home. */
  readonly wordSubtractRightLowStaged: ReadonlySet<string>;
} {
  const parameterRoots = new Set(
    functions.flatMap((fn) => fn.parameters.map((parameter) => bindingIdentityKey(parameter.id))),
  );
  const globalRoots = new Set(globals.map((global) => bindingIdentityKey(global.id)));
  const privateStoreRoot = (root: BindingId): boolean => {
    const key = bindingIdentityKey(root);
    return !globalRoots.has(key) && !parameterRoots.has(key);
  };
  const localDefinitions = new Map<string, SemanticOperation>();
  for (const block of blocks)
    for (const operation of block.operations) {
      const result = "result" in operation ? operation.result : null;
      if (result !== null && result !== undefined) localDefinitions.set(result, operation);
    }
  const constantValue = (value: string): bigint | null => {
    const operation = localDefinitions.get(value);
    if (operation?.kind === "constant" && typeof operation.value === "bigint")
      return operation.value;
    if (operation?.kind === "convert") return constantValue(operation.operand);
    return null;
  };
  const placeSignature = (place: SemanticPlace): string =>
    JSON.stringify([
      bindingIdentityKey(place.root),
      place.path.map((step) =>
        step.kind === "field"
          ? ["field", step.name]
          : ["index", constantValue(step.value)?.toString() ?? "*"],
      ),
    ]);
  const constantValues = new Set<string>();
  const literals = new Map<string, bigint>();
  const zeroValues = new Set<string>();
  const byteMasks = new Set<string>();
  const fixedReadsOutsideZeroPage = new Set<string>();
  for (const block of blocks) {
    for (const operation of block.operations) {
      if (operation.kind === "constant") {
        constantValues.add(operation.result);
        if (typeof operation.value === "bigint") literals.set(operation.result, operation.value);
        if (operation.value === 0n) zeroValues.add(operation.result);
        if (typeof operation.value === "bigint" && operation.value >= 0n && operation.value <= 255n)
          byteMasks.add(operation.result);
        if (typeof operation.value === "bigint" && (operation.value & 0xffffn) > 255n)
          fixedReadsOutsideZeroPage.add(operation.result);
      } else if (operation.kind === "convert" && constantValues.has(operation.operand)) {
        constantValues.add(operation.result);
        const literal = literals.get(operation.operand);
        if (literal !== undefined) {
          const bytes = typeBytes(operation.type);
          const width = bytes === 1 ? 0xffn : bytes === 2 ? 0xffffn : null;
          let converted = literal;
          if (width !== null) {
            if (operation.conversion === "truncate") converted = literal & 0xffn;
            else if (operation.conversion === "zero-extend") converted = literal & width;
            else if (operation.conversion === "sign-extend")
              converted =
                (literal & 0x80n) !== 0n ? (literal | (width ^ 0xffn)) & width : literal & width;
            else converted = literal & width;
          }
          literals.set(operation.result, converted);
        }
        if (zeroValues.has(operation.operand)) zeroValues.add(operation.result);
      }
    }
  }
  const hasNoMachineInstruction = (operation: SemanticBlock["operations"][number]): boolean =>
    noCode?.has(operation) === true ||
    operation.kind === "constant" ||
    (operation.kind === "convert" && constantValues.has(operation.result));
  // Constant expressions carry identities but emit nothing, so they do not break adjacency.
  const nextMachineOperationIndex = (block: SemanticBlock, index: number): number => {
    let next = index + 1;
    while (
      block.operations[next] !== undefined &&
      hasNoMachineInstruction(block.operations[next]!)
    ) {
      next += 1;
    }
    return next;
  };
  const nextMachineOperation = (
    block: SemanticBlock,
    index: number,
  ): SemanticBlock["operations"][number] | undefined =>
    block.operations[nextMachineOperationIndex(block, index)];
  /** Skip an address-only byte load: it emits no instruction before its ALU consumer. */
  const nextDataOperationIndex = (block: SemanticBlock, index: number): number => {
    let next = nextMachineOperationIndex(block, index);
    for (;;) {
      const candidate = block.operations[next];
      if (
        candidate === undefined ||
        !("result" in candidate) ||
        candidate.result === null ||
        !directByteLoad(block, candidate.result)
      )
        return next;
      next = nextMachineOperationIndex(block, next);
    }
  };
  /** Follow one code-free conversion to the value whose use-site bound was proved. */
  const convertedSource = (block: SemanticBlock, value: string): string => {
    const definition = block.operations.find(
      (operation) => operation.kind === "convert" && operation.result === value,
    );
    return definition?.kind === "convert" ? definition.operand : value;
  };
  /** An empty-path byte load is a direct ALU operand; it never loads A itself. */
  const directByteLoad = (block: SemanticBlock, value: string): boolean => {
    const definition = block.operations.find(
      (operation) => "result" in operation && operation.result === value,
    );
    return (
      definition?.kind === "load" &&
      definition.place.path.length === 0 &&
      typeBytes(definition.type) === 1
    );
  };
  /** A direct ALU byte load must also be single-use so no staging request can own it. */
  const directByteLoadOperand = (block: SemanticBlock, value: string): boolean =>
    directByteLoad(block, value) && singleUseValues.has(value);
  /**
   * Map a proved constant single-bit mask to its normalization shift count.
   *
   * `x & 2` is 0 or 2, so one right shift gives 0 or 1. Only masks 2 and 4
   * have a shift tail that does not exceed the best expert materialization in
   * both bytes and largest-path cycles.
   */
  const booleanMaskShift = (value: string | undefined): number | undefined => {
    const mask = value === undefined ? undefined : literals.get(value);
    return mask === 2n ? 1 : mask === 4n ? 2 : undefined;
  };
  /** Return a compile-time byte mask on either operand, or undefined for a wider/runtime mask. */
  const byteLiteral = (value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;
    const literal = literals.get(value);
    return literal !== undefined && literal >= 0n && literal <= 0xffn ? Number(literal) : undefined;
  };
  /** Return whether one value is a whole-word place load whose high byte is reloadable. */
  const addressableWordLoad = (block: SemanticBlock, value: string | undefined): boolean => {
    if (value === undefined) return false;
    const definition = block.operations.find(
      (operation) => "result" in operation && operation.result === value,
    );
    return (
      definition?.kind === "load" &&
      definition.place.path.length === 0 &&
      typeBytes(definition.type) === 2
    );
  };
  /**
   * A write index must survive value evaluation in its own home. Constants and
   * loads qualify; computed temporaries may be overlaid by the value temporary.
   */
  const stableWriteIndex = (block: SemanticBlock, value: string): boolean => {
    let current = value;
    for (let depth = 0; depth < 4; depth += 1) {
      const definition = block.operations.find(
        (operation) => "result" in operation && operation.result === current,
      );
      if (definition === undefined) return false;
      if (definition.kind === "constant" || definition.kind === "load") return true;
      if (definition.kind !== "convert") return false;
      current = definition.operand;
    }
    return false;
  };
  const forwardedRegisterValues = new Set<string>();
  const zeroFlagValues = new Set<string>();
  const booleanValues = new Set<string>();
  const booleanShiftValues = new Map<string, number>();
  const booleanBranchValues = new Set<string>();
  const booleanMaskTests = new Map<string, BooleanMaskTest>();
  const byteOrdinalAdditions = new Set<string>();
  const ordinalRawReads = new Map<string, { readonly base: number; readonly index: string }>();
  const ordinalRawWrites = new Map<string, { readonly base: number; readonly index: string }>();
  const directBcdWrites = new Map<string, MemoryWriteOperation>();
  const staticRawAddresses = new Map<string, 1 | 2>();
  const forwardedPlaceLoads = new Map<string, string>();
  const forwardedStoreLoads = new Map<string, string>();
  const forwardedAggregateLoads = new Map<string, string>();
  const repeatedFixedPlaceLoads = new Map<string, string>();
  const subtractRightInX = new Set<string>();
  const wordAddLeftHighInY = new Set<string>();
  const wordSubtractLeftHighInY = new Set<string>();
  const wordSubtractRightLowStaged = new Set<string>();
  for (const block of blocks) {
    for (let index = 0; index < block.operations.length; index += 1) {
      const producer = block.operations[index]!;
      // A whole object, or one of its fields or constant-index elements, has an
      // address fixed at link time when the root itself does. Lowering still
      // checks the root kind and the packed offset before using that address.
      if (
        producer.kind === "place-address" &&
        producer.place.path.every(
          (step) =>
            step.kind === "field" || (step.kind === "index" && constantValue(step.value) !== null),
        ) &&
        producer.place.rootType !== undefined &&
        singleUseValues.has(producer.result)
      ) {
        const consumer = block.operations
          .slice(index + 1)
          .find(
            (operation) =>
              (operation.kind === "memory-read" || operation.kind === "memory-write") &&
              operation.address === producer.result,
          );
        if (consumer?.kind === "memory-read" || consumer?.kind === "memory-write")
          staticRawAddresses.set(producer.result, consumer.width);
      }
      if (producer.kind === "place-address" && staticRawAddresses.has(producer.result)) {
        const readIndex = nextMachineOperationIndex(block, index);
        const read = block.operations[readIndex];
        if (
          producer.place.path.length === 0 &&
          read?.kind === "memory-read" &&
          read.address === producer.result &&
          read.width === 1 &&
          !singleUseValues.has(read.result) &&
          !materializedValues.has(read.result)
        ) {
          const loadIndex = nextMachineOperationIndex(block, readIndex);
          const load = block.operations[loadIndex];
          if (
            load?.kind === "load" &&
            load.place.path.length === 0 &&
            typeBytes(load.type) === 1 &&
            bindingIdentityKey(load.place.root) === bindingIdentityKey(producer.place.root) &&
            singleUseValues.has(load.result)
          ) {
            // The volatile raw read already holds the byte in A; the next ordinary
            // read of the same private home can consume that value without a reload.
            forwardedPlaceLoads.set(load.result, read.result);
          }
        }
      }
      if (
        producer.kind === "store" &&
        typeBytes(producer.type) === 1 &&
        producer.place.path.length > 0 &&
        producer.place.path.every(
          (step) =>
            step.kind === "field" || (step.kind === "index" && constantValue(step.value) !== null),
        ) &&
        privateStoreRoot(producer.place.root) &&
        constantValue(producer.value) !== null
      ) {
        const loadIndex = nextMachineOperationIndex(block, index);
        const load = block.operations[loadIndex];
        if (
          load?.kind === "load" &&
          typeBytes(load.type) === 1 &&
          singleUseValues.has(load.result) &&
          placeSignature(load.place) === placeSignature(producer.place)
        )
          forwardedStoreLoads.set(load.result, producer.value);
      }
      if (
        producer.kind === "load" &&
        typeBytes(producer.type) === 1 &&
        // A whole binding contributes no load of its own; its byte arrives at the
        // head of the consuming operation, and the repeat is removed there. Only
        // a fixed element emits its own load and so needs this route.
        producer.place.path.length > 0 &&
        producer.place.path.every(
          (step) =>
            step.kind === "field" || (step.kind === "index" && constantValue(step.value) !== null),
        )
      ) {
        const storeIndex = nextMachineOperationIndex(block, index);
        const store = block.operations[storeIndex];
        if (
          store?.kind === "store" &&
          typeBytes(store.type) === 1 &&
          // The store must write the very byte the earlier load produced, which
          // is what leaves that byte still in the accumulator; and it must write
          // a different object, since two different names are two different
          // objects while the same one would end the window.
          store.value === producer.result &&
          bindingIdentityKey(store.place.root) !== bindingIdentityKey(producer.place.root)
        ) {
          const repeatIndex = nextMachineOperationIndex(block, storeIndex);
          const repeat = block.operations[repeatIndex];
          if (
            repeat?.kind === "load" &&
            typeBytes(repeat.type) === 1 &&
            singleUseValues.has(repeat.result) &&
            placeSignature(repeat.place) === placeSignature(producer.place)
          )
            repeatedFixedPlaceLoads.set(repeat.result, producer.result);
        }
      }
      if (
        producer.kind === "aggregate" &&
        producer.destination?.kind === "place" &&
        producer.destination.place.path.length === 0 &&
        privateStoreRoot(producer.destination.place.root) &&
        producer.type.kind === "array" &&
        producer.fill === null &&
        producer.elements.length > 0
      ) {
        const last = producer.elements[producer.elements.length - 1];
        const lastIndex = BigInt(producer.elements.length - 1);
        let loadIndex = nextMachineOperationIndex(block, index);
        const wholeStore = block.operations[loadIndex];
        if (
          wholeStore?.kind === "store" &&
          wholeStore.value === producer.result &&
          bindingIdentityKey(wholeStore.place.root) ===
            bindingIdentityKey(producer.destination.place.root)
        )
          loadIndex = nextMachineOperationIndex(block, loadIndex);
        const load = block.operations[loadIndex];
        if (
          last !== undefined &&
          last.field === null &&
          constantValue(last.value) !== null &&
          load?.kind === "load" &&
          typeBytes(load.type) === 1 &&
          singleUseValues.has(load.result) &&
          bindingIdentityKey(load.place.root) ===
            bindingIdentityKey(producer.destination.place.root) &&
          load.place.path.length === 1 &&
          load.place.path[0]?.kind === "index" &&
          constantValue(load.place.path[0].value) === lastIndex
        )
          forwardedAggregateLoads.set(load.result, last.value);
      }
      if (
        producer.kind === "binary" &&
        (producer.operator === "<<" || producer.operator === ">>") &&
        typeBytes(producer.type) === 1 &&
        singleUseValues.has(producer.result)
      ) {
        const consumerIndex = nextMachineOperationIndex(block, index);
        let consumer: SemanticOperation | undefined = block.operations[consumerIndex];
        let delivered = producer.result;
        const count = literals.get(producer.right);
        const fixedCount = count !== undefined && count > 0n && count < 8n;
        // A sole-use byte cast emits nothing; only fixed stores avoid clobbering A.
        if (
          fixedCount &&
          consumer?.kind === "convert" &&
          consumer.operand === producer.result &&
          typeBytes(consumer.type) === 1 &&
          singleUseValues.has(consumer.result) &&
          (consumer.conversion === "identity" || consumer.conversion === "reinterpret")
        ) {
          delivered = consumer.result;
          consumer = nextMachineOperation(block, consumerIndex);
        }
        if (
          (consumer === undefined &&
            block.terminator.kind === "return" &&
            block.terminator.value === producer.result) ||
          (count === 1n &&
            consumer?.kind === "binary" &&
            consumer.operator === "|" &&
            consumer.left === delivered &&
            typeBytes(consumer.type) === 1 &&
            literals.get(consumer.right) === 1n) ||
          (fixedCount &&
            ((consumer?.kind === "memory-write" &&
              consumer.width === 1 &&
              consumer.value === delivered &&
              constantValues.has(consumer.address)) ||
              (consumer?.kind === "store" &&
                typeBytes(consumer.type) === 1 &&
                consumer.value === delivered &&
                consumer.place.path.length === 0)))
        ) {
          forwardedRegisterValues.add(producer.result);
          forwardedRegisterValues.add(delivered);
        }
      }
      if (
        producer.kind === "binary" &&
        producer.operator === "+" &&
        producer.type.kind === "scalar" &&
        producer.type.name === "word" &&
        singleUseValues.has(producer.result)
      ) {
        const consumer = nextMachineOperation(block, index);
        const addend = literals.get(producer.right);
        if (
          (consumer?.kind === "load" || consumer?.kind === "store") &&
          typeBytes(consumer.type) === 1 &&
          consumer.place.path.length === 1
        ) {
          const [component] = consumer.place.path;
          const maximum = ordinalBounds.get(consumer)?.get(producer.result);
          if (
            component?.kind === "index" &&
            component.value === producer.result &&
            addend !== undefined &&
            addend >= 0n &&
            addend <= 255n &&
            maximum !== undefined &&
            maximum >= 0n &&
            maximum < 256n
          ) {
            // This fact belongs to this exact immutable result/access pair.
            // No guard, read, write or call can intervene in the adjacency window.
            byteOrdinalAdditions.add(producer.result);
            forwardedRegisterValues.add(producer.result);
          }
        }
      }
      if (
        producer.kind === "binary" &&
        producer.operator === "+" &&
        producer.integer?.width === 16 &&
        producer.integer.signed === false &&
        singleUseValues.has(producer.result)
      ) {
        const consumer = nextMachineOperation(block, index);
        if (
          consumer?.kind === "memory-read" &&
          consumer.width === 1 &&
          consumer.address === producer.result
        ) {
          for (const [baseValue, indexValue] of [
            [producer.left, producer.right],
            [producer.right, producer.left],
          ] as const) {
            const base = literals.get(baseValue);
            const maximum = ordinalBounds.get(consumer)?.get(indexValue);
            if (
              base !== undefined &&
              base >= 0x0400n &&
              base <= 0xffffn &&
              maximum !== undefined &&
              maximum >= 0n &&
              maximum <= 255n &&
              base + maximum <= 0xcfffn
            ) {
              // Ordinary RAM only: the indexed form annotates its anchor byte
              // and must never stand in for an unproved device access.
              ordinalRawReads.set(producer.result, {
                base: Number(base),
                index: indexValue,
              });
              break;
            }
          }
        }
      }
      if (
        producer.kind === "binary" &&
        producer.operator === "+" &&
        producer.integer?.width === 16 &&
        producer.integer.signed === false &&
        singleUseValues.has(producer.result)
      ) {
        const consumerIndex = block.operations.findIndex(
          (operation, candidateIndex) =>
            candidateIndex > index &&
            operation.kind === "memory-write" &&
            operation.width === 1 &&
            operation.address === producer.result,
        );
        const consumer = block.operations[consumerIndex];
        const intervening = block.operations.slice(index + 1, consumerIndex);
        const writesMemory = intervening.some(
          (operation) =>
            operation.kind === "store" ||
            operation.kind === "memory-write" ||
            operation.kind === "call" ||
            operation.kind === "indirect-call" ||
            operation.kind === "platform" ||
            (operation.kind === "aggregate" &&
              operation.destination?.kind === "place" &&
              operation.destination.place.path.length > 0),
        );
        if (consumer?.kind === "memory-write" && !writesMemory) {
          for (const [baseValue, indexValue] of [
            [producer.left, producer.right],
            [producer.right, producer.left],
          ] as const) {
            if (!stableWriteIndex(block, indexValue)) continue;
            const base = literals.get(baseValue);
            const maximum =
              ordinalBounds.get(consumer)?.get(indexValue) ??
              ordinalBounds.get(consumer)?.get(convertedSource(block, indexValue));
            if (
              base !== undefined &&
              base >= 0x0400n &&
              base <= 0xffffn &&
              maximum !== undefined &&
              maximum >= 0n &&
              maximum <= 255n &&
              base + maximum <= 0xcfffn
            ) {
              // The interval proof is the same ordinary-RAM rule as the read
              // path. The value evaluation may intervene, but the index home is
              // immutable across it and the value must load into A after X.
              ordinalRawWrites.set(producer.result, {
                base: Number(base),
                index: indexValue,
              });
              break;
            }
          }
        }
      }
      const byteBitwise =
        producer.kind === "binary" &&
        ["&", "|", "^"].includes(producer.operator) &&
        typeBytes(producer.type) === 1;
      const byteComplement =
        producer.kind === "unary" && producer.operator === "~" && typeBytes(producer.type) === 1;
      if (
        ((producer.kind === "load" && typeBytes(producer.type) === 1) ||
          (producer.kind === "memory-read" && producer.width === 1) ||
          byteBitwise ||
          byteComplement) &&
        "result" in producer &&
        producer.result !== null &&
        singleUseValues.has(producer.result)
      ) {
        const consumerIndex = nextMachineOperationIndex(block, index);
        let consumer = nextMachineOperation(block, index);
        let delivered = producer.result;
        // A sole same-width OR1 cast keeps A; only its fixed store/return qualifies.
        if (
          producer.kind === "binary" &&
          producer.operator === "|" &&
          literals.get(producer.right) === 1n &&
          consumer?.kind === "convert" &&
          consumer.operand === producer.result &&
          typeBytes(consumer.type) === 1 &&
          singleUseValues.has(consumer.result) &&
          (consumer.conversion === "identity" || consumer.conversion === "reinterpret")
        ) {
          delivered = consumer.result;
          consumer = nextMachineOperation(block, consumerIndex);
        }
        if (
          (!byteComplement &&
            consumer?.kind === "unary" &&
            consumer.operator === "~" &&
            typeBytes(consumer.type) === 1 &&
            consumer.operand === producer.result) ||
          (consumer?.kind === "binary" &&
            ["&", "|", "^"].includes(consumer.operator) &&
            typeBytes(consumer.type) === 1 &&
            consumer.left === producer.result &&
            (constantValues.has(consumer.right) || addressValues?.has(consumer.right) === true)) ||
          ((byteBitwise || byteComplement) &&
            ((consumer?.kind === "memory-write" &&
              consumer.width === 1 &&
              consumer.value === delivered &&
              constantValues.has(consumer.address)) ||
              (consumer?.kind === "store" &&
                typeBytes(consumer.type) === 1 &&
                consumer.value === delivered &&
                consumer.place.path.length === 0) ||
              (consumer === undefined &&
                block.terminator.kind === "return" &&
                block.terminator.value === delivered)))
        ) {
          // These consumers need only the current byte in A. They perform no address
          // setup or additional operand load before using it. Other operations, wider
          // values and additional uses retain their existing stable homes; forwarding
          // A here does not grant a comparison ownership of the producer's flags.
          forwardedRegisterValues.add(producer.result);
          forwardedRegisterValues.add(delivered);
        }
      }
      // A sole platform byte read can stay in A for an adjacent constant-mask
      // bitwise operation. The ALU instruction consumes A directly and a constant
      // operand needs no load, so only the private retention pair disappears. The
      // read itself, its order and its volatile effect are unchanged.
      if (
        producer.kind === "platform" &&
        producer.result !== null &&
        typeBytes(producer.type) === 1 &&
        singleUseValues.has(producer.result)
      ) {
        const consumer = block.operations[nextDataOperationIndex(block, index)];
        if (
          (consumer?.kind === "binary" &&
            ["&", "|", "^"].includes(consumer.operator) &&
            typeBytes(consumer.type) === 1 &&
            ((consumer.left === producer.result &&
              (constantValues.has(consumer.right) ||
                directByteLoadOperand(block, consumer.right))) ||
              (consumer.right === producer.result &&
                (constantValues.has(consumer.left) ||
                  directByteLoadOperand(block, consumer.left))))) ||
          (consumer?.kind === "convert" &&
            consumer.conversion === "zero-extend" &&
            consumer.operand === producer.result &&
            zeroExtensionValues?.has(consumer.result) === true)
        ) {
          forwardedRegisterValues.add(producer.result);
        }
      }
      if (
        ((producer.kind === "memory-read" &&
          producer.width === 1 &&
          constantValues.has(producer.address)) ||
          (producer.kind === "load" && typeBytes(producer.type) === 1) ||
          (producer.kind === "binary" &&
            (typeBytes(producer.type) === 1 ||
              (typeBytes(producer.type) === 2 &&
                (byteLiteral(producer.left) !== undefined ||
                  byteLiteral(producer.right) !== undefined))) &&
            ["&", "|", "^"].includes(producer.operator)) ||
          (producer.kind === "platform" &&
            producer.result !== null &&
            typeBytes(producer.type) === 1 &&
            directVolatileByteRead(producer.capability))) &&
        "result" in producer &&
        producer.result !== null &&
        singleUseValues.has(producer.result)
      ) {
        const consumerIndex = nextMachineOperationIndex(block, index);
        const consumer = block.operations[consumerIndex];
        if (
          consumer?.kind === "binary" &&
          ["==", "!="].includes(consumer.operator) &&
          consumer.left === producer.result &&
          zeroValues.has(consumer.right) &&
          nextMachineOperation(block, consumerIndex) === undefined &&
          block.terminator.kind === "branch" &&
          block.terminator.condition === consumer.result
        ) {
          // This consumer needs both A and the producer's freshly established Z.
          // A-only forwarding to a store does not grant this flag ownership.
          forwardedRegisterValues.add(producer.result);
          zeroFlagValues.add(producer.result);
        }
      }
      // A sole `binary & constant one` result is exactly 0 or 1. When its only
      // consumer is a zero test and that test's value has one A consumer, the
      // comparison is the identity (or one EOR #1 for `== 0`).
      if (
        producer.kind === "binary" &&
        producer.operator === "&" &&
        producer.result !== null &&
        singleUseValues.has(producer.result) &&
        (typeBytes(producer.type) === 1 ||
          (typeBytes(producer.type) === 2 &&
            (byteLiteral(producer.left) === 1 || byteLiteral(producer.right) === 1))) &&
        (literals.get(producer.left) === 1n || literals.get(producer.right) === 1n)
      ) {
        const consumerIndex = nextMachineOperationIndex(block, index);
        const consumer = block.operations[consumerIndex];
        if (
          consumer?.kind === "binary" &&
          ["==", "!="].includes(consumer.operator) &&
          consumer.left === producer.result &&
          zeroValues.has(consumer.right) &&
          singleUseValues.has(consumer.result)
        ) {
          const followingIndex = nextMachineOperationIndex(block, consumerIndex);
          const following = block.operations[followingIndex];
          const takesA =
            (following?.kind === "store" &&
              typeBytes(following.type) === 1 &&
              following.value === consumer.result &&
              following.place.path.length === 0) ||
            (following?.kind === "memory-write" &&
              following.width === 1 &&
              following.value === consumer.result &&
              constantValues.has(following.address)) ||
            (following === undefined &&
              block.terminator.kind === "return" &&
              block.terminator.value === consumer.result);
          if (
            takesA ||
            (block.terminator.kind === "branch" && block.terminator.condition === consumer.result)
          ) {
            booleanValues.add(producer.result);
            forwardedRegisterValues.add(producer.result);
            if (takesA) forwardedRegisterValues.add(consumer.result);
          }
        }
      }
      // A sole `binary &` result with a single-bit constant mask of 2 or 4 is
      // exactly 0 or the mask. One shift per bit position normalizes it to 0/1
      // without a branch. Only a materialized value is selected; a branch
      // condition already consumes the AND result's Z directly.
      if (
        producer.kind === "binary" &&
        producer.operator === "&" &&
        (typeBytes(producer.type) === 1 ||
          (typeBytes(producer.type) === 2 &&
            (byteLiteral(producer.left) !== undefined ||
              byteLiteral(producer.right) !== undefined))) &&
        producer.result !== null &&
        singleUseValues.has(producer.result)
      ) {
        const shift = booleanMaskShift(producer.left) ?? booleanMaskShift(producer.right);
        if (shift !== undefined) {
          const consumerIndex = nextMachineOperationIndex(block, index);
          const consumer = block.operations[consumerIndex];
          if (
            consumer?.kind === "binary" &&
            ["==", "!="].includes(consumer.operator) &&
            ((consumer.left === producer.result && zeroValues.has(consumer.right)) ||
              (consumer.right === producer.result && zeroValues.has(consumer.left))) &&
            singleUseValues.has(consumer.result)
          ) {
            const following = block.operations[nextMachineOperationIndex(block, consumerIndex)];
            const takesA =
              (following?.kind === "store" &&
                typeBytes(following.type) === 1 &&
                following.value === consumer.result &&
                following.place.path.length === 0) ||
              (following?.kind === "memory-write" &&
                following.width === 1 &&
                following.value === consumer.result &&
                constantValues.has(following.address)) ||
              (following === undefined &&
                block.terminator.kind === "return" &&
                block.terminator.value === consumer.result);
            if (takesA) {
              booleanShiftValues.set(producer.result, shift);
              forwardedRegisterValues.add(producer.result);
              forwardedRegisterValues.add(consumer.result);
            }
          }
        }
      }
      // A stack-retained NMI local is loaded into A immediately before its
      // zero test. The load owns Z, so the same expert branch materializes the
      // Boolean without a scratch comparison.
      if (
        producer.kind === "load" &&
        producer.place.path.length === 0 &&
        producer.result !== null &&
        singleUseValues.has(producer.result) &&
        stackRetainedLocalKeys?.has(bindingIdentityKey(producer.place.root)) === true
      ) {
        const consumerIndex = nextMachineOperationIndex(block, index);
        const consumer = block.operations[consumerIndex];
        if (
          consumer?.kind === "binary" &&
          ["==", "!="].includes(consumer.operator) &&
          ((consumer.left === producer.result && zeroValues.has(consumer.right)) ||
            (consumer.right === producer.result && zeroValues.has(consumer.left))) &&
          singleUseValues.has(consumer.result)
        ) {
          const following = block.operations[nextMachineOperationIndex(block, consumerIndex)];
          const takesA =
            (following?.kind === "store" &&
              typeBytes(following.type) === 1 &&
              following.value === consumer.result &&
              following.place.path.length === 0) ||
            (following?.kind === "memory-write" &&
              following.width === 1 &&
              following.value === consumer.result &&
              constantValues.has(following.address)) ||
            (following === undefined &&
              block.terminator.kind === "return" &&
              block.terminator.value === consumer.result);
          if (takesA) {
            booleanBranchValues.add(producer.result);
            forwardedRegisterValues.add(producer.result);
            forwardedRegisterValues.add(consumer.result);
          }
        }
      }
      // A materialized comparison leaves its Boolean in A. When its sole
      // consumer is the adjacent byte store or return, no semantic home is
      // needed; the store consumes the flags-derived value directly.
      if (
        producer.kind === "binary" &&
        ["==", "!=", "<", "<=", ">", ">="].includes(producer.operator) &&
        typeBytes(producer.type) === 1 &&
        producer.result !== null &&
        singleUseValues.has(producer.result)
      ) {
        const consumer = block.operations[nextMachineOperationIndex(block, index)];
        if (
          (consumer?.kind === "store" &&
            typeBytes(consumer.type) === 1 &&
            consumer.value === producer.result &&
            consumer.place.path.length === 0) ||
          (consumer?.kind === "memory-write" &&
            consumer.width === 1 &&
            consumer.value === producer.result &&
            constantValues.has(consumer.address)) ||
          (consumer === undefined &&
            block.terminator.kind === "return" &&
            block.terminator.value === producer.result)
        )
          forwardedRegisterValues.add(producer.result);
      }
      // A sole `binary &` result with any other mask is not shift-normalizable.
      // When its only consumer is a materialized zero test with one A consumer,
      // the expert branch (`BEQ; LDA #1`) materializes the Boolean with no home.
      // A byte-masked word result is zero-extended, so its low byte is the whole
      // zero test. Only a materialized value is selected; a branch condition
      // already consumes the AND result's Z directly.
      if (
        producer.kind === "binary" &&
        producer.operator === "&" &&
        producer.result !== null &&
        singleUseValues.has(producer.result) &&
        (typeBytes(producer.type) === 1 ||
          (typeBytes(producer.type) === 2 &&
            (byteLiteral(producer.left) !== undefined ||
              byteLiteral(producer.right) !== undefined)))
      ) {
        const constantMask = byteLiteral(producer.left) ?? byteLiteral(producer.right);
        const addressableMask =
          constantMask === undefined &&
          typeBytes(producer.type) === 1 &&
          ((producer.left !== undefined &&
            forwardedRegisterValues.has(producer.left) &&
            directByteLoadOperand(block, producer.right)) ||
            (producer.right !== undefined &&
              forwardedRegisterValues.has(producer.right) &&
              directByteLoadOperand(block, producer.left)));
        const selectable =
          (constantMask !== undefined &&
            constantMask !== 0 &&
            constantMask !== 1 &&
            constantMask !== 2 &&
            constantMask !== 4) ||
          addressableMask;
        if (selectable) {
          const consumerIndex = nextMachineOperationIndex(block, index);
          const consumer = block.operations[consumerIndex];
          if (
            consumer?.kind === "binary" &&
            ["==", "!="].includes(consumer.operator) &&
            ((consumer.left === producer.result && zeroValues.has(consumer.right)) ||
              (consumer.right === producer.result && zeroValues.has(consumer.left))) &&
            singleUseValues.has(consumer.result)
          ) {
            const following = block.operations[nextMachineOperationIndex(block, consumerIndex)];
            const takesA =
              (following?.kind === "store" &&
                typeBytes(following.type) === 1 &&
                following.value === consumer.result &&
                following.place.path.length === 0) ||
              (following?.kind === "memory-write" &&
                following.width === 1 &&
                following.value === consumer.result &&
                constantValues.has(following.address)) ||
              (following === undefined &&
                block.terminator.kind === "return" &&
                block.terminator.value === consumer.result);
            if (takesA) {
              booleanBranchValues.add(producer.result);
              forwardedRegisterValues.add(producer.result);
              forwardedRegisterValues.add(consumer.result);
            }
          }
        }
      }
      // A masked byte compared with a nonzero byte constant needs a general
      // materialized comparison. A single-bit mask equal to the constant is the
      // inverted zero test; every other constant uses CMP #C before the same
      // expert branch. The masked value and comparison result stay in A.
      if (
        producer.kind === "binary" &&
        producer.operator === "&" &&
        producer.result !== null &&
        singleUseValues.has(producer.result) &&
        (typeBytes(producer.type) === 1 ||
          (typeBytes(producer.type) === 2 &&
            (byteLiteral(producer.left) !== undefined ||
              byteLiteral(producer.right) !== undefined)))
      ) {
        const constantMask = byteLiteral(producer.left) ?? byteLiteral(producer.right);
        const runtimeMask =
          constantMask === undefined &&
          typeBytes(producer.type) === 1 &&
          ((producer.left !== undefined &&
            forwardedRegisterValues.has(producer.left) &&
            directByteLoadOperand(block, producer.right)) ||
            (producer.right !== undefined &&
              forwardedRegisterValues.has(producer.right) &&
              directByteLoadOperand(block, producer.left)));
        if ((constantMask !== undefined && constantMask !== 0) || runtimeMask) {
          const consumerIndex = nextMachineOperationIndex(block, index);
          const consumer = block.operations[consumerIndex];
          if (consumer?.kind === "binary" && ["==", "!="].includes(consumer.operator)) {
            const maskedOnLeft = consumer.left === producer.result;
            const other = maskedOnLeft
              ? consumer.right
              : consumer.right === producer.result
                ? consumer.left
                : undefined;
            const constant = other === undefined ? undefined : literals.get(other);
            const following = block.operations[nextMachineOperationIndex(block, consumerIndex)];
            const takesA =
              (following?.kind === "store" &&
                typeBytes(following.type) === 1 &&
                following.value === consumer.result &&
                following.place.path.length === 0) ||
              (following?.kind === "memory-write" &&
                following.width === 1 &&
                following.value === consumer.result &&
                constantValues.has(following.address)) ||
              (following === undefined &&
                block.terminator.kind === "return" &&
                block.terminator.value === consumer.result);
            if (
              constant !== undefined &&
              constant > 0n &&
              constant <= 0xffn &&
              takesA &&
              singleUseValues.has(consumer.result)
            ) {
              booleanMaskTests.set(
                producer.result,
                Object.freeze({
                  form: "byte" as const,
                  constant: Number(constant),
                  mask: constantMask ?? null,
                }),
              );
              forwardedRegisterValues.add(producer.result);
              forwardedRegisterValues.add(consumer.result);
            }
          }
        }
      }
      // A word mask whose high byte can be nonzero needs both masked bytes and
      // a join, not a temporary. The low masked byte stays in A; the addressable
      // operand's high byte is tested only when the low byte is zero. The join
      // serves the zero constant and a single-bit mask equal to the constant.
      if (
        producer.kind === "binary" &&
        producer.operator === "&" &&
        typeBytes(producer.type) === 2 &&
        producer.result !== null &&
        singleUseValues.has(producer.result)
      ) {
        const leftMask = literals.get(producer.left);
        const rightMask = literals.get(producer.right);
        const maskValue = leftMask !== undefined ? leftMask : rightMask;
        const operandId =
          leftMask !== undefined
            ? producer.right
            : rightMask !== undefined
              ? producer.left
              : undefined;
        const highMaskBits = maskValue === undefined ? 0n : (maskValue >> 8n) & 0xffn;
        const validMask =
          maskValue !== undefined && maskValue > 0n && maskValue < 0x10000n && highMaskBits !== 0n;
        if (validMask && addressableWordLoad(block, operandId)) {
          const consumerIndex = nextMachineOperationIndex(block, index);
          const consumer = block.operations[consumerIndex];
          if (consumer?.kind === "binary" && ["==", "!="].includes(consumer.operator)) {
            const maskedOnLeft = consumer.left === producer.result;
            const other = maskedOnLeft
              ? consumer.right
              : consumer.right === producer.result
                ? consumer.left
                : undefined;
            const constant = other === undefined ? undefined : literals.get(other);
            const mask = Number(maskValue);
            const usableConstant = constant !== undefined && constant >= 0n && constant <= 0xffffn;
            const following = block.operations[nextMachineOperationIndex(block, consumerIndex)];
            const takesA =
              (following?.kind === "store" &&
                typeBytes(following.type) === 1 &&
                following.value === consumer.result &&
                following.place.path.length === 0) ||
              (following?.kind === "memory-write" &&
                following.width === 1 &&
                following.value === consumer.result &&
                constantValues.has(following.address)) ||
              (following === undefined &&
                block.terminator.kind === "return" &&
                block.terminator.value === consumer.result);
            const lowBits = mask & 0xff;
            const highBits = (mask >> 8) & 0xff;
            const oneBit = (value: number): boolean => value > 0 && (value & (value - 1)) === 0;
            const highOnly = lowBits === 0;
            const aligned =
              oneBit(lowBits) && oneBit(highBits) && (constant === 0n || constant === maskValue);
            const selected = usableConstant && (!highOnly || (constant! & 0xffn) === 0n);
            if (selected && takesA && singleUseValues.has(consumer.result)) {
              booleanMaskTests.set(
                producer.result,
                Object.freeze({
                  form: highOnly
                    ? ("word-high" as const)
                    : aligned
                      ? ("word-align" as const)
                      : ("word" as const),
                  constant: Number(constant),
                  mask,
                  highMask: (mask >> 8) & 0xff,
                }),
              );
              forwardedRegisterValues.add(producer.result);
              forwardedRegisterValues.add(consumer.result);
            }
          }
        }
      }
      if (
        producer.kind === "binary" &&
        producer.operator === "&" &&
        (typeBytes(producer.type) === 2 ||
          (producer.type.kind === "scalar" && producer.type.name === "byte")) &&
        singleUseValues.has(producer.result) &&
        (byteMasks.has(producer.left) || byteMasks.has(producer.right))
      ) {
        const consumerIndex = nextMachineOperationIndex(block, index);
        const consumer = block.operations[consumerIndex];
        /** Only the sole stride-one selection can consume this still-live ordinal. */
        const selectsOrdinal = (operation: typeof consumer): boolean => {
          if (operation?.kind !== "load" && operation?.kind !== "store") return false;
          const [component] = operation.place.path;
          return (
            typeBytes(operation.type) === 1 &&
            operation.place.path.length === 1 &&
            component?.kind === "index" &&
            component.value === producer.result
          );
        };
        /** Match the exact consumer/count pair whose complete count fits the byte loop. */
        const selectsBoundedShift = (
          operation: SemanticOperation | undefined,
          count: string,
        ): boolean => {
          const maximum =
            operation === undefined ? undefined : ordinalBounds.get(operation)?.get(count);
          return (
            operation?.kind === "binary" &&
            (operation.operator === "<<" || operation.operator === ">>") &&
            typeBytes(operation.type) === 1 &&
            operation.right === count &&
            maximum !== undefined &&
            maximum >= 0n &&
            maximum < 8n
          );
        };
        const selectsConvertedShift =
          producer.type.kind === "scalar" &&
          producer.type.name === "word" &&
          consumer?.kind === "convert" &&
          consumer.conversion === "truncate" &&
          consumer.operand === producer.result &&
          consumer.type.kind === "scalar" &&
          consumer.type.name === "byte" &&
          singleUseValues.has(consumer.result) &&
          selectsBoundedShift(nextMachineOperation(block, consumerIndex), consumer.result);
        if (
          selectsOrdinal(consumer) ||
          selectsBoundedShift(consumer, producer.result) ||
          selectsConvertedShift
        ) {
          // The mask leaves its low byte in A. The sole adjacent shift takes
          // that byte into X before loading its left operand; no count home
          // or separate register-availability model is needed. A single unsigned
          // word-to-byte truncation of this byte mask also preserves A exactly;
          // its sole bounded shift must be the next emitted consumer.
          forwardedRegisterValues.add(producer.result);
        } else if (
          consumer?.kind === "memory-read" &&
          consumer.width === 1 &&
          fixedReadsOutsideZeroPage.has(consumer.address) &&
          singleUseValues.has(consumer.result)
        ) {
          const store = nextMachineOperation(block, block.operations.indexOf(consumer));
          if (store?.kind === "store" && store.value === consumer.result && selectsOrdinal(store)) {
            // Its one fixed read can follow private pointer setup at the store,
            // after the retention owner proves that setup cannot touch its address.
            forwardedRegisterValues.add(producer.result);
            forwardedRegisterValues.add(consumer.result);
          }
        }
      }
      if (
        (producer.kind !== "load" &&
          producer.kind !== "memory-read" &&
          producer.kind !== "bcd" &&
          (producer.kind !== "call" || typeBytes(producer.type) !== 1) &&
          (producer.kind !== "platform" || !forwardableVolatileByteRead(producer.capability))) ||
        producer.result === null ||
        !singleUseValues.has(producer.result)
      ) {
        continue;
      }
      let consumerIndex = index + 1;
      while (
        block.operations[consumerIndex] !== undefined &&
        hasNoMachineInstruction(block.operations[consumerIndex]!)
      ) {
        consumerIndex += 1;
      }
      const consumer = block.operations[consumerIndex];
      const following = nextMachineOperation(block, consumerIndex);
      let byteCall: SemanticOperation | undefined = consumer;
      let byteArgument = producer.result;
      if (
        typeBytes(producer.type) === 1 &&
        byteCall?.kind === "convert" &&
        byteCall.operand === producer.result &&
        typeBytes(byteCall.type) === 1 &&
        singleUseValues.has(byteCall.result) &&
        (byteCall.conversion === "identity" || byteCall.conversion === "reinterpret")
      ) {
        byteArgument = byteCall.result;
        byteCall = following;
      }
      if (
        typeBytes(producer.type) === 1 &&
        byteCall?.kind === "call" &&
        canReceiveByteArgumentInA(byteCall, byteArgument, functions)
      ) {
        // The existing one-byte parameter store consumes A before any call setup.
        // No new register ABI or callee-preservation assumption is made.
        forwardedRegisterValues.add(producer.result);
        forwardedRegisterValues.add(byteArgument);
      }
      let precedingIndex = index - 1;
      while (
        block.operations[precedingIndex] !== undefined &&
        hasNoMachineInstruction(block.operations[precedingIndex]!)
      ) {
        precedingIndex -= 1;
      }
      const preceding = block.operations[precedingIndex];
      if (
        producer.kind === "call" &&
        producer.type.kind === "scalar" &&
        producer.type.name === "boolean" &&
        consumer?.kind === "unary" &&
        consumer.operator === "!" &&
        consumer.operand === producer.result &&
        consumer.type.kind === "scalar" &&
        consumer.type.name === "boolean" &&
        block.operations.at(-1) === consumer &&
        block.terminator.kind === "branch" &&
        block.terminator.condition === consumer.result
      ) {
        // The sole adjacent Boolean negation can test returned A directly.
        // This grants value availability only, never ownership of callee flags.
        forwardedRegisterValues.add(producer.result);
      }
      if (
        (producer.kind === "load" || (producer.kind === "memory-read" && producer.width === 1)) &&
        typeBytes(producer.type) === 1 &&
        consumer === undefined &&
        block.terminator.kind === "return" &&
        block.terminator.value === producer.result
      )
        forwardedRegisterValues.add(producer.result);
      if (
        ((producer.kind === "load" && typeBytes(producer.type) === 1) ||
          (producer.kind === "memory-read" && producer.width === 1) ||
          (producer.kind === "call" && typeBytes(producer.type) === 1) ||
          (producer.kind === "platform" && typeBytes(producer.type) === 1)) &&
        ((consumer?.kind === "memory-write" &&
          consumer.width === 1 &&
          consumer.value === producer.result &&
          constantValues.has(consumer.address)) ||
          (consumer?.kind === "store" &&
            typeBytes(consumer.type) === 1 &&
            consumer.value === producer.result &&
            consumer.place.path.length === 0))
      ) {
        // A fixed store consumes A without changing it. An unselected scalar place has
        // a direct home too: its store needs no pointer or index setup. Dynamic and
        // selected destinations retain the stable-value path. This removes only the
        // temporary store/reload, never the source read/call or destination write.
        forwardedRegisterValues.add(producer.result);
      }
      if (
        producer.kind === "memory-read" &&
        producer.width === 1 &&
        singleUseValues.has(producer.result) &&
        constantValues.has(producer.address) &&
        consumer?.kind === "memory-read" &&
        consumer.width === 1 &&
        singleUseValues.has(consumer.result) &&
        constantValues.has(consumer.address)
      ) {
        let arithmeticIndex = consumerIndex + 1;
        while (
          block.operations[arithmeticIndex] !== undefined &&
          hasNoMachineInstruction(block.operations[arithmeticIndex]!)
        ) {
          arithmeticIndex += 1;
        }
        const arithmetic = block.operations[arithmeticIndex];
        if (
          arithmetic?.kind === "binary" &&
          ["&", "|", "^"].includes(arithmetic.operator) &&
          typeBytes(arithmetic.type) === 1 &&
          arithmetic.left === producer.result &&
          arithmetic.right === consumer.result
        ) {
          // The second fixed read becomes the ALU operand at the same bus-access
          // position. It does not overwrite the first sample still owned by A.
          forwardedRegisterValues.add(producer.result);
          forwardedRegisterValues.add(consumer.result);
        }
        if (
          arithmetic?.kind === "bcd" &&
          arithmetic.width === 1 &&
          arithmetic.operator === "sub" &&
          arithmetic.left === producer.result &&
          arithmetic.right === consumer.result
        ) {
          // The first volatile byte stays in A while the later byte is staged from X.
          // Neither source may be read again after its ordered bus access.
          subtractRightInX.add(consumer.result);
          forwardedRegisterValues.add(producer.result);
          forwardedRegisterValues.add(consumer.result);
        }
      }
      if (
        producer.kind === "memory-read" &&
        producer.width === 2 &&
        singleUseValues.has(producer.result) &&
        constantValues.has(producer.address) &&
        consumer?.kind === "memory-read" &&
        consumer.width === 2 &&
        singleUseValues.has(consumer.result) &&
        constantValues.has(consumer.address)
      ) {
        let arithmeticIndex = consumerIndex + 1;
        while (
          block.operations[arithmeticIndex] !== undefined &&
          hasNoMachineInstruction(block.operations[arithmeticIndex]!)
        ) {
          arithmeticIndex += 1;
        }
        const arithmetic = block.operations[arithmeticIndex];
        const write = nextMachineOperation(block, arithmeticIndex);
        if (
          arithmetic?.kind === "bcd" &&
          arithmetic.width === 2 &&
          arithmetic.left === producer.result &&
          arithmetic.right === consumer.result &&
          singleUseValues.has(arithmetic.result) &&
          write?.kind === "memory-write" &&
          write.width === 2 &&
          write.value === arithmetic.result &&
          constantValues.has(write.address)
        ) {
          if (arithmetic.operator === "add") {
            // Stage the first low byte; Y retains its high byte across the next read.
            wordAddLeftHighInY.add(producer.result);
          } else {
            // A/Y retain the first word; the later low byte uses one reusable home.
            wordSubtractLeftHighInY.add(producer.result);
            wordSubtractRightLowStaged.add(consumer.result);
          }
        }
      }
      if (
        producer.kind === "bcd" &&
        producer.width === 2 &&
        singleUseValues.has(producer.result) &&
        ((singleUseValues.has(producer.left) && constantValues.has(producer.right)) ||
          (producer.operator === "add" &&
            singleUseValues.has(producer.right) &&
            forwardedRegisterValues.has(producer.right)) ||
          (producer.operator === "sub" &&
            wordSubtractLeftHighInY.has(producer.left) &&
            wordSubtractRightLowStaged.has(producer.right))) &&
        preceding?.kind === "memory-read" &&
        preceding.width === 2 &&
        (preceding.result === producer.left || preceding.result === producer.right) &&
        consumer?.kind === "memory-write" &&
        consumer.width === 2 &&
        consumer.value === producer.result &&
        constantValues.has(consumer.address)
      ) {
        directBcdWrites.set(producer.result, consumer);
        if (preceding.result === producer.left) forwardedRegisterValues.add(producer.left);
      } else if (
        producer.kind === "memory-read" &&
        producer.width === 2 &&
        consumer?.kind === "bcd" &&
        consumer.width === 2 &&
        consumer.operator === "add" &&
        consumer.right === producer.result &&
        preceding?.kind === "memory-read" &&
        preceding.width === 2 &&
        preceding.result === consumer.left &&
        singleUseValues.has(consumer.result) &&
        following?.kind === "memory-write" &&
        following.width === 2 &&
        following.value === consumer.result &&
        constantValues.has(following.address)
      ) {
        forwardedRegisterValues.add(producer.result);
      } else if (
        producer.kind === "memory-read" &&
        producer.width === 1 &&
        consumer?.kind === "bcd" &&
        consumer.left === producer.result &&
        constantValues.has(consumer.right)
      ) {
        forwardedRegisterValues.add(producer.result);
      } else if (
        producer.kind === "memory-read" &&
        producer.width === 1 &&
        consumer?.kind === "bcd" &&
        consumer.operator === "add" &&
        consumer.right === producer.result &&
        (constantValues.has(consumer.left) ||
          (preceding?.kind === "memory-read" && preceding.result === consumer.left))
      ) {
        forwardedRegisterValues.add(producer.result);
      } else if (
        producer.kind === "bcd" &&
        producer.width === 1 &&
        consumer?.kind === "memory-write" &&
        consumer.value === producer.result &&
        constantValues.has(consumer.address)
      ) {
        forwardedRegisterValues.add(producer.result);
      }
    }
  }
  return {
    forwardedRegisterValues,
    zeroFlagValues,
    booleanValues,
    booleanShiftValues,
    booleanBranchValues,
    booleanMaskTests,
    byteOrdinalAdditions,
    ordinalRawReads,
    ordinalRawWrites,
    directBcdWrites,
    staticRawAddresses,
    forwardedPlaceLoads,
    forwardedStoreLoads,
    forwardedAggregateLoads,
    repeatedFixedPlaceLoads,
    subtractRightInX,
    wordAddLeftHighInY,
    wordSubtractLeftHighInY,
    wordSubtractRightLowStaged,
  };
}

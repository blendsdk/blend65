import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { CBM_PRG } from "../target/c64-kernal.js";
import { couldBeSpritePointer, vicFieldTransformOf } from "../target/vic-fetch.js";
import {
  literalResolver,
  ordinalBoundResolver,
  placeMayEscapeRoot,
  placeUses,
  rawMayObserve,
} from "./aggregate-place-proof.js";
import type { ProgramWalk, ScannedBody } from "./block-index-program.js";
import { throughConversions } from "./block-index-values.js";
import type { Definitions } from "./block-index-values.js";
import { operationValueUses } from "./lower-control.js";
import type {
  CallOperation,
  SemanticBlock,
  SemanticOperation,
  TerminalRamWrite,
  ValueId,
} from "./operations.js";

/** The capability whose second argument is a byte read by the VIC as a sprite pointer. */
export const SPRITE_POINTER_CAPABILITY = "c64.vic.setSpritePointer";

/** The eight pointer bytes in the selected C64 profiles' default screen matrix. */
const DEFAULT_POINTERS = { start: 0x07f8, end: 0x07ff };
const VIC_REGISTER_START = 0xd000;
const VIC_REGISTER_END = 0xd03f;
const VIC_MEMORY_CONTROL = 0xd018;

/** Require one operation consuming the value directly; a return can hide further uses. */
function onlyUse(value: ValueId, body: ScannedBody): SemanticOperation | undefined {
  let use: SemanticOperation | undefined;
  for (const { operations, terminator } of body.blocks) {
    if (
      (terminator.kind === "return" && terminator.value === value) ||
      (terminator.kind === "branch" && terminator.condition === value)
    ) {
      return undefined;
    }
    for (const operation of operations) {
      const count = operationValueUses(operation).filter((operand) => operand === value).length;
      if (count === 0) continue;
      if (count !== 1 || use !== undefined) return undefined;
      use = operation;
    }
  }
  return use;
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
 * Allow a crossed decimal identity to end at a directly proved consumer.
 *
 * This is a closed screen/RAM check, not a way to follow a selector through
 * memory. Other effects must leave the default pointer table in place and no
 * raw or escaped place read may recover the stored byte. For ordinary RAM,
 * the program must also have no source path that can publish a sprite pointer.
 * The RAM result still requires a final layout check against generated storage.
 * An undefined result keeps the existing visibility fallback.
 */
export function terminalSelectorUse(
  value: ValueId,
  body: ScannedBody,
  walk: ProgramWalk,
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
        if (placeUses(operation).some((use) => placeMayEscapeRoot(use, bound))) return undefined;
      }
    }
  }
  return terminal;
}

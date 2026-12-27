import { bindingIdentityKey, semanticTypeKey } from "../frontend/semantic-types.js";
import type { C64StartupInitializer } from "../layout/startup.js";
import type { SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import { addressedFunctions } from "../semantic/whole-program.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { reachableBlocks } from "../semantic/value-lifetimes.js";
import { operationValueUses } from "../semantic/lower-control.js";
import { guardedOrdinalBounds } from "../semantic/guarded-place-proof.js";
import {
  FIXED_C64_CAPABILITIES,
  literalResolver,
  ordinalBoundResolver,
  placeMayEscapeRoot,
  placeUses,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import { isPalKernalPrg } from "../target/profile.js";
import { bindingLabel, machineSuccessors } from "./lower-control.js";
import type { MachineFunction, MachineInstruction, MachineLoweringInput } from "./machine-types.js";
import { proveSpritePublications } from "./sprite-publication-proof.js";
import { RAW_TRANSFERS } from "./raw-transfers.js";

/** Whether a symbolic edge or address names any part of cooperative restoration. */
function namesRestore(label: string): boolean {
  return label === "startup.restore" || label.startsWith("startup.restore.");
}

/** Decline transfers whose successors are not described by a block terminator or direct call. */
function isOpaqueTransfer({ mode, opcode }: MachineInstruction): boolean {
  return mode === "relative" || RAW_TRANSFERS.has(opcode);
}

/** An operand keeps the restore partition live even when it is not used as a control edge. */
function hasRestoreOperand({ operand }: MachineInstruction): boolean {
  return operand?.kind === "label" && namesRestore(operand.label);
}

/**
 * Walk selected blocks independently of the source return summary. Each direct
 * helper is walked as its own entry: an RTS in a helper resumes its caller,
 * whereas a proved terminal helper cuts that one call continuation. A main
 * without any helper is the same walk with no call to follow.
 *
 * Every function entered through an address is a root of the program, except
 * main, which is a root already. Its address is therefore looked up here.
 */
function omitClosedDirectRestore(
  input: MachineLoweringInput,
  source: SemanticFunction,
  functions: readonly MachineFunction[],
  initializers: readonly C64StartupInitializer[],
): readonly MachineFunction[] | null {
  if (
    !isPalKernalPrg(input.profile) ||
    input.sourceFacts?.startupPolicy !== "full" ||
    !input.program.semantic.functions.includes(source) ||
    bindingIdentityKey(source.id) !== bindingIdentityKey(input.program.semantic.main) ||
    input.program.roots.some(({ kind }) => kind === "callable" || kind === "interrupt") ||
    addressedFunctions(input.program.semantic).has(bindingIdentityKey(source.id))
  )
    return null;
  const entries = new Map(functions.map((fn) => [fn.id, fn]));
  const main = entries.get(bindingLabel("fn", source.id));
  if (
    main === undefined ||
    entries.size !== functions.length ||
    functions.some(
      (fn) =>
        namesRestore(fn.id) ||
        fn.blocks.some(
          (block) =>
            namesRestore(block.label) ||
            (fn !== main && machineSuccessors(block).some(namesRestore)) ||
            block.instructions.some(hasRestoreOperand),
        ),
    )
  )
    return null;
  const finished = new Map<MachineFunction, boolean>();
  const active = new Set<MachineFunction>();

  /** An undefined result means the actual machine path could not be proved. */
  function canReturn(fn: MachineFunction): boolean | undefined {
    const saved = finished.get(fn);
    if (saved !== undefined) return saved;
    // At least two hardware-stack bytes are required per direct call.
    const maxCalls = (input.profile.storage.hardwareStackCapacity ?? 0x100) / 2;
    if (active.has(fn) || active.size >= maxCalls) return;
    const [entry] = fn.blocks;
    const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
    if (entry === undefined || blocks.size !== fn.blocks.length) return;

    active.add(fn);
    const pending = [entry.label];
    const reached = new Set<string>();
    let returned = false;
    for (let cursor = 0; cursor < pending.length; cursor += 1) {
      const label = pending[cursor]!;
      if (reached.has(label)) continue;
      const block = blocks.get(label);
      if (block === undefined || namesRestore(label)) return;
      reached.add(label);
      let terminalCall = false;
      for (const instruction of block.instructions) {
        // A transfer without a structured successor is outside this proof.
        if (isOpaqueTransfer(instruction)) return;
        const { opcode, mode, operand } = instruction;
        if (opcode !== "jsr") continue;
        if (
          mode !== "absolute" ||
          operand?.kind !== "label" ||
          (operand.offset ?? 0) !== 0 ||
          operand.addressByte !== undefined ||
          operand.transform !== undefined ||
          operand.addressTransform !== undefined
        )
          return;
        const callee = entries.get(operand.label);
        if (callee === undefined || callee === main) return;
        const resumes = canReturn(callee);
        if (resumes === undefined) return;
        if (!resumes) {
          terminalCall = true;
          break;
        }
      }
      if (terminalCall) continue;
      if (block.terminator.kind === "unreachable") return;
      if (block.terminator.kind === "return") returned = true;
      pending.push(...machineSuccessors(block));
    }
    active.delete(fn);
    finished.set(fn, returned);
    return returned;
  }

  for (const initializer of initializers) {
    if (initializer.kind === "inline") {
      if (
        initializer.instructions.some(
          (instruction) =>
            instruction.opcode === "jsr" ||
            isOpaqueTransfer(instruction) ||
            hasRestoreOperand(instruction),
        )
      )
        return null;
      continue;
    }
    const callee = entries.get(initializer.label);
    if (callee === undefined || callee === main || canReturn(callee) !== true) return null;
  }
  if (canReturn(main) !== false) return null;

  return Object.freeze(
    functions.map((fn) =>
      fn !== main
        ? fn
        : Object.freeze({
            ...main,
            blocks: Object.freeze(
              main.blocks.map((block) =>
                machineSuccessors(block).some(namesRestore)
                  ? Object.freeze({
                      ...block,
                      terminator: Object.freeze({ kind: "unreachable" as const }),
                    })
                  : block,
              ),
            ),
          }),
    ),
  );
}

/**
 * Remove only dead main-return edges after ordinary machine selection has completed.
 *
 * Semantic nonreturnability is not enough: the selected machine graph must independently
 * exclude every restore entry. There are two proofs, and the caller chooses one of them:
 * - The optimizer trial (`omitDeadRestore`) follows the closed direct calls of any number of
 *   functions, main alone included, and rechecks its observers at layout.
 * - Every other lowering, the unoptimized build among them, has no such recheck. It needs one
 *   call-free function with the sprite-publication proof.
 *
 * Firmware entries and unsupported transfers retain normal restoration.
 * Source blocks are never pruned, so earlier identity-bound value selection remains valid.
 * @param input Original closed source and selected profile.
 * @param source Actual source main, not a transformed body.
 * @param functions Selected functions before startup construction.
 * @param initializers Exact initializer instructions and calls preceding main in startup.
 * @returns Functions with dead restore edges removed, or null when restoration must remain.
 */
export function omitUnreachableRestore(
  input: MachineLoweringInput,
  source: SemanticFunction,
  functions: readonly MachineFunction[],
  initializers: readonly C64StartupInitializer[] = [],
): readonly MachineFunction[] | null {
  const ownership = input.program.interruptOwnership;
  if (
    input.metadataOnly === true ||
    ownership === undefined ||
    ownership.diagnostics.length !== 0 ||
    ownership.returningBodies?.get(bindingIdentityKey(source.id)) !== false
  )
    return null;
  if (input.sourceFacts?.omitDeadRestore === true)
    return omitClosedDirectRestore(input, source, functions, initializers);
  if (functions.length !== 1 || proveSpritePublications(input, source) === null) return null;
  const main = functions[0]!;
  const entry = main.blocks[0];
  if (main.id !== bindingLabel("fn", source.id) || entry === undefined) return null;
  const blocks = new Map(main.blocks.map((block) => [block.label, block]));
  if (blocks.size !== main.blocks.length) return null;
  // An address or embedded call cannot be erased as if it were a dead return edge.
  if (
    main.blocks.some((block) =>
      block.instructions.some(
        (instruction) =>
          instruction.opcode === "jsr" ||
          (instruction.operand?.kind === "label" && namesRestore(instruction.operand.label)),
      ),
    )
  )
    return null;
  const reached = new Set<string>();
  const pending = [entry.label];
  for (let cursor = 0; cursor < pending.length; cursor += 1) {
    const label = pending[cursor]!;
    if (reached.has(label)) continue;
    const block = blocks.get(label);
    if (block === undefined || block.terminator.kind === "return") return null;
    reached.add(label);
    for (const target of machineSuccessors(block)) {
      if (namesRestore(target)) return null;
      pending.push(target);
    }
  }
  return Object.freeze([
    Object.freeze({
      ...main,
      blocks: Object.freeze(
        main.blocks.map((block) =>
          !reached.has(block.label) && machineSuccessors(block).some(namesRestore)
            ? Object.freeze({
                ...block,
                terminator: Object.freeze({ kind: "unreachable" as const }),
              })
            : block,
        ),
      ),
    }),
  ]);
}

/**
 * Whether a fixed byte write is one of the supported sprite or display effects.
 * Interrupt control, timer configuration and every other raw write keep their
 * usual order: moving an acknowledgement across an event could change service.
 */
function containedSpriteWrites(
  blocks: ReturnType<typeof reachableBlocks>,
  input: MachineLoweringInput,
  literal: ReturnType<typeof literalResolver>,
): boolean {
  const { machine } = input.profile;
  const control = new Set<number>([
    machine.spriteEnable,
    machine.spriteYExpand,
    machine.spriteMulticolor,
    machine.spriteXExpand,
    machine.borderColor,
    machine.backgroundColor,
    0xd025,
    0xd026,
  ]);
  return blocks.every((block) =>
    block.operations.every((operation) => {
      if (operation.kind !== "memory-write") return true;
      const address = literal(operation.address);
      if (operation.width !== 1 || address === undefined) return false;
      const byte = Number(address);
      return (
        control.has(byte) ||
        (byte >= machine.spritePositionBase && byte <= machine.spriteXHigh) ||
        (byte >= machine.spriteColorBase && byte < machine.spriteColorBase + 8) ||
        (byte >= machine.spritePointerBase && byte < machine.spritePointerBase + 8)
      );
    }),
  );
}

/**
 * Recognize one pure raster wait and ordinary sprite writes in the proved nonreturning main.
 * Any other raw read could see private code, stack bytes or a different device
 * value after reordering. The retry path itself must perform no work.
 * @param input Closed lowering inputs and selected raster register.
 * @param source Original checked main whose restoration was proved unnecessary.
 * @returns Whether the only reachable raw read waits for PAL raster line 251.
 * @example const canTryShorterBranches = hasOnlyPalRasterWait(input, main);
 */
export function hasOnlyPalRasterWait(
  input: MachineLoweringInput,
  source: SemanticFunction,
): boolean {
  const blocks = reachableBlocks(source.entry, source.blocks);
  const reads = blocks.flatMap((block) =>
    block.operations.flatMap((operation) =>
      operation.kind === "memory-read" ? [{ block, operation }] : [],
    ),
  );
  const [read] = reads;
  if (
    reads.length !== 1 ||
    read === undefined ||
    !read.operation.volatile ||
    read.operation.width !== 1
  )
    return false;
  const literal = literalResolver(valueDefinitions(blocks));
  if (
    literal(read.operation.address) !== BigInt(input.profile.machine.vicRaster) ||
    !containedSpriteWrites(blocks, input, literal)
  )
    return false;
  const { block, operation: sample } = read;
  const comparison = block.operations.at(-1);
  if (
    comparison?.kind !== "binary" ||
    comparison.operator !== "!=" ||
    comparison.left !== sample.result ||
    literal(comparison.right) !== 251n ||
    block.terminator.kind !== "branch" ||
    block.terminator.condition !== comparison.result ||
    block.operations.some(
      (operation) =>
        operation !== comparison &&
        operation !== sample &&
        operation.kind !== "constant" &&
        operation.kind !== "convert",
    )
  )
    return false;
  if (
    blocks.some(
      (candidate) =>
        candidate.operations.some(
          (operation) =>
            operation !== comparison && operationValueUses(operation).includes(sample.result),
        ) ||
        (candidate.terminator.kind === "branch" &&
          candidate.terminator.condition === sample.result),
    )
  )
    return false;
  const { whenTrue, whenFalse } = block.terminator;
  const retry = blocks.find(({ id }) => id === whenTrue);
  return (
    whenTrue !== whenFalse &&
    (whenTrue === block.id ||
      (retry?.operations.length === 0 &&
        retry.terminator.kind === "jump" &&
        retry.terminator.target === block.id))
  );
}

/**
 * Make one conservative startup choice using facts already closed for lowering.
 * No new effect solver is introduced: missing call, alias or address facts keep
 * the full startup. Declared handlers count even when no installation is reached.
 * @param program Closed source identities and complete-place proof inputs.
 * @param allowOrdinaryWrites Permit fixed ordinary-RAM writes for a selected size
 *        candidate; none and the canonical reference keep the stricter choice.
 * @returns Whether every examined source owner is independent of display defaults.
 */
export function hasDisplayIndependentStartup(
  program: WholeProgram,
  allowOrdinaryWrites = false,
): boolean {
  const reached = new Set(program.reachableFunctions.map(bindingIdentityKey));
  const bodies = [
    ...program.semantic.functions.filter(
      ({ id, entryKind }) => reached.has(bindingIdentityKey(id)) || entryKind === "interrupt",
    ),
    ...program.semantic.globals.filter(({ entry }) => entry !== null),
  ];
  const examined = new Set(bodies.map(({ id }) => bindingIdentityKey(id)));
  const globals = new Map(
    program.semantic.globals.map(({ id, type }) => [bindingIdentityKey(id), type]),
  );
  const functions = new Map(
    program.semantic.functions.map((fn) => [bindingIdentityKey(fn.id), fn]),
  );
  const unstable = new Set(program.semantic.globals.map(({ id }) => bindingIdentityKey(id)));
  /**
   * A certified returned-local destination is a caller-owned aggregate whose
   * address is used only to construct or return its own bytes. That private
   * capture cannot carry display state into an unrelated owner, so it does not
   * make the program display-dependent.
   */
  const returnedLocals = new Set(
    (program.returnedLocalDestinations ?? []).map(
      ({ function: owner, local }) => `${bindingIdentityKey(owner)}\0${bindingIdentityKey(local)}`,
    ),
  );
  if (program.semantic.globals.some(({ zeropage, placement }) => !zeropage && placement != null))
    return false;
  for (const body of bodies) {
    if (body.entry === null) continue;
    const blocks = reachableBlocks(body.entry, body.blocks);
    // Count existing semantic uses once. This only distinguishes a whole global
    // borrowed at one ordinary call from an address that can escape elsewhere;
    // it does not infer any callee effects. Every reached body is still checked.
    const uses = new Map<string, number>();
    const argumentsAtCalls = new Map<
      string,
      {
        readonly call: Extract<SemanticOperation, { readonly kind: "call" }>;
        readonly index: number;
      }
    >();
    for (const block of blocks) {
      for (const operation of block.operations) {
        for (const value of operationValueUses(operation))
          uses.set(value, (uses.get(value) ?? 0) + 1);
        if (operation.kind === "call")
          operation.arguments.forEach((value, index) =>
            argumentsAtCalls.set(value, { call: operation, index }),
          );
      }
      const value =
        block.terminator.kind === "branch"
          ? block.terminator.condition
          : block.terminator.kind === "return"
            ? block.terminator.value
            : null;
      if (value !== null) uses.set(value, (uses.get(value) ?? 0) + 1);
    }
    const definitions = valueDefinitions(blocks);
    const literal = literalResolver(definitions);
    const ordinalBound = ordinalBoundResolver(definitions, literal);
    const parameterRoots = new Map(
      ("parameters" in body ? body.parameters : []).map(
        (parameter) => [bindingIdentityKey(parameter.id), parameter] as const,
      ),
    );
    // A raw address may be a literal base plus a bounded unsigned index. The guard
    // proof reports the exact inclusive maximum; every possible byte is checked below.
    const rawAddressBounds = new Map<
      Extract<SemanticOperation, { readonly kind: "memory-read" | "memory-write" }>,
      { readonly base: bigint; readonly maximum: bigint }
    >();
    const guarded = guardedOrdinalBounds(
      body.entry,
      blocks,
      definitions,
      unstable,
      literal,
      ordinalBound,
      (operation) => operation.kind === "memory-write",
      (operation, bound) => {
        if (operation.kind !== "memory-read" && operation.kind !== "memory-write") return;
        const address = definitions.get(operation.address);
        if (
          address?.kind !== "binary" ||
          address.operator !== "+" ||
          address.integer?.signed !== false
        )
          return;
        const base = literal(address.left) ?? literal(address.right);
        const maximum = bound(operation.address);
        if (base !== undefined && maximum !== undefined && maximum >= base)
          rawAddressBounds.set(operation, { base, maximum });
      },
    );
    for (const block of blocks) {
      for (const operation of block.operations) {
        if (operation.kind === "place-address") {
          const returnedAddress =
            operation.place.path.length === 0 &&
            returnedLocals.has(
              `${bindingIdentityKey(body.id)}\0${bindingIdentityKey(operation.place.root)}`,
            );
          if (returnedAddress) continue;
          if (operation.captureValue === true) return false;
          const globalType = globals.get(bindingIdentityKey(operation.place.root));
          // A const aggregate parameter is a compiler-owned whole object whose type is
          // fixed at its call sites. Passing it onward borrows the same bytes and cannot
          // introduce display state; the caller's root is checked in its own body.
          const parameterRoot = parameterRoots.get(bindingIdentityKey(operation.place.root));
          const rootType = globalType ?? parameterRoot?.type;
          const argument = argumentsAtCalls.get(operation.result);
          const callee =
            argument === undefined
              ? undefined
              : functions.get(bindingIdentityKey(argument.call.callee));
          const parameter = argument === undefined ? undefined : callee?.parameters[argument.index];
          if (
            operation.place.asset !== undefined ||
            operation.place.path.length !== 0 ||
            operation.place.rootType === undefined ||
            (operation.type.kind !== "array" && operation.type.kind !== "struct") ||
            rootType === undefined ||
            parameterRoot?.outerUnsized === true ||
            uses.get(operation.result) !== 1 ||
            callee === undefined ||
            callee.entryKind === "interrupt" ||
            !examined.has(bindingIdentityKey(callee.id)) ||
            parameter === undefined ||
            parameter.outerUnsized === true ||
            semanticTypeKey(rootType) !== semanticTypeKey(operation.type) ||
            semanticTypeKey(operation.place.rootType) !== semanticTypeKey(operation.type) ||
            semanticTypeKey(parameter.type) !== semanticTypeKey(operation.type)
          )
            return false;
        }
        if (operation.kind === "embedded-address" || operation.kind === "indirect-call")
          return false;
        if (operation.kind === "call" && !examined.has(bindingIdentityKey(operation.callee)))
          return false;
        for (const use of placeUses(operation)) {
          // The returned-local certificate already proves every indexed use of
          // its own root stays inside the source object.
          const certifiedReturnedLocal = returnedLocals.has(
            `${bindingIdentityKey(body.id)}\0${bindingIdentityKey(use.place.root)}`,
          );
          if (
            !certifiedReturnedLocal &&
            use.place.path.some(({ kind }) => kind === "index") &&
            placeMayEscapeRoot(
              use,
              (value) => guarded.get(operation)?.get(value) ?? ordinalBound(value),
            )
          )
            return false;
        }
        if (
          operation.kind === "platform" &&
          (!FIXED_C64_CAPABILITIES.has(operation.capability) ||
            operation.capability.startsWith("c64.vic.") ||
            operation.capability.startsWith("c64.video."))
        )
          return false;
        if (operation.kind === "memory-read" || operation.kind === "memory-write") {
          const address = literal(operation.address);
          const bounded = rawAddressBounds.get(operation);
          if (
            address !== undefined
              ? !rawAccessIndependent(
                  address,
                  operation.width,
                  operation.kind === "memory-write",
                  allowOrdinaryWrites,
                )
              : bounded === undefined ||
                !boundedRawAccessIndependent(
                  bounded.base,
                  bounded.maximum,
                  operation.width,
                  operation.kind === "memory-write",
                  allowOrdinaryWrites,
                )
          )
            return false;
        }
      }
    }
  }
  return true;
}

/**
 * Check every byte of a proven address range. The range is accepted only when the
 * base is literal, the maximum is an inclusive guarded bound and both stay small
 * enough that exhaustive checking is finite.
 */
function boundedRawAccessIndependent(
  base: bigint,
  maximum: bigint,
  width: number,
  write: boolean,
  allowOrdinaryWrites: boolean,
): boolean {
  if (base < 0n || maximum < base || maximum - base > 255n || width < 1) return false;
  const last = maximum + BigInt(width) - 1n;
  if (last > 0xffffn) return false;
  for (let byte = base; byte <= last; byte += 1n)
    if (!rawAccessIndependent(byte, 1, write, allowOrdinaryWrites)) return false;
  return true;
}

/**
 * Only fixed non-display reads and named-device regions have a disjoint footprint.
 * RAM writes can change an alias or code; CPU/CIA2 bank writes can select new display
 * data. Those remain unknown here. Word accesses include wrap and both bytes.
 */
function rawAccessIndependent(
  address: bigint | undefined,
  width: number,
  write: boolean,
  allowOrdinaryWrites: boolean,
): boolean {
  if (address === undefined) return false;
  for (let offset = 0; offset < width; offset += 1) {
    const byte = Number(BigInt.asUintN(16, address + BigInt(offset)));
    const register = byte & 15;
    if (byte >= 0xdc00 && byte <= 0xdcff) continue;
    if (byte >= 0xdd00 && byte <= 0xddff && register !== 0 && register !== 2) continue;
    if (byte >= 0xd400 && byte <= 0xd7ff) continue;
    if (!write && ((byte >= 0x4000 && byte <= 0xcfff) || byte >= 0xe000)) continue;
    // A fixed ordinary-RAM write does not change the VIC/CIA/CPU bank view, but
    // the default screen matrix at $0400-$07FF is live display state: writing it
    // changes what the user sees without any VIC register write. The compact
    // startup may not inherit that display dependency, so keep the screen matrix
    // under the strict rule. The size candidate still needs its final alias/code
    // observer proof for every other admitted byte.
    if (
      allowOrdinaryWrites &&
      write &&
      byte >= 0x0200 &&
      byte <= 0xcfff &&
      !(byte >= 0x0400 && byte <= 0x07ff)
    )
      continue;
    return false;
  }
  return true;
}

import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticType } from "../frontend/semantic-types.js";
import { semanticTypesEqual, semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { directCallSites } from "../machine/call-site-facts.js";
import type { DirectCallSite } from "../machine/call-site-facts.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageHome, StorageRequest } from "../storage/storage-types.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { preheaderState } from "./entry-loop-state.js";
import { cycleWritePreservesByte } from "./entry-write-address.js";
import { ordinaryStorageBody } from "./entry-storage-requests.js";
import { asynchronouslyStable, forwardedSlot } from "./entry-forwarded-borrows.js";

/** A complete typed object supplied at every enumerated direct call, never the address slot itself. */
export interface LoopBorrow {
  /** Certified two-byte parameter slot read by the actual pointer-add instructions. */
  readonly home: number;
  /** Exact declared packed-object extent in bytes, independent of any unchecked index. */
  readonly length: number;
  /** Separate complete object envelopes; different callers need not lend adjacent objects. */
  readonly range: LoopWriteRange;
  /** Encoded caller setup whose byte constants authenticated the incoming pointers. */
  readonly setupCode: readonly LoopWriteRange[];
  /** Objects each enumerated call site can lend, when the sites were proved one by one. */
  readonly lenders?: readonly LoopLender[];
}

/** The objects one call site can place in an incoming slot. */
export interface LoopLender {
  /** Block holding the call or tail transfer. */
  readonly block: MachineBlock;
  /** Position of the call, or the instruction count for a tail transfer. */
  readonly index: number;
  /** Start addresses of every object this site can lend. */
  readonly starts: readonly number[];
}

/**
 * Whether an exact typed array subobject starts at this offset in a complete
 * declared object. A large enclosing record is not by itself evidence that a
 * one-element member can satisfy a larger borrow.
 */
function arrayAt(type: SemanticType, offset: number, expected: SemanticType): boolean {
  let current = type;
  let at = offset;
  while (Number.isSafeInteger(at) && at >= 0) {
    if (at === 0 && semanticTypesEqual(current, expected)) return true;
    if (current.kind === "struct") {
      const field = current.fields.find(
        (field) => at >= field.offset && at < field.offset + semanticTypeSize(field.type),
      );
      if (!field) return false;
      at -= field.offset;
      current = field.type;
    } else if (current.kind === "array") {
      const stride = semanticTypeSize(current.element);
      if (stride <= 0 || at >= current.length * stride) return false;
      at %= stride;
      current = current.element;
    } else return false;
  }
  return false;
}

/** Protect the complete setup block, including its call and control transfer. */
function codeRange(block: MachineBlock): LoopWriteRange | undefined {
  const end = block.terminator;
  const transfer = end.kind === "return" ? 1 : "cost" in end ? end.cost?.bytes : 0;
  const length = block.instructions.reduce((sum, i) => sum + i.cost.bytes, transfer ?? NaN);
  const start = block.origin;
  return start !== undefined &&
    Number.isSafeInteger(start) &&
    start >= 0 &&
    Number.isSafeInteger(length) &&
    length > 0 &&
    start + length <= 65536
    ? { start, length }
    : undefined;
}

/** Match one real local object whose storage remains occupied throughout this call. */
function localBacking(
  program: MachineProgram,
  homes: ReadonlyMap<string, StorageHome>,
  caller: MachineFunction,
  address: number,
  expected: SemanticType,
  source: MachineBlock["instructions"][number]["source"],
): StorageRequest | undefined {
  if (!caller.sourceFunction || !source) return undefined;
  return program.certifiedStorage?.find((request) => {
    const home = homes.get(request.id);
    return (
      request.storageClass === "local" &&
      request.binding !== null &&
      request.type !== null &&
      bindingIdentityKey(request.owner) === bindingIdentityKey(caller.sourceFunction!) &&
      (request.domain === undefined || request.domain === "main") &&
      request.activationRoot === undefined &&
      home !== undefined &&
      home.bytes === request.bytes &&
      request.bytes === semanticTypeSize(request.type) &&
      address >= home.address &&
      address + semanticTypeSize(expected) <= home.address + home.bytes &&
      arrayAt(request.type, address - home.address, expected) &&
      request.lifetime.callsCrossed.some(
        (span) =>
          span.sourceId === source.sourceId &&
          span.start === source.start &&
          span.end === source.end,
      )
    );
  });
}

/** Find an actual full global backing rather than inferring it from a numeric RAM address. */
function globalBacking(
  program: MachineProgram,
  source: WholeProgram,
  address: number,
  expected: SemanticType,
): boolean {
  return source.semantic.globals.some((global) => {
    const id = bindingLabel("global", global.id);
    const data = program.data.find((data) => data.id === id);
    const base = program.cycleData?.find(([label]) => label === id)?.[1];
    return (
      data !== undefined &&
      base !== undefined &&
      data.bytes.length === semanticTypeSize(global.type) &&
      address >= base &&
      address + semanticTypeSize(expected) <= base + data.bytes.length &&
      arrayAt(global.type, address - base, expected)
    );
  });
}

/**
 * Authenticate actual incoming array pointers against final data/SFA backing.
 * The existing certificate owns allocation and call interference; this query
 * only reads its actual homes and verifies physical separation. It never gives
 * an unchecked index an assumed range or invents a larger backing object.
 *
 * Caller setup constants are evaluated independently at each real direct call.
 * Source-labelled tail deliveries use the same complete setup and backing proof.
 * A caller may instead pass on its own authenticated borrow: the actual copy of
 * its incoming slot is followed byte by byte, and the callee inherits that
 * borrow's backings only when both slots have the same declared type. Cyclic
 * forwarding, a write between entry and the copy, or an interrupt writer that
 * can reach any byte of the copy leaves the borrow unproved. Missing or
 * otherwise unproved values simply retain unknown cycles.
 *
 * @param program Complete final placed program and its own storage certificate.
 * @param body Actual emitted callee, not a generated-name reconstruction.
 * @param source Original closed source owning this callee and its parameters.
 * @param charge Shared finite proof-work budget.
 * @returns Proved pointer slots, or an empty map when no ordinary borrow closes.
 * @example const borrows = loopBorrows(program, body, source, charge);
 */
export function loopBorrows(
  program: MachineProgram,
  body: MachineFunction,
  source: WholeProgram,
  charge: (amount: number) => boolean,
): ReadonlyMap<number, LoopBorrow> {
  return bodyBorrows(program, body, source, charge, new Set());
}

/** A caller's slot request when it is a borrowed parameter of exactly this type. */
function sameTypedSlot(
  program: MachineProgram,
  homes: ReadonlyMap<string, StorageHome>,
  caller: MachineFunction,
  address: number,
  type: SemanticType,
): boolean {
  const slots = (program.certifiedStorage ?? []).filter(
    (request) =>
      caller.sourceFunction !== undefined &&
      bindingIdentityKey(request.owner) === bindingIdentityKey(caller.sourceFunction) &&
      request.storageClass === "parameter" &&
      request.bytes === 2 &&
      homes.get(request.id)?.address === address,
  );
  return slots.length === 1 && slots[0]!.type !== null && semanticTypesEqual(slots[0]!.type, type);
}

/** Borrows of one body; `visiting` holds the forwarding chain above it. */
function bodyBorrows(
  program: MachineProgram,
  body: MachineFunction,
  source: WholeProgram,
  charge: (amount: number) => boolean,
  visiting: ReadonlySet<MachineFunction>,
): ReadonlyMap<number, LoopBorrow> {
  const result = new Map<number, LoopBorrow>();
  const certificate = program.cycleStorage;
  if (
    !certificate?.closed ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId ||
    body.sourceFunction === undefined ||
    !ordinaryStorageBody(program, body)
  )
    return result;
  const fn: SemanticFunction | undefined = source.semantic.functions.find(
    (fn) => bindingIdentityKey(fn.id) === bindingIdentityKey(body.sourceFunction!),
  );
  if (!fn) return result;
  const requests = program.certifiedStorage ?? [];
  const homes = new Map(certificate.homes.map((home) => [home.requestId, home]));
  if (homes.size !== certificate.homes.length || homes.size !== requests.length) return result;
  const sites = directCallSites([program.startup, ...program.functions], body, (caller, block) => {
    const end = block.terminator;
    if ((end.kind !== "jump" && end.kind !== "fallthrough") || !end.source) return false;
    const owner = source.semantic.functions.find((fn) => fn.id === caller.sourceFunction);
    // A selected tail call keeps the actual source-call span on its transfer.
    // Require that source call and an immediate void return, not just a label
    // that happens to name the same callee.
    return (
      owner?.blocks.some((sourceBlock) => {
        const call = sourceBlock.operations.at(-1);
        return (
          sourceBlock.terminator.kind === "return" &&
          sourceBlock.terminator.value === null &&
          call?.kind === "call" &&
          call.callee === fn.id &&
          call.span === end.source &&
          (caller.cycleBlocks ?? caller.observerBlocks)?.some(
            ([source, labels]) => source === sourceBlock && labels.includes(block.label),
          )
        );
      }) === true
    );
  });
  if (!sites) return result;
  const own = requests.filter(
    (request) => bindingIdentityKey(request.owner) === bindingIdentityKey(fn.id),
  );
  /** Whether a lent object overlaps this callee's own storage, or misses ordinary RAM. */
  const unusable = (address: number, size: number): boolean =>
    address < 2 ||
    (address < 0x200 ? address + size > 0x100 : address + size > 0xd000) ||
    own.some((request) => {
      const home = homes.get(request.id);
      return !home || (address < home.address + home.bytes && address + size > home.address);
    });
  /**
   * Inherit the caller's own authenticated backings when the call setup copies
   * its incoming slot. The caller's borrow already proved each backing for this
   * exact type at every one of its call sites; every inherited backing must still
   * clear this callee's storage, and the copy code joins the protected setup.
   */
  const forwardedBorrow = (
    site: DirectCallSite,
    slot: number,
    type: SemanticType,
    code: LoopWriteRange,
  ): { readonly ranges: LoopWriteRange[]; readonly setup: LoopWriteRange[] } | undefined => {
    if (site.caller === body || visiting.has(site.caller)) return undefined;
    const incoming = bodyBorrows(
      program,
      site.caller,
      source,
      charge,
      new Set([...visiting, body]),
    );
    const copy = forwardedSlot(
      program,
      site.caller,
      site.block,
      site.index,
      [...incoming.keys()],
      slot,
    );
    const borrow = copy === undefined ? undefined : incoming.get(copy.home);
    if (
      !copy ||
      !borrow ||
      borrow.length !== semanticTypeSize(type) ||
      !sameTypedSlot(program, homes, site.caller, copy.home, type) ||
      !asynchronouslyStable(program, copy.bytes, charge)
    )
      return undefined;
    const ranges = [borrow.range, ...(borrow.range.alternatives ?? [])].map(
      ({ start, length }) => ({ start, length }),
    );
    const size = semanticTypeSize(type);
    if (ranges.some((range) => range.length !== size || unusable(range.start, size)))
      return undefined;
    return { ranges, setup: [code, ...borrow.setupCode] };
  };
  for (const parameter of fn.parameters) {
    if (!charge(1)) return new Map();
    const type = parameter.type;
    if (
      parameter.outerUnsized ||
      (type.kind !== "struct" &&
        (type.kind !== "array" ||
          type.element.kind !== "scalar" ||
          type.element.name !== "byte")) ||
      semanticTypeSize(type) <= 0
    )
      continue;
    const slots = own.filter(
      (request) =>
        request.storageClass === "parameter" &&
        request.binding !== null &&
        bindingIdentityKey(request.binding) === bindingIdentityKey(parameter.id) &&
        request.type !== null &&
        semanticTypesEqual(request.type, type) &&
        request.bytes === 2,
    );
    const slot = slots.length === 1 ? homes.get(slots[0]!.id) : undefined;
    if (!slot || slot.bytes !== 2) continue;
    const ranges: LoopWriteRange[] = [];
    const setup: LoopWriteRange[] = [];
    const lenders: LoopLender[] = [];
    let proved = true;
    for (const site of sites) {
      if (!charge(1 + site.index + requests.length + source.semantic.globals.length))
        return new Map();
      const prefix = site.block.instructions.slice(0, site.index).map((instruction) => {
        const operand = instruction.operand;
        if (
          instruction.mode !== "immediate" ||
          operand?.kind !== "label" ||
          operand.addressByte === undefined ||
          operand.transform !== undefined ||
          operand.addressTransform !== undefined
        )
          return instruction;
        const base = program.cycleData?.find(([id]) => id === operand.label)?.[1];
        if (base === undefined) return instruction;
        const value = base + (operand.offset ?? 0);
        return {
          ...instruction,
          operand: {
            kind: "immediate" as const,
            value: operand.addressByte === "low" ? value & 255 : (value >>> 8) & 255,
          },
        };
      });
      const state = preheaderState(prefix, undefined, (i, byte) =>
        cycleWritePreservesByte(program, i, byte),
      );
      const low = state.memory.get(slot.address);
      const high = state.memory.get(slot.address + 1);
      const address = low === undefined || high === undefined ? undefined : low + high * 256;
      const code = codeRange(site.block);
      if (address === undefined && code) {
        const forwarded = forwardedBorrow(site, slot.address, type, code);
        if (!forwarded) {
          proved = false;
          break;
        }
        ranges.push(...forwarded.ranges);
        setup.push(...forwarded.setup);
        lenders.push({
          block: site.block,
          index: site.index,
          starts: forwarded.ranges.map((range) => range.start),
        });
        continue;
      }
      if (
        address === undefined ||
        !code ||
        unusable(address, type.size) ||
        (!globalBacking(program, source, address, type) &&
          localBacking(
            program,
            homes,
            site.caller,
            address,
            type,
            site.block.instructions[site.index]?.source ??
              ("source" in site.block.terminator ? (site.block.terminator.source ?? null) : null),
          ) === undefined)
      ) {
        proved = false;
        break;
      }
      ranges.push({ start: address, length: type.size });
      setup.push(code);
      lenders.push({ block: site.block, index: site.index, starts: [address] });
    }
    if (proved && ranges[0])
      result.set(slot.address, {
        home: slot.address,
        length: semanticTypeSize(type),
        range: { ...ranges[0], alternatives: ranges.slice(1) },
        setupCode: setup,
        lenders,
      });
  }
  return result;
}

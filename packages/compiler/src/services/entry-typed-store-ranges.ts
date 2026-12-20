import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { bindingLabel } from "../machine/lower-control.js";
import {
  validTypedStoreRange,
  validUnboundedStoreFormation,
  validUnboundedStoreIndex,
  validTypedStoreDestination,
  typedStoreZeroFloor,
} from "../machine/typed-store-range.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineStoreLabel,
} from "../machine/machine-types.js";
import { validFixedLoopFacts } from "../semantic/aggregate-place-proof.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { storeFormationMatches } from "./entry-store-formation.js";
import { requiresStoreRegion, storeRegion } from "../machine/result-store-proofs.js";
import { resultRegionUpdates } from "./entry-result-regions.js";
import { proofInputsVisible } from "./entry-proof-inputs.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import type { SemanticPlace } from "../semantic/operations.js";
import { ordinaryStorageBody } from "./entry-storage-requests.js";

/** A lowering-proved byte envelope whose source guards still require final closure. */
export interface TypedStoreEnvelope {
  /** Complete root object before selecting a field or array window. */
  readonly backing?: LoopWriteRange;
  /** Other provisional writers whose complete envelopes this stored-value proof used. */
  readonly dependencies?: readonly MachineInstruction[];
  /** Caller guards attached to the actual captured destination occurrence. */
  readonly premiseSites?: readonly {
    readonly premise: FixedLoopFacts;
    readonly block: string;
  }[];
  /** Actual containing occurrence; an authentic label cannot be moved past its guard. */
  readonly block: MachineBlock;
  /** Actual store identity in the placed function. */
  readonly instruction: MachineInstruction;
  /** Physical destinations, never the hidden address slot itself. */
  readonly range: LoopWriteRange;
  /** Original maximum-only envelope, used when a positive counter floor cannot close. */
  readonly zeroFloorRange?: LoopWriteRange;
  /** Conditional guards retained by the existing per-use semantic proof. */
  readonly premises: readonly FixedLoopFacts[];
}

/**
 * Retain the selected array subobject, not padding or adjacent struct fields.
 * Only one runtime selection can be inverted from a physical byte envelope.
 * More complex selections keep their existing semantic proof or remain unknown.
 */
function selectedWindow(
  place: SemanticPlace,
  byte: number,
  literal: (value: string) => bigint | undefined,
): { readonly start: number; readonly length: number } | undefined {
  let type = place.rootType;
  let start = byte;
  let length = 1;
  let dynamic = false;
  for (const part of place.path) {
    if (part.kind === "field") {
      if (type?.kind !== "struct" || dynamic) return undefined;
      const field = type.fields.find((field) => field.name === part.name);
      if (!field) return undefined;
      start += field.offset;
      type = field.type;
    } else {
      if (type?.kind !== "array" || dynamic) return undefined;
      const index = literal(part.value);
      if (index === undefined) {
        dynamic = true;
        length = type.size - semanticTypeSize(type.element) + 1;
      } else {
        if (index < 0n || index >= BigInt(type.length)) return undefined;
        start += Number(index) * semanticTypeSize(type.element);
      }
      type = type.element;
    }
  }
  return dynamic && type?.kind === "scalar" ? { start, length } : undefined;
}

/**
 * Bind typed-store labels to actual global, local or authenticated borrowed
 * backing. Pointer arithmetic is not decoded: the lowering owns its runtime
 * recipe, while a visible direct operand must still name the recorded byte.
 * The returned ranges are provisional until every guard premise closes.
 */
export function typedStoreEnvelopes(
  program: MachineProgram,
  fn: MachineFunction,
  borrows: ReadonlyMap<number, LoopBorrow>,
  charge: (amount: number) => boolean,
  mapping?: number,
  stored?: ReadonlyMap<MachineInstruction, NonNullable<MachineStoreLabel["range"]>>,
  candidates = false,
): readonly TypedStoreEnvelope[] {
  const certificate = program.cycleStorage;
  const source = program.cycleSource;
  if (
    !source ||
    !certificate?.closed ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId ||
    fn.sourceFunction === undefined ||
    !ordinaryStorageBody(program, fn)
  )
    return [];
  const owner = source.semantic.functions.find((source) => source.id === fn.sourceFunction);
  if (!owner) return [];
  const requests = program.certifiedStorage ?? [];
  const homes = new Map(certificate.homes.map((home) => [home.requestId, home]));
  if (homes.size !== requests.length || homes.size !== certificate.homes.length) return [];
  const own = requests.filter((request) => request.owner === owner.id);
  if (!proofInputsVisible(fn, requests, homes, charge, mapping)) return [];
  const result: TypedStoreEnvelope[] = [];
  const literal = literalResolver(valueDefinitions(owner.blocks));
  for (const block of fn.blocks)
    for (const [index, i] of block.instructions.entries()) {
      if (!charge(1)) return [];
      const label = i.storeLabel;
      const access = label?.access;
      const construction = label?.construction;
      const proof = label?.range ?? stored?.get(i);
      const unchecked = label?.unboundedIndex;
      const place = label?.place;
      const sourceBlock = owner.blocks.find(
        (block) =>
          (access !== undefined && block.operations.includes(access.operation)) ||
          (construction !== undefined && block.operations.includes(construction)),
      );
      const occurrences = (fn.cycleBlocks ?? fn.observerBlocks)?.find(
        ([source]) => source === sourceBlock,
      )?.[1];
      if (
        (!proof && !candidates) ||
        !place ||
        (construction === undefined &&
          (!access || access.kind !== "typed" || access.operation.kind !== "store")) ||
        (proof
          ? !validTypedStoreRange(proof, place, label.byte)
          : !validTypedStoreDestination(source, place, label.byte) ||
            (unchecked !== undefined &&
              (unchecked.program !== source ||
                !validUnboundedStoreIndex(unchecked, place, label.byte) ||
                !validUnboundedStoreFormation(unchecked, label.formation, certificate)))) ||
        (construction === undefined
          ? access!.operation.span !== label.span ||
            access!.byte !== label.byte ||
            access!.place !== place
          : construction.span !== label.span) ||
        i.source !== label.span ||
        i.opcode !== "sta" ||
        (proof !== undefined && proof.program !== source) ||
        !sourceBlock ||
        !(occurrences ?? [sourceBlock.id]).includes(block.label) ||
        proof?.premises.some(
          (fact) =>
            !validFixedLoopFacts(fact) || fact.program !== source || fact.function !== owner,
        ) ||
        (proof !== undefined &&
          (!Number.isSafeInteger(proof.start) ||
            !Number.isSafeInteger(proof.end) ||
            proof.start < 0 ||
            proof.end < proof.start))
      )
        continue;
      const root = bindingIdentityKey(place.root);
      const globals = source.semantic.globals.filter(
        (global) => bindingIdentityKey(global.id) === root,
      );
      const global = globals.length === 1 ? globals[0] : undefined;
      const id = global === undefined ? undefined : bindingLabel("global", global.id);
      const data = program.data.find((data) => data.id === id);
      const start = program.cycleData?.find(([label]) => label === id)?.[1];
      const locals = own.filter(
        (request) => request.binding !== null && bindingIdentityKey(request.binding) === root,
      );
      const local = locals.length === 1 ? locals[0] : undefined;
      const home = local === undefined ? undefined : homes.get(local.id);
      const borrow =
        local?.storageClass === "parameter" && home ? borrows.get(home.address) : undefined;
      const backing =
        borrow?.range ??
        (data && start !== undefined
          ? { start, length: data.bytes.length }
          : local?.storageClass === "local" && home
            ? { start: home.address, length: home.bytes }
            : undefined);
      const window = proof === undefined ? selectedWindow(place, label.byte, literal) : undefined;
      if (
        !backing ||
        (proof === undefined && window === undefined) ||
        [backing, ...(backing.alternatives ?? [])].some(
          (range) =>
            !Number.isSafeInteger(range.start) ||
            !Number.isSafeInteger(range.length) ||
            range.start < 2 ||
            (proof?.end ?? window!.start + window!.length - 1) >= range.length ||
            range.start + range.length > 65536,
        )
      )
        continue;
      if (construction !== undefined || access?.recipe === "typed-indirect") {
        const region = storeRegion(label.formation, certificate.homes);
        if (
          i.mode !== "indirect-indexed-y" ||
          i.operand?.kind !== "absolute" ||
          !Number.isInteger(i.operand.value) ||
          i.operand.value < 0 ||
          i.operand.value > 254 ||
          !storeFormationMatches(block.instructions, index, label.formation, charge) ||
          ((construction !== undefined || (proof !== undefined && requiresStoreRegion(proof))) &&
            !region) ||
          (region !== undefined &&
            (!region.blocks.some((entry) => entry.label === block.label) ||
              resultRegionUpdates(region, program, charge) === null))
        )
          continue;
      } else {
        const indexMode =
          access?.recipe === "typed-indexed"
            ? `absolute-${access.indexRegister ?? "y"}`
            : undefined;
        const operand = i.operand;
        const address =
          operand?.kind === "absolute"
            ? operand.value
            : operand?.kind === "label" && operand.label === id && operand.addressByte === undefined
              ? backing.start + (operand.offset ?? 0)
              : undefined;
        const offset = (access?.displacement ?? 0) + (indexMode === undefined ? label.byte : 0);
        if (
          (indexMode === undefined
            ? !["absolute", "zero-page"].includes(i.mode)
            : i.mode !== indexMode) ||
          address !== backing.start + offset ||
          (indexMode !== undefined &&
            !storeFormationMatches(block.instructions, index, label.formation, charge))
        )
          continue;
      }
      const ranges = [backing, ...(backing.alternatives ?? [])].map((range) => ({
        start: range.start + (proof?.start ?? window!.start),
        length: proof === undefined ? window!.length : proof.end - proof.start + 1,
      }));
      const zeroFloor = proof === undefined ? undefined : typedStoreZeroFloor(proof);
      const widening =
        proof === undefined || zeroFloor === undefined ? undefined : proof.start - zeroFloor;
      const zeroRanges =
        widening === undefined
          ? []
          : ranges.map((range) => ({
              start: range.start - widening,
              length: range.length + widening,
            }));
      result.push({
        backing,
        block,
        instruction: i,
        range: { ...ranges[0]!, alternatives: ranges.slice(1) },
        ...(zeroRanges.length
          ? { zeroFloorRange: { ...zeroRanges[0]!, alternatives: zeroRanges.slice(1) } }
          : {}),
        premises: proof?.premises ?? [],
      });
    }
  return result;
}

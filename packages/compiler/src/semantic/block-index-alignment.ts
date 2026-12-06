import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { SemanticType } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import {
  mergeVicFetchRanges,
  vicConsumerAlignment,
  vicConsumerBytes,
  vicFieldAcceptsModuleStorage,
  vicFieldTransformOf,
} from "../target/vic-fetch.js";
import type { VicFetchRange, VicFieldTransform } from "../target/vic-fetch.js";
import {
  CHARSET_FIELD,
  keepsStartupVicAccess,
  publishedCharsetStep,
} from "./block-index-charset.js";
import type {
  MemoryWriteOperation,
  PlatformOperation,
  SemanticBlock,
  SemanticFunction,
  SemanticGlobal,
  SemanticOperation,
  SemanticPlace,
  TerminalRamPlacementCheck,
  ValueId,
} from "./operations.js";
import { collectSelectorReach } from "./block-index-consumers.js";
import { scanProgram } from "./block-index-program.js";
import type { ProgramWalk, ScannedBody } from "./block-index-program.js";
import { ENUMERATED_ELEMENT_LIMIT, FETCHED_BYTES } from "./block-index-selector.js";
import { VIC_BANK_BYTES } from "../target/vic-fetch.js";
import type { ProvedPlace, SelectorReach } from "./block-index-selector.js";
import { constantValue, staticPlaceOffset } from "./block-index-values.js";
import type { Definitions } from "./block-index-values.js";
import {
  addressOperation,
  highByteOperand,
  lowByteOperand,
  throughWidening,
} from "./block-index-values.js";

/** One storage use that requires a stronger alignment than the declaration states. */
interface AlignmentDemand {
  /** Required first-byte alignment for the effective address. */
  readonly align: number;
  /** Static byte offset from the module object's first byte. */
  readonly offset: number;
  /**
   * Runs the video chip fetches because of this use, empty when nothing proves
   * the chip receives the block number at all.
   */
  readonly fetched: readonly VicFetchRange[];
  /** Whether the block this use selects is decided at run time. */
  readonly runtimeSelected: boolean;
  /** Whether this use left along a route the consumer proof does not follow. */
  readonly unfollowed: boolean;
  /**
   * The VIC field a capability declared, or undefined when the demand was
   * inferred from address arithmetic. A declared demand holds at an address the
   * author chose; an inferred one leaves that address exactly as written.
   */
  readonly field?: VicFieldTransform;
  /** A following charset slot may improve placement, but cannot require a new refusal. */
  readonly forwardCharset?: true;
  /** The block-index expression this use was recognized from. */
  readonly span: SourceSpan;
}

/**
 * Region that keeps an object both inside the VIC bank and clear of the
 * character-ROM window the chip reads instead of RAM.
 */
const VIC_VISIBLE_REGION = "c64.vic.bank0-ram";

/** Regions that already satisfy the VIC, so a stated one is strengthened rather than refused. */
const VIC_REGIONS: ReadonlySet<string> = new Set(["c64.vic.bank0", VIC_VISIBLE_REGION]);

/**
 * Whether one value reaches a larger arithmetic expression, including through
 * value-preserving conversions such as `word(hi(...) * 4)`.
 */
function usedByBinary(
  value: ValueId,
  blocks: readonly SemanticBlock[],
  definitions: Definitions,
): boolean {
  for (const block of blocks) {
    for (const operation of block.operations) {
      if (operation.kind === "binary" && (operation.left === value || operation.right === value))
        return true;
      if (
        operation.kind === "convert" &&
        operation.operand === value &&
        operation.conversion !== "truncate" &&
        usedByBinary(operation.result, blocks, definitions)
      )
        return true;
    }
  }
  return false;
}

/** One half of a complete `hi * 4 + lo >> 6` block selector. */
type SelectorSide = { readonly high: boolean; readonly address: ValueId };

/** Classify one operand of `+` as the high or low half of a complete selector. */
function selectorSide(value: ValueId, definitions: Definitions): SelectorSide | null {
  const operation = throughWidening(value, definitions);
  if (operation?.kind !== "binary") return null;
  const right = constantValue(definitions.get(operation.right), definitions);
  if (operation.operator === "*") {
    if (right === 4) {
      const high = highByteOperand(operation.left, definitions);
      if (high !== null) return { high: true, address: high };
    }
    if (constantValue(definitions.get(operation.left), definitions) === 4) {
      const high = highByteOperand(operation.right, definitions);
      if (high !== null) return { high: true, address: high };
    }
    return null;
  }
  if (operation.operator === ">>" && right === 6) {
    const low = lowByteOperand(operation.left, definitions);
    return low === null ? null : { high: false, address: low };
  }
  return null;
}

/**
 * Recognize the complete 14-bit selector `hi(address) * 4 + (lo(address) >> 6)`.
 * It is a correct block number at any 64-byte-aligned address; it does not need
 * the 256-byte alignment a standalone `hi * 4` requires.
 */
function completeSelector(operation: SemanticOperation, definitions: Definitions): ValueId | null {
  if (operation.kind !== "binary" || operation.operator !== "+") return null;
  const left = selectorSide(operation.left, definitions);
  const right = selectorSide(operation.right, definitions);
  if (left === null || right === null || left.high === right.high) return null;
  const leftAddress = addressOperation(left.address, definitions);
  const rightAddress = addressOperation(right.address, definitions);
  if (leftAddress === undefined || rightAddress === undefined) return null;
  if (bindingIdentityKey(leftAddress.place.root) !== bindingIdentityKey(rightAddress.place.root))
    return null;
  const leftOffset = staticPlaceOffset(leftAddress.place, definitions);
  const rightOffset = staticPlaceOffset(rightAddress.place, definitions);
  if (leftOffset === null || rightOffset === null || leftOffset !== rightOffset) return null;
  return left.address;
}

/**
 * Recognize one block-index expression.
 *
 * Division and shift forms directly produce a 64-byte block number. A
 * standalone `hi(address) * 4` discards the low address byte and therefore
 * needs 256-byte alignment. When that product is itself an operand of a larger
 * expression, it does not prove a standalone block number; leave it alone so
 * an ordinary combined selector is not over-aligned.
 */
function blockDemand(
  operation: SemanticOperation,
  definitions: Definitions,
  blocks: readonly SemanticBlock[],
): { readonly align: number; readonly address: ValueId } | null {
  if (operation.kind !== "binary") return null;
  const right = constantValue(definitions.get(operation.right), definitions);
  if (operation.operator === "/" && right === 64) return { align: 64, address: operation.left };
  if (operation.operator === ">>" && right === 6) return { align: 64, address: operation.left };
  if (operation.operator !== "*") return null;
  if (usedByBinary(operation.result, blocks, definitions)) return null;
  const leftHigh = highByteOperand(operation.left, definitions);
  if (right === 4 && leftHigh !== null) return { align: 256, address: leftHigh };
  const left = constantValue(definitions.get(operation.left), definitions);
  const rightHigh = left === 4 ? highByteOperand(operation.right, definitions) : null;
  return rightHigh === null ? null : { align: 256, address: rightHigh };
}

/**
 * Prove the effective byte offset of one addressed place for a required
 * alignment. A runtime index is admitted only when its element stride is a
 * multiple of the alignment and the static prefix/suffix remains aligned, so
 * every selected element preserves the demand.
 *
 * The returned offset describes one address, and a runtime step means the
 * program may address any element rather than that one, which is why the caller
 * is told the difference: an offset proved for alignment is not a statement
 * about which bytes are fetched.
 */
function placeAlignment(
  place: SemanticPlace,
  align: number,
  definitions: Definitions,
): ProvedPlace | null {
  let type: SemanticType | undefined = place.rootType;
  let offset = 0;
  const selected: { stride: number; length: number }[] = [];
  for (const step of place.path) {
    if (step.kind === "field") {
      if (type?.kind !== "struct") return null;
      const field = type.fields.find(({ name }) => name === step.name);
      if (field === undefined) return null;
      offset += field.offset;
      type = field.type;
      continue;
    }
    if (type?.kind !== "array") return null;
    const stride = semanticTypeSize(type.element);
    const index = constantValue(definitions.get(step.value), definitions);
    if (index === null) {
      if (stride % align !== 0) return null;
      selected.push({ stride, length: type.length });
    } else {
      if (index < 0 || index >= type.length) return null;
      offset += stride * index;
    }
    type = type.element;
  }
  // A runtime contribution is `index * stride`; the remaining static offset must
  // already be a multiple of the demand. The stride check above proves the rest.
  if (selected.length > 0 && offset % align !== 0) return null;
  return offset % align === 0
    ? { offset, selected: Object.freeze(selected.map((step) => Object.freeze(step))) }
    : null;
}

/**
 * Every byte offset of one object a proved place can address.
 *
 * A runtime index addresses any declared element of its dimension, so the
 * offsets are enumerated rather than collapsed: two sheets selected by an index
 * need their own two blocks reachable, not the sixteen kilobytes between and
 * around them. Enumeration stops at a bound beyond which the list stops being
 * cheaper than the span it covers, and the span is used instead.
 */
function addressableOffsets(proved: ProvedPlace, size: number): readonly number[] {
  let offsets = [proved.offset];
  for (const step of proved.selected) {
    const widened: number[] = [];
    for (const base of offsets)
      for (let index = 0; index < step.length; index += 1) widened.push(base + index * step.stride);
    if (widened.length > ENUMERATED_ELEMENT_LIMIT) return [];
    offsets = widened;
  }
  return offsets.filter((offset) => offset >= 0 && offset < size);
}

/**
 * Functions nothing in the program can enter.
 *
 * This over-approximates liveness on purpose: a function is treated as live
 * unless it is provably unreachable — never called, never address-taken, and not
 * the entry. Being wrong that way keeps a demand that was already being kept,
 * while the opposite error would drop one and leave a sprite reading character
 * ROM. The complete reachability closure is computed after this pass runs, which
 * is why this answers the narrower question it can answer here.
 *
 * It is used only for a declared demand. An inferred one keeps its existing
 * behaviour, so no object moves because of this.
 *
 * Every body that startup or the program can run has to be looked in, not only
 * the function bodies. A module initializer runs before the entry and is a body
 * of its own, so `let b: byte = blk();` enters `blk` and `let f: fn(): byte =
 * &blk;` takes its address with nothing about either appearing inside any
 * function. Missing those is the error this is written to avoid: the function
 * would look unreachable, its declared demand would be dropped, and the sprite
 * it publishes would be left wherever layout found room.
 */
function definitelyUnreachable(
  functions: readonly SemanticFunction[],
  globals: readonly SemanticGlobal[],
  entry: BindingId | undefined,
): ReadonlySet<string> {
  // Without the entry, the program's one guaranteed-live function is unknown,
  // and so is every function only it calls. Naming nothing unreachable is the
  // only answer that cannot drop a demand; the gate simply does not apply.
  if (entry === undefined) return new Set<string>();
  const entered = new Set<string>([bindingIdentityKey(entry)]);
  for (const blocks of [...functions.map((fn) => fn.blocks), ...globals.map((g) => g.blocks)]) {
    for (const block of blocks) {
      for (const operation of block.operations) {
        if (operation.kind === "call") entered.add(bindingIdentityKey(operation.callee));
        if (operation.kind === "function-address")
          entered.add(bindingIdentityKey(operation.function));
      }
    }
  }
  return new Set(
    functions.map((fn) => bindingIdentityKey(fn.id)).filter((key) => !entered.has(key)),
  );
}

/**
 * State what one VIC field capability requires of the object it was handed.
 *
 * The arithmetic form has to prove the video chip receives its number, because
 * `lo(&x / 64)` is also an ordinary expression and charging every one of them
 * would constrain code the hardware never reads. A capability carries no such
 * ambiguity: naming it is the author asking for a field the chip reads, so the
 * demand is its contract and is stated unconditionally.
 *
 * A sprite block can be followed through the selector walk. A displaced
 * charset field has its own slot width and is checked at the register write.
 */
function recordFieldDemand(
  operation: PlatformOperation,
  field: VicFieldTransform,
  body: ScannedBody,
  walk: ProgramWalk,
  record: (
    addressValue: ValueId,
    align: number,
    reach: SelectorReach,
    selector: SemanticOperation,
    footprint: number,
    field: VicFieldTransform,
  ) => void,
): void {
  if (!vicFieldAcceptsModuleStorage(field)) return;
  const argument = operation.arguments[0];
  if (argument === undefined) return;
  const reach: SelectorReach = {
    selector: operation,
    displacements: new Set([0]),
    runtimeSelected: false,
    escaped: false,
    terminalRamWrites: [],
  };
  if (field === "vic-sprite-block" && operation.result !== null)
    collectSelectorReach(operation.result, body, walk, reach);
  record(argument, vicConsumerAlignment(field), reach, operation, vicConsumerBytes(field), field);
}

/**
 * Constrain the extra slot only if it is completely inside the same automatic array.
 *
 * The capability still validates its original slot. If both slots fit in the
 * VIC bank, the proved step cannot wrap the charset bits into the screen bits.
 */
function displacedCharsetDemand(
  write: MemoryWriteOperation,
  block: SemanticBlock,
  index: number,
  definitions: Definitions,
  objects: ReadonlyMap<string, SemanticGlobal>,
): { readonly key: string; readonly demand: AlignmentDemand } | null {
  const selected = publishedCharsetStep(write, block, index, definitions);
  if (selected === null) return null;
  const address = addressOperation(selected.address, definitions);
  if (address === undefined || address.place.asset !== undefined) return null;
  const key = bindingIdentityKey(address.place.root);
  const object = objects.get(key);
  if (object?.type.kind !== "array" || object.placement?.at != null) return null;

  const original = staticPlaceOffset(address.place, definitions);
  const align = vicConsumerAlignment(CHARSET_FIELD);
  if (original === null || original >= VIC_BANK_BYTES || original % align !== 0) return null;
  const forward = selected.direction === "forward";
  const offset = forward ? original + align : original - align;
  const bytes = vicConsumerBytes(CHARSET_FIELD);
  if (offset < 0 || offset + bytes > semanticTypeSize(object.type)) return null;
  if (forward && offset + bytes > VIC_BANK_BYTES) return null;
  return {
    key,
    demand: {
      align,
      offset,
      fetched: [{ offset, bytes }],
      runtimeSelected: false,
      unfollowed: false,
      field: CHARSET_FIELD,
      ...(forward ? { forwardCharset: true as const } : {}),
      span: write.span,
    },
  };
}

/**
 * Record the alignment a module object needs when its address is used as a
 * block index.
 *
 * The pass strengthens placement only; it states demands and never emits a
 * diagnostic itself. A runtime index and a structural field offset that root
 * alignment cannot express are left exactly as written, so ordinary address
 * arithmetic keeps compiling untouched.
 *
 * Two separate demands come out of one block index, and both are stated on the
 * object rather than checked here. Alignment decides where the block begins.
 * Visibility decides whether the chip can read those bytes at all: the VIC
 * fetches only inside its own bank, and inside one window of that bank it reads
 * character ROM instead of the RAM underneath. An object the compiler places
 * itself must satisfy both, because nothing else in the program asked for that
 * address — choosing a home the hardware cannot reach is this pass's own fault.
 *
 * Two routes reach this pass and they carry different authority. Address
 * arithmetic produces an **inferred** demand, and visibility is proved only
 * where the video chip provably receives the value — the proof crossing function
 * boundaries, because computing a block number in a helper and publishing the
 * result is ordinary style, so a value handed back by a return is followed into
 * every call site that receives it. Naming a VIC field capability produces a
 * **declared** demand: the author asked for a field the chip reads, so nothing
 * has to be proved about the consumer and the requirement holds at an address
 * they chose as well as at one the compiler picked.
 *
 * An explicit address is the author's contract where the demand was inferred,
 * and is left exactly as written including one that is misaligned or outside the
 * bank. Reporting those would have to be a warning, since the program is
 * accepted today and the acceptance is pinned; no warning contract for a
 * hardware advisory exists yet, so the silence is tracked rather than fixed
 * here. A declared demand is reported, because refusing is already what the
 * capability does for a constant address.
 *
 * @param functions Function bodies to scan, which also supply every call site.
 * @param globals Module objects whose placement may be strengthened, and whose
 *   initializer bodies are scanned alongside the functions.
 * @param entry Selected entry point, when known.
 * @param cpuId Selected CPU, required to use CPU-specific selector identities.
 * @param terminalRamWrites Collect source routes still requiring final placement proof.
 *   Without a collector, raw terminal stores keep the conservative visibility demand.
 * @param hasResidentAssets Whether separate asset placement may occupy raw CPU addresses.
 * @returns The globals with any proved alignment demand applied.
 */
export function alignBlockIndexStorage(
  functions: readonly SemanticFunction[],
  globals: readonly SemanticGlobal[],
  entry?: BindingId,
  cpuId?: CpuFacts["id"],
  terminalRamWrites?: TerminalRamPlacementCheck[],
  hasResidentAssets = true,
): readonly SemanticGlobal[] {
  const byKey = new Map(globals.map((global) => [bindingIdentityKey(global.id), global] as const));
  const unreachable = definitelyUnreachable(functions, globals, entry);
  const demands = new Map<string, AlignmentDemand[]>();
  const addDemand = (key: string, demand: AlignmentDemand): void => {
    const known = demands.get(key);
    if (known === undefined) demands.set(key, [demand]);
    else known.push(demand);
  };
  const walk = scanProgram(functions, globals, cpuId, hasResidentAssets);
  let stableVicAccess: boolean | undefined;
  let stableForwardVicAccess: boolean | undefined;
  const scan = (body: ScannedBody): void => {
    const { blocks, definitions } = body;
    const mayExecute = body.owner === null || !unreachable.has(body.owner);
    const record = (
      addressValue: ValueId,
      align: number,
      reach: SelectorReach,
      selector: SemanticOperation,
      footprint: number = FETCHED_BYTES,
      field?: VicFieldTransform,
    ): void => {
      const address = addressOperation(addressValue, definitions);
      if (address === undefined || address.place.asset !== undefined) return;
      const key = bindingIdentityKey(address.place.root);
      const object = byKey.get(key);
      if (object === undefined) return;
      const proved = placeAlignment(address.place, align, definitions);
      if (proved === null) return;
      const size = semanticTypeSize(object.type);
      const region = object.placement?.region ?? null;
      if (reach.terminalRamWrites.length > 0 && terminalRamWrites === undefined) {
        reach.escaped = true;
      }
      // When another use already keeps the whole-object fallback, or the
      // declaration ignores inferred visibility, this exception buys nothing.
      if (
        !reach.escaped &&
        !reach.runtimeSelected &&
        !object.zeropage &&
        (field !== undefined || object.placement?.at == null) &&
        (region === null || VIC_REGIONS.has(region))
      ) {
        terminalRamWrites?.push(...reach.terminalRamWrites);
      }
      const published = reach.displacements.size > 0 || reach.runtimeSelected || reach.escaped;
      // An index chooses between the declared elements of its dimension, and a
      // displacement read at run time chooses between every block of the
      // object. Either way the chip may read any of them, so all of them are
      // demanded; shrinking to the one a static prefix happens to name would
      // leave the rest where the chip cannot see them.
      const addressable = addressableOffsets(proved, size);
      const runtimeSelected = reach.runtimeSelected || proved.selected.length > 0;
      const fetched: VicFetchRange[] = [];
      if (!published) {
        // Nothing proves the chip receives this number, so nothing is demanded.
      } else if (reach.runtimeSelected || reach.escaped || addressable.length === 0) {
        // Past the enumeration bound, with the block chosen by arithmetic
        // nothing here can evaluate, or with the number gone somewhere this
        // proof does not follow, the whole object is the honest demand.
        fetched.push({ offset: 0, bytes: size });
      } else {
        // A displacement names another block of the same object, and the chip
        // wraps within its own bank, so one delivered number names exactly one
        // position: the residue of the offset modulo the bank. That is what
        // makes `block - 1` work, since it arrives here as 255 blocks forward
        // and the residue brings it back one block. An object-relative offset a
        // whole bank further on is never the position fetched, and an offset
        // past the object's end belongs to whatever is placed there.
        for (const base of addressable)
          for (const blocks of reach.displacements) {
            const offset = (base + blocks * FETCHED_BYTES) % VIC_BANK_BYTES;
            if (offset >= size) continue;
            fetched.push({ offset, bytes: Math.min(footprint, size - offset) });
          }
      }
      addDemand(key, {
        align,
        offset: proved.offset,
        fetched,
        runtimeSelected,
        unfollowed: reach.escaped,
        ...(field === undefined ? {} : { field }),
        span: selector.span,
      });
    };
    for (const block of blocks) {
      for (const [index, operation] of block.operations.entries()) {
        const field =
          operation.kind === "platform" ? vicFieldTransformOf(operation.capability) : null;
        if (field !== null && operation.kind === "platform") {
          // A body nothing can enter hands nothing to the chip, so it declares
          // nothing either. Stating a declared demand from one would refuse an
          // explicitly placed object over a field the program never computes.
          if (mayExecute) recordFieldDemand(operation, field, body, walk, record);
          continue;
        }
        if (mayExecute && cpuId === "nmos6510" && operation.kind === "memory-write") {
          const extra = displacedCharsetDemand(operation, block, index, definitions, byKey);
          if (extra?.demand.forwardCharset === true) {
            stableForwardVicAccess ??= keepsStartupVicAccess(functions, globals, walk, true);
            if (stableForwardVicAccess) addDemand(extra.key, extra.demand);
          } else if (extra !== null) {
            stableVicAccess ??= keepsStartupVicAccess(functions, globals, walk);
            if (stableVicAccess) addDemand(extra.key, extra.demand);
          }
        }
        const complete = completeSelector(operation, definitions);
        const demand =
          complete === null
            ? blockDemand(operation, definitions, blocks)
            : { align: 64, address: complete };
        if (demand === null) continue;
        // The block number this operation computes is what a consumer receives,
        // so the proof that the video chip is the consumer starts from it — and
        // only once a block index has actually been recognized, so an ordinary
        // expression never pays for the search.
        const produced = "result" in operation ? operation.result : null;
        const reach: SelectorReach = {
          selector: operation,
          displacements: new Set(),
          runtimeSelected: false,
          escaped: false,
          terminalRamWrites: [],
        };
        if (produced !== null && produced !== undefined)
          collectSelectorReach(produced, body, walk, reach);
        record(demand.address, demand.align, reach, operation);
      }
    }
  };
  for (const body of walk.bodies) scan(body);
  if (demands.size === 0) return globals;
  return Object.freeze(
    globals.map((global) => {
      const required = demands.get(bindingIdentityKey(global.id));
      if (required === undefined) return global;
      const placement = global.placement;
      // A zero-page object is addressed below $0100, which the VIC always sees,
      // and its home is chosen by a different allocator.
      if (global.zeropage === true) return global;
      const fixedAddress = placement?.at !== null && placement?.at !== undefined;
      // An explicit address is the author's contract where the demand was only
      // inferred: an explicitly placed block is accepted as written today even
      // when it is misaligned or outside the bank, so reporting it would have to
      // be a warning and no contract for one exists yet.
      //
      // A demand a capability declared is the opposite. The author asked for a
      // field the chip reads, so the requirement holds at the address they chose
      // as much as at one the compiler picked — and refusing is available here,
      // because that is already what the capability does for a constant address.
      // Stating the runs is how the base address stops being the only thing
      // checked: a block one past a base that only just clears the window is
      // otherwise fetched from character ROM in silence.
      const declared = required.filter((demand) => demand.field !== undefined);
      if (fixedAddress && declared.length === 0) return global;
      const stated = placement?.region ?? null;
      let align = placement?.align ?? 1;
      const fetched: VicFetchRange[] = [];
      const forwardCharset: VicFetchRange[] = [];
      let origin: SourceSpan | null = null;
      let runtimeSelected = false;
      let unfollowed = false;
      for (const demand of fixedAddress ? declared : required) {
        if (demand.forwardCharset === true) {
          // The original field already contributes alignment and its required
          // slot. Keep this extra run out of the acceptance baseline.
          forwardCharset.push(...demand.fetched);
          continue;
        }
        // Every published use contributes its own runs. Satisfying one says
        // nothing about another, so they accumulate rather than replace: a
        // second sprite published from the same sheet is a second run the chip
        // reads, at a different offset.
        if (demand.fetched.length > 0) {
          fetched.push(...demand.fetched);
          origin ??= demand.span;
          runtimeSelected ||= demand.runtimeSelected;
          unfollowed ||= demand.unfollowed;
        }
        // Root alignment can only express a demand whose static offset is a
        // multiple of it, and it cannot express anything at all about an address
        // the author fixed. Leave both shapes exactly as written.
        if (fixedAddress || demand.offset % demand.align !== 0) continue;
        align = Math.max(align, demand.align);
      }
      // An object reached by both routes keeps the weaker claim. Naming the
      // capability while dropping the inference would tell an author their
      // arithmetic was a declared requirement, and the span can point at either.
      const contributing = fixedAddress ? declared : required;
      const field = contributing.every((demand) => demand.field !== undefined)
        ? contributing.find((demand) => demand.field !== undefined)?.field
        : undefined;
      // A region naming some other home is the author's deliberate choice, and
      // a stated one already constrains the whole object, so the inferred runs
      // are attached only where they do not argue with what was written.
      const inferred =
        fetched.length === 0 || origin === null || !(stated === null || VIC_REGIONS.has(stated))
          ? null
          : Object.freeze({
              ranges: mergeVicFetchRanges(fetched),
              ...(forwardCharset.length === 0
                ? {}
                : { forwardCharsetRanges: mergeVicFetchRanges(forwardCharset) }),
              span: origin,
              ...(runtimeSelected ? { runtimeSelected: true as const } : {}),
              ...(unfollowed ? { unfollowed: true as const } : {}),
              ...(field === undefined ? {} : { field }),
            });
      if (align === (placement?.align ?? 1) && inferred === null) return global;
      return Object.freeze({
        ...global,
        ...(inferred === null ? {} : { vicFetch: inferred }),
        placement: Object.freeze({
          at: placement?.at ?? null,
          align,
          noCross: placement?.noCross ?? null,
          region: stated,
        }),
      });
    }),
  );
}

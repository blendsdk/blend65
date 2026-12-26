import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import type {
  MachineInstruction,
  MachineObserverOrigin,
  MachineProgram,
  MachineStoreLabel,
} from "../machine/machine-types.js";
import { bindingLabel } from "../machine/lower-state.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import type { SemanticOperation, SemanticPlace } from "../semantic/operations.js";
import {
  addressFormedBindings,
  CONTROL_OPCODES,
  isExposed,
  isProtectedPlace,
  STORE_OPCODES,
} from "../storage/run-time-read-protection.js";
import type { StorageRange } from "../storage/storage-types.js";
import {
  isRestoration,
  isStatusCopy,
  neverRestores,
  omittedStatusCopy,
} from "./size-observer-dead-restoration.js";
import { failure } from "./size-observer-raw-layout.js";
import type { ResidualFailure } from "./size-observer-raw-layout.js";
import type { FinalObserverInput } from "./size-observers.js";
import { replaceFillEvents } from "./size-observer-fill-events.js";
import type { ProvedFills } from "./size-observer-fill-events.js";

/** One final layout as the observers see it. */
type FinalShared = FinalObserverInput["candidate"]["shared"];

/**
 * The refusal of a candidate whose stores to protected memory, raw accesses,
 * CPU-state changes or calls differ in order from the reference's. A build
 * that moved a store to protected memory past such an access on either side
 * rebuilds the pair keeping that order when it sees exactly this refusal.
 */
export const PROTECTED_ORDER_REFUSAL =
  "A run-time-address read could observe protected memory the candidate changes";

/**
 * The refusal of a store that may land on a byte such a read could find, while the lowering
 * recorded no destination for it. A private value on such a byte causes it.
 */
export const UNRECORDED_STORE_REFUSAL =
  "A store that may reach protected memory has no recorded destination";

/**
 * The refusal of a store that lands on such a byte although the lowering recorded another
 * destination. A private value on such a byte causes this one too.
 */
export const MISPLACED_STORE_REFUSAL =
  "A protected store does not write the byte its lowering recorded";

/** Render a source span as a stable key shared by both layouts. */
function spanKey(span: SourceSpan | null): string {
  return span === null ? "-" : `${span.sourceId}:${span.start}:${span.end}`;
}

/** Where one final layout put compiler-owned and declared objects. */
interface ProtectedLayout {
  /** Whether a range lies wholly in private memory and touches no protected home. */
  readonly isPrivate: (range: StorageRange) => boolean;
  /** Whether a range touches any home, declared object, asset or generated data. */
  readonly touchesObject: (range: StorageRange) => boolean;
  /** Every address this layout gave the object at a place's root. */
  readonly rootStarts: (place: SemanticPlace) => readonly number[];
}

/**
 * Split compiler-owned bytes into private and protected ranges. A home is
 * protected when it holds a declared local array or struct (its bytes can be
 * reached through a borrow) or a scalar whose address the program forms; every
 * other home, including a pointer to by-reference storage, and every
 * compiler-created data object, is private. Homes may overlay, so a range
 * counts as private only when it lies in a private range and touches no
 * protected home. Roots are found by their declaration, never by address, so
 * two objects sharing bytes at different times are never confused.
 */
function protectedLayout(
  shared: FinalShared,
  formed: ReadonlySet<string>,
  declared: ReadonlySet<string>,
): ProtectedLayout {
  const requests = new Map(
    shared.certificate.inventory.requests.map((request) => [request.id, request]),
  );
  const privateHomes: StorageRange[] = [];
  const protectedHomes: StorageRange[] = [];
  const bindingHomes = new Map<string, number[]>();
  for (const home of shared.certificate.certificate.homes) {
    const request = requests.get(home.requestId);
    if (request === undefined) continue;
    const range = { start: home.address, end: home.address + home.bytes - 1 };
    const aggregate = request.type?.kind === "array" || request.type?.kind === "struct";
    (isExposed(request, formed) ? protectedHomes : privateHomes).push(range);
    // A non-local aggregate home (a by-reference parameter) holds a pointer,
    // not the object, so a direct store into it never writes the object.
    if (request.binding !== null && (!aggregate || request.storageClass === "local")) {
      const key = bindingIdentityKey(request.binding);
      bindingHomes.set(key, [...(bindingHomes.get(key) ?? []), home.address]);
    }
  }
  // Compiler-created data, such as the startup save area, is generated like
  // code; declared module data and assets stay protected.
  const generated = new Set(
    shared.layout.program.data
      .filter(({ id }) => !declared.has(id) && !id.startsWith("asset."))
      .map(({ id }) => id),
  );
  const objects: StorageRange[] = [
    ...privateHomes,
    ...protectedHomes,
    ...shared.layout.intervals.filter(
      ({ id }) => declared.has(id) || generated.has(id) || id.startsWith("asset."),
    ),
  ];
  for (const interval of shared.layout.intervals)
    if (generated.has(interval.id)) privateHomes.push({ start: interval.start, end: interval.end });
  const intervals = new Map(shared.layout.intervals.map(({ id, start }) => [id, start]));
  return {
    isPrivate: (range) =>
      privateHomes.some(({ start, end }) => range.start >= start && range.end <= end) &&
      !protectedHomes.some(({ start, end }) => range.start <= end && range.end >= start),
    touchesObject: (range) =>
      objects.some(({ start, end }) => range.start <= end && range.end >= start),
    rootStarts: (place) => {
      const global = intervals.get(bindingLabel("global", place.root));
      const asset = place.asset === undefined ? undefined : intervals.get(`asset.${place.asset}`);
      return [
        ...(global === undefined ? [] : [global]),
        ...(asset === undefined ? [] : [asset]),
        ...(bindingHomes.get(bindingIdentityKey(place.root)) ?? []),
      ];
    },
  };
}

/** Byte offset of a place from its root when every step is a field, or null. */
function fieldOffset(place: SemanticPlace): number | null {
  let type = place.rootType;
  let offset = 0;
  for (const step of place.path) {
    if (step.kind !== "field" || type?.kind !== "struct") return null;
    const field = type.fields.find(({ name }) => name === step.name);
    if (field === undefined) return null;
    offset += field.offset;
    type = field.type;
  }
  return offset;
}

/**
 * The base address an access names in its instruction: the exact address of a
 * direct access, or the base of an indexed one. An access through a zero-page
 * pointer is `"pointer"`; its destination is a value the lowering computed.
 * Anything else is null.
 */
function addressedBase(
  instruction: MachineInstruction,
  labels: ReadonlyMap<string, number>,
): number | "pointer" | null {
  if (instruction.mode === "indirect-indexed-y" || instruction.mode === "indexed-indirect-x")
    return "pointer";
  const direct = [
    "absolute",
    "absolute-x",
    "absolute-y",
    "zero-page",
    "zero-page-x",
    "zero-page-y",
  ].includes(instruction.mode);
  const operand = instruction.operand;
  if (!direct) return null;
  if (operand?.kind === "absolute") return operand.value;
  if (
    operand?.kind !== "label" ||
    operand.addressByte !== undefined ||
    operand.transform !== undefined ||
    operand.addressTransform !== undefined
  )
    return null;
  const start = labels.get(operand.label);
  return start === undefined ? null : start + (operand.offset ?? 0);
}

/** A store whose lowering recorded the place and byte it writes. */
interface IdentifiedStore {
  /** Source span of the owning construct. */
  readonly span: SourceSpan;
  /** Object written, or null when it is reached only through the caller's result pointer. */
  readonly place: SemanticPlace | null;
  /** Offset from the place's root that a direct or indexed operand must name, when known. */
  readonly operand: number | null;
  /** Index register the lowering added to the operand, or null for a direct store. */
  readonly index: "x" | "y" | null;
  /** Whether the lowering may have written through a run-time pointer. */
  readonly pointer: boolean;
  /** Byte of the stored value. */
  readonly byte: number;
  /** Layout-free event key. */
  readonly key: string;
}

/** The index register an addressing mode adds to its operand, if any. */
function indexRegisterOf(mode: string): "x" | "y" | null {
  return mode.endsWith("-x") ? "x" : mode.endsWith("-y") ? "y" : null;
}

/**
 * Confirm that a labelled store addresses the byte its lowering recorded, in
 * this layout. A store through a pointer writes where the lowering's pointer
 * value says, which is trusted as the values written are, but only where the
 * lowering chose a pointer form. Any other store must use exactly the index
 * register its lowering chose, or none, and its operand must name exactly the
 * recorded address: the root plus the recorded displacement, with the byte
 * added for a direct store and left to the index for an indexed one (a word
 * element's high byte keeps the operand and advances the index). An unknown
 * object or displacement cannot be confirmed.
 */
function namesLabelledByte(
  instruction: MachineInstruction,
  labels: ReadonlyMap<string, number>,
  layout: ProtectedLayout,
  store: IdentifiedStore,
): boolean {
  const base = addressedBase(instruction, labels);
  if (base === "pointer") return store.pointer;
  const { place, operand } = store;
  if (base === null || place === null || operand === null) return false;
  if (indexRegisterOf(instruction.mode) !== store.index) return false;
  return layout.rootStarts(place).some((start) => start + operand === base);
}

/** The ordered events of every block, or the reason one store cannot be identified. */
type BlockEvents =
  | { readonly kind: "events"; readonly events: ReadonlyMap<string, readonly string[]> }
  | { readonly kind: "unidentified"; readonly detail: string; readonly site: SourceSpan | null };

/** Final code and data origins, exactly as layout placed them. */
function finalLabels(shared: FinalShared): ReadonlyMap<string, number> {
  const program = shared.layout.program;
  const labels = new Map(shared.layout.intervals.map(({ id, start }) => [id, start]));
  for (const fn of [program.startup, ...program.functions]) {
    const start = fn.origin ?? fn.blocks[0]?.origin;
    if (start !== undefined) labels.set(fn.id, start);
    for (const block of fn.blocks)
      if (block.origin !== undefined) labels.set(block.label, block.origin);
  }
  return labels;
}

/**
 * List, per machine block, the ordered events an access of an unproved
 * address could distinguish. Every store that can reach protected memory is
 * identified by the label its lowering recorded: the source operation and the
 * byte it moves, which keeps two encodings of the same byte equal while a
 * dropped, duplicated, redirected or moved byte differs. Where the
 * instruction names its address, that address must be the recorded byte in
 * this layout. Observed accesses also pin their opcode and mode. A store to a
 * fixed address outside every object (a hardware register) is identified by
 * that address. CPU-state changes and calls are kept as they occur. A store
 * that may reach protected memory and cannot be identified makes the
 * comparison impossible. Blocks keyed in `skip` belong to a separately proved
 * fill and are left out.
 */
function blockEvents(
  input: FinalObserverInput,
  shared: FinalShared,
  formed: ReadonlySet<string>,
  observed: ReadonlySet<SemanticOperation>,
  skip: ReadonlySet<string> = new Set(),
): BlockEvents | null {
  const program: MachineProgram = shared.layout.program;
  const labels = finalLabels(shared);
  const functions = new Set([program.startup, ...program.functions].map(({ id }) => id));
  const declared = new Set(
    input.checked.program.semantic.globals.map(({ id }) => bindingLabel("global", id)),
  );
  const layout = protectedLayout(shared, formed, declared);
  const globals = new Set(
    input.checked.program.semantic.globals.map(({ id }) => bindingIdentityKey(id)),
  );
  // Declared data, aggregates (reachable through a borrow) and scalars whose
  // address is formed are what a run-time-address read may find.
  const protectedPlace = (place: SemanticPlace) => isProtectedPlace(place, globals, formed);
  const cpu = input.checked.profile.cpu;
  const events = new Map<string, string[]>();
  const unidentified = (detail: string, site: SourceSpan | null): BlockEvents => ({
    kind: "unidentified",
    detail,
    site,
  });
  const dead = neverRestores(input);
  const omitted = dead ? omittedStatusCopy(input) : undefined;
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (block.origin === undefined) return null;
      if (skip.has(`${fn.id}\0${block.label}`)) continue;
      // Generated startup code saves and restores the firmware state the
      // program borrows; the startup equivalence proof covers it. Its source
      // initializer accesses are still compared.
      const generatedOnly = fn === program.startup;
      const unreachable = dead && generatedOnly && isRestoration(block);
      const list: string[] = [];
      let pc = block.origin;
      for (const [index, instruction] of block.instructions.entries()) {
        const form = `${instruction.opcode}:${instruction.mode}`;
        const writes = () => dataWrites(instruction, cpu, pc, labels);
        const origin = (instruction.observerOrigins ?? []).find(
          (candidate) =>
            (candidate.kind === "raw" || candidate.kind === "typed") && candidate.byte !== null,
        );
        const label = instruction.storeLabel;
        // A store the lowering identified: the place it names, the byte
        // offset from that place's root, and the layout-free event key.
        const identified = identifiedStore(origin, label);
        if (identified !== undefined) {
          const ranges = writes();
          const reaches = ranges === null || ranges.some((range) => !layout.isPrivate(range));
          // A store to a private object writes nothing a read can see, as long
          // as it stays in private memory; one with no place is a construction
          // into a compiler temporary or through the caller's result pointer.
          const exposed = identified.place === null ? reaches : protectedPlace(identified.place);
          if (exposed || reaches) {
            // The label vouches for where a pointer store lands, never for
            // whether the instruction stores at all.
            const stores =
              STORE_OPCODES.has(instruction.opcode) &&
              instruction.mode !== "accumulator" &&
              (ranges === null || ranges.length > 0);
            if (!stores || !exposed || !namesLabelledByte(instruction, labels, layout, identified))
              return unidentified(MISPLACED_STORE_REFUSAL, identified.span);
          }
          const watched = origin !== undefined && observed.has(origin.operation);
          if (exposed || reaches || watched)
            list.push(watched ? `${identified.key}:${form}` : identified.key);
        } else if (origin !== undefined && origin.byte !== null && observed.has(origin.operation)) {
          list.push(
            `${origin.kind}:${origin.operation.kind}:${spanKey(origin.operation.span)}:${origin.byte}:${form}`,
          );
        } else if (origin?.kind === "raw" && origin.byte !== null) {
          // A fixed address outside every object is the same in both layouts,
          // so it is part of the access; an object's address moves with it.
          const base = addressedBase(instruction, labels);
          const fixed =
            typeof base === "number" && !layout.touchesObject({ start: base, end: base })
              ? `@${base}`
              : "";
          list.push(
            `raw:${origin.operation.kind}:${spanKey(origin.operation.span)}:${origin.byte}${fixed}`,
          );
        } else if (
          CONTROL_OPCODES.has(instruction.opcode) ||
          (instruction.opcode === "nop" && instruction.source !== null)
        ) {
          // A generated status copy is one event, so a build with half of it differs. Generated
          // changes in the unreachable restoration never happen; the copy only feeds them.
          const copy = generatedOnly && isStatusCopy(instruction, block.instructions[index + 1]);
          if (!(unreachable && instruction.source === null) && instruction !== omitted)
            list.push(copy ? "cpu:status-copy" : `cpu:${instruction.opcode}`);
        } else if (instruction.opcode === "jsr" || instruction.opcode === "jmp") {
          const target =
            instruction.operand?.kind === "label" ? instruction.operand.label : undefined;
          list.push(`call:${target !== undefined && functions.has(target) ? target : "helper"}`);
        } else if (
          STORE_OPCODES.has(instruction.opcode) &&
          instruction.mode !== "accumulator" &&
          !(generatedOnly && instruction.source === null)
        ) {
          const ranges = writes();
          if (ranges === null || ranges.some((range) => !layout.isPrivate(range))) {
            if (ranges === null || ranges.some((range) => layout.touchesObject(range)))
              return unidentified(UNRECORDED_STORE_REFUSAL, instruction.source);
            const addresses = ranges.map(({ start, end }) => `${start}-${end}`).join(",");
            list.push(`fixed:${spanKey(instruction.source)}:${form}:${addresses}`);
          }
        }
        pc += instruction.cost.bytes;
      }
      const terminator = block.terminator;
      if (terminator.kind === "jump" && functions.has(terminator.target))
        list.push(`call:${terminator.target}`);
      events.set(`${fn.id}\0${block.label}`, list);
    }
  return { kind: "events", events };
}

/**
 * The store a lowering identified, with the addressing it chose: a typed
 * access by its recipe and recorded displacement, or a labelled scalar store,
 * construction or initializer by its place. Only a construction may reach its
 * object through a pointer (the caller's result pointer); scalar stores and
 * initializers address their object directly.
 */
function identifiedStore(
  origin: MachineObserverOrigin | undefined,
  label: MachineStoreLabel | undefined,
): IdentifiedStore | undefined {
  if (origin?.kind === "typed" && origin.operation.kind === "store" && origin.byte !== null) {
    const indexed = origin.recipe === "typed-indexed";
    const pointer = origin.recipe === "typed-indirect";
    return {
      span: origin.operation.span,
      place: origin.place ?? origin.operation.place,
      operand: pointer ? null : (origin.displacement ?? 0) + (indexed ? 0 : origin.byte),
      index: indexed ? (origin.indexRegister ?? "y") : null,
      pointer,
      byte: origin.byte,
      key: `typed:store:${spanKey(origin.operation.span)}:${origin.byte}`,
    };
  }
  if (origin !== undefined || label === undefined) return undefined;
  const offset = label.place === null ? null : fieldOffset(label.place);
  return {
    span: label.span,
    place: label.place,
    operand: offset === null ? null : offset + label.byte,
    index: null,
    pointer: label.kind === "aggregate",
    byte: label.byte,
    key: `label:${label.kind}:${spanKey(label.span)}:${label.byte}`,
  };
}

/** Every data byte range one store may write, or null when the decoder cannot bound it. */
function dataWrites(
  instruction: MachineInstruction,
  cpu: FinalObserverInput["checked"]["profile"]["cpu"],
  pc: number,
  labels: ReadonlyMap<string, number>,
): readonly StorageRange[] | null {
  const accesses = instructionAccessEnvelope({ cpu, instruction, pc, labels });
  if (accesses === null) return null;
  return accesses.flatMap(({ kind, role, ranges }) =>
    kind === "write" && role === "data" ? ranges : [],
  );
}

/**
 * Prove that accesses whose address is not proved in range observe and change
 * the same protected memory in the candidate as in the reference: raw reads of
 * a run-time address, and typed accesses whose unchecked index may leave its
 * object. Such a typed access keeps its exact instructions and its position
 * among protected stores; what it reaches outside its object carries no
 * guarantee, like the rest of compiler-chosen memory.
 *
 * Compiler-private homes, generated code and its layout, the hardware stack
 * and the addresses of unplaced data carry no guarantee towards such a read;
 * everything else does. Every reachable body, startup and interrupt entry is
 * compared, a superset of the bodies that can run while the read executes, so
 * a store to protected memory that one build defers, drops, holds in a
 * register or moves across a call or raw access is refused. Initial contents
 * of data present in both builds must also match. Values written by a matched
 * statement are those of the lowering, as for every other observer.
 *
 * @param input Checked source with its feasible reference and final candidate.
 * @param unknownReads Raw reads with no proved address range, and typed loads or stores whose
 * index is not proved inside its object.
 * @param fills The candidate's proved fills; their blocks are compared as fills.
 * @returns A rejection naming the first differing statement, or null when the proof closes.
 * @example const refused = protectedWriteFailure(input, new Set([read]), fills);
 */
export function protectedWriteFailure(
  input: FinalObserverInput,
  unknownReads: ReadonlySet<SemanticOperation>,
  fills: ProvedFills,
): ResidualFailure | null {
  const [read] = unknownReads;
  const site = read?.span ?? null;
  if (input.reference.kind !== "feasible")
    return failure("rejected", "A run-time-address read needs both actual layouts", site);
  const formed = addressFormedBindings(input.checked.program.semantic);
  const reference = blockEvents(input, input.reference.shared, formed, unknownReads);
  const candidate = blockEvents(input, input.candidate.shared, formed, unknownReads, fills.claimed);
  if (reference === null || candidate === null)
    return failure("error", "Final block origin is missing for a run-time-address read", site);
  for (const listed of [reference, candidate])
    if (listed.kind === "unidentified")
      return { ...failure("rejected", listed.detail, listed.site), sharedByte: true };
  if (reference.kind !== "events" || candidate.kind !== "events") return null;
  const replaced = replaceFillEvents(
    input,
    fills,
    reference.events,
    candidate.events,
    unknownReads,
  );
  if ("kind" in replaced) return failure("rejected", replaced.detail, replaced.site);
  const { before, after } = replaced;
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const expected = before.get(key) ?? [];
    const actual = after.get(key) ?? [];
    if (expected.length !== actual.length || expected.some((event, i) => event !== actual[i])) {
      return failure("rejected", PROTECTED_ORDER_REFUSAL, site);
    }
  }
  // Only declared data and assets are protected; startup save areas, load
  // units and other compiler-created tables are generated, like code.
  const declared = new Set(
    input.checked.program.semantic.globals.map((global) => bindingLabel("global", global.id)),
  );
  const referenceData = new Map(
    input.reference.shared.layout.program.data.map((object) => [object.id, object]),
  );
  for (const object of input.candidate.shared.layout.program.data) {
    if (!declared.has(object.id) && !object.id.startsWith("asset.")) continue;
    const original = referenceData.get(object.id);
    if (
      original !== undefined &&
      (original.bytes.length !== object.bytes.length ||
        original.bytes.some((byte, i) => byte !== object.bytes[i]))
    ) {
      return failure(
        "rejected",
        "A run-time-address read could observe changed initial data",
        site,
        object.id,
      );
    }
  }
  return null;
}

/**
 * Final origins of the candidate's code and data, and which of its ranges are
 * compiler-private: what a fill proof needs to place and judge its writes.
 * @param input Checked source with its reference and candidate.
 * @param shared One final layout of that candidate or reference.
 * @returns Final label origins and the private-range test of that layout.
 * @example const privacy = finalPrivacy(input, input.candidate.shared);
 */
export function finalPrivacy(
  input: FinalObserverInput,
  shared: FinalShared,
): {
  readonly labels: ReadonlyMap<string, number>;
  readonly isPrivate: (range: StorageRange) => boolean;
} {
  const declared = new Set(
    input.checked.program.semantic.globals.map(({ id }) => bindingLabel("global", id)),
  );
  return {
    labels: finalLabels(shared),
    isPrivate: protectedLayout(
      shared,
      addressFormedBindings(input.checked.program.semantic),
      declared,
    ).isPrivate,
  };
}

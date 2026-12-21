import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { semanticTypeSize, semanticTypesEqual } from "../frontend/semantic-type-relations.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import {
  constantPlaceOffset,
  literalResolver,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import type { SemanticOperation, SemanticPlace } from "../semantic/operations.js";
import type { SourceSpan } from "../project/types.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { StoredWriter } from "./entry-stored-writers.js";
import { storedAlternatives, storedDirectAddress } from "./entry-stored-writers.js";

/** Exact source span identity; containment never stands in for the construct itself. */
function sameSpan(left: SourceSpan, right: SourceSpan): boolean {
  return left.sourceId === right.sourceId && left.start === right.start && left.end === right.end;
}

/** The same root binding, root type and field/index path. */
function samePlace(left: SemanticPlace, right: SemanticPlace): boolean {
  return (
    bindingIdentityKey(left.root) === bindingIdentityKey(right.root) &&
    left.rootType !== undefined &&
    right.rootType !== undefined &&
    semanticTypesEqual(left.rootType, right.rootType) &&
    left.path.length === right.path.length &&
    left.path.every((part, index) => {
      const other = right.path[index]!;
      return part.kind === "field"
        ? other.kind === "field" && other.name === part.name
        : other.kind === "index" && other.value === part.value;
    })
  );
}

/**
 * Whether one emitted writer realizes this byte of an aggregate construction.
 *
 * A store of a record or array value is lowered as the construction's own byte
 * stores: they carry the construction's span, the object they build and the byte,
 * not the enclosing declaration or assignment. The relation is exact: the store's
 * value must be defined by that construction, the label must name the same place,
 * and the writer must address exactly this final byte.
 */
function constructionCovers(
  program: MachineProgram,
  writers: readonly StoredWriter[],
  store: Extract<SemanticOperation, { readonly kind: "store" }>,
  construction: SemanticOperation | undefined,
  byte: number,
  offset: number,
): boolean {
  if (construction?.kind !== "aggregate") return false;
  return writers.some(({ instruction }) => {
    const label = instruction.storeLabel;
    return (
      label?.kind === "aggregate" &&
      sameSpan(label.span, construction.span) &&
      label.place !== null &&
      samePlace(label.place, store.place) &&
      label.byte === offset &&
      instruction.opcode === "sta" &&
      ["absolute", "zero-page"].includes(instruction.mode) &&
      storedDirectAddress(program, instruction) === byte
    );
  });
}

/**
 * Whether a callee's authenticated result stores deliver this byte of a call's value.
 *
 * A record returned through the caller's object is written by the callee through its
 * hidden result pointer. Every arm of the exact call must deliver straight into the
 * stored place; a temporary followed by a copy is not this relation. For each arm a
 * result store of that callee, through that arm's pointer, must have an authenticated
 * envelope covering the byte.
 */
function deliveryCovers(
  program: MachineProgram,
  writers: readonly StoredWriter[],
  delivered: ReadonlyMap<MachineInstruction, LoopWriteRange>,
  store: Extract<SemanticOperation, { readonly kind: "store" }>,
  call: SemanticOperation | undefined,
  byte: number,
): boolean {
  if (call?.kind !== "call" && call?.kind !== "indirect-call") return false;
  const arms = program.cycleStorage?.resultBackings?.filter((arm) => arm.call.operation === call);
  return (
    arms !== undefined &&
    arms.length > 0 &&
    arms.every(
      (arm) =>
        arm.destination.kind === "place" &&
        samePlace(arm.destination.place, store.place) &&
        writers.some(({ fn, instruction }) => {
          const envelope = delivered.get(instruction);
          return (
            instruction.storeLabel?.result?.pointerRequestId === arm.pointerRequestId &&
            fn.sourceFunction !== undefined &&
            bindingIdentityKey(fn.sourceFunction) === bindingIdentityKey(arm.callee.function) &&
            envelope !== undefined &&
            storedAlternatives(envelope).some(
              (range) => byte >= range.start && byte < range.start + range.length,
            )
          );
        }),
    )
  );
}

/**
 * Whether every source write that may reach this byte has an emitted writer in the
 * inventory. A removed or unrecognized source writer is not evidence that the
 * binding has no writer, so an uncovered source write denies the byte.
 *
 * A plain store is covered by a writer that carries its typed access or span. A
 * store of an aggregate value is covered byte by byte by the construction's own
 * labelled stores, or by the callee's authenticated result stores when a call
 * delivers the value into the place. A raw memory write needs a recovered writer
 * for each byte.
 *
 * @param program Final placed program and its closed source.
 * @param writers Complete emitted writer inventory.
 * @param borrows Authenticated incoming slots, for stores through borrowed parameters.
 * @param delivered Authenticated destination envelopes, including result deliveries.
 * @param charge Shared finite proof-work budget.
 * @param byte Final address being read.
 * @example if (!storedSourceCovered(program, writers, borrows, envelopes, charge, 0x4000)) return;
 */
export function storedSourceCovered(
  program: MachineProgram,
  writers: readonly StoredWriter[],
  borrows: ReadonlyMap<string, ReadonlyMap<number, LoopBorrow>>,
  delivered: ReadonlyMap<MachineInstruction, LoopWriteRange>,
  charge: (amount: number) => boolean,
  byte: number,
): boolean {
  const source = program.cycleSource;
  if (!source) return false;
  for (const owner of source.semantic.functions) {
    const definitions = valueDefinitions(owner.blocks);
    const literal = literalResolver(definitions);
    for (const block of owner.blocks)
      for (const operation of block.operations) {
        if (!charge(1)) return false;
        if (operation.kind === "memory-write") {
          const recovered = writers.filter(
            ({ instruction }) =>
              instruction.opcode === "sta" &&
              (instruction.observerOrigins?.some(
                (origin) =>
                  origin.kind === "raw" && origin.operation === operation && origin.byte !== null,
              ) ||
                (instruction.source === operation.span &&
                  (instruction.mode === "indirect-indexed-y" ||
                    instruction.memory.some(
                      (effect) => effect.kind === "write" && effect.volatile,
                    )))),
          );
          if (recovered.length < operation.width) return false;
        }
        if (operation.kind !== "store") continue;
        const offset = constantPlaceOffset(operation.place, literal);
        const root = bindingIdentityKey(operation.place.root);
        const global = source.semantic.globals.find(
          (global) => bindingIdentityKey(global.id) === root,
        );
        const addresses: number[] = [];
        if (global) {
          const start = program.cycleData?.find(
            ([id]) => id === bindingLabel("global", global.id),
          )?.[1];
          if (start !== undefined) addresses.push(start);
        } else
          for (const request of program.certifiedStorage ?? []) {
            if (request.binding === null || bindingIdentityKey(request.binding) !== root) continue;
            const home = program.cycleStorage?.homes.find((home) => home.requestId === request.id);
            if (!home) return false;
            if (
              request.storageClass === "parameter" &&
              (request.type?.kind === "struct" || request.type?.kind === "array")
            ) {
              const actual = program.functions.filter((fn) => fn.sourceFunction === owner.id);
              for (const fn of actual) {
                const borrow = borrows.get(fn.id)?.get(home.address);
                if (!borrow) return false;
                addresses.push(...storedAlternatives(borrow.range).map((range) => range.start));
              }
            } else addresses.push(home.address);
          }
        const size =
          offset === null
            ? semanticTypeSize(operation.place.rootType ?? operation.type)
            : semanticTypeSize(operation.type);
        const start = addresses
          .map((address) => address + (offset ?? 0))
          .find((start) => byte >= start && byte < start + size);
        if (start === undefined) continue;
        if (
          !writers.some(
            ({ instruction }) =>
              instruction.storeLabel?.access?.operation === operation ||
              instruction.source === operation.span,
          ) &&
          (offset === null ||
            (!constructionCovers(
              program,
              writers,
              operation,
              definitions.get(operation.value),
              byte,
              byte - start,
            ) &&
              !deliveryCovers(
                program,
                writers,
                delivered,
                operation,
                definitions.get(operation.value),
                byte,
              )))
        )
          return false;
      }
  }
  return true;
}

import type { CompleteC64Layout } from "../artifacts/acme-validate.js";
import type { EvidenceRecord } from "../artifacts/evidence-types.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { StorageHome, StorageRequest } from "../storage/storage-types.js";
import { machineFunctionSegments, sameSpan } from "./debug-machine-ranges.js";

/** Describe one already-certified private memory home in the existing debug format. */
export function privateHomeAvailability(home: StorageHome): EvidenceRecord {
  return Object.freeze({
    kind: "available",
    pieces: Object.freeze([
      Object.freeze({
        kind: "memory",
        machine: Object.freeze({
          addressSpaceIndex: 0,
          start: home.address,
          end: home.address + home.bytes,
        }),
        valueOffset: 0,
        byteLength: home.bytes,
      }),
    ]),
  });
}

/** Locate the two final stores that read the captured local from A, never its reserved home. */
export function retainedByteCaptureLocations(
  machine: CompleteC64Layout["program"]["functions"][number],
  request: StorageRequest,
): readonly { readonly starts: readonly number[]; readonly availability: EvidenceRecord }[] | null {
  const proof = machine.retainedByteCapture;
  if (
    proof === undefined ||
    request.storageClass !== "local" ||
    request.bytes !== 1 ||
    request.owner !== machine.sourceFunction ||
    proof.binding !== request.binding
  )
    return null;
  const block = machine.blocks.find(({ label }) => label === proof.block);
  const [load, first, second] = block?.instructions ?? [];
  if (
    block?.origin === undefined ||
    block.instructions.length !== 3 ||
    load?.opcode !== "lda" ||
    first?.opcode !== "sta" ||
    second?.opcode !== "sta" ||
    !sameSpan(load.source, proof.spans[0]) ||
    !sameSpan(first.source, proof.spans[1]) ||
    !sameSpan(second.source, proof.spans[2])
  )
    throw new Error("Retained byte capture has no final instruction ranges");
  const firstPc = block.origin + load.cost.bytes;
  return [
    {
      starts: [firstPc, firstPc + first.cost.bytes],
      availability: {
        kind: "available",
        pieces: [{ kind: "register", register: "A", valueOffset: 0, byteLength: 1 }],
      },
    },
  ];
}

/**
 * Resolve the exact caller entries represented by an admitted Y-backed local.
 * Each instruction has its own debug segment, so the value is never published
 * before the transfer or at the instruction after the consuming store.
 * @param machine Final ordinary machine function with the retained local witness.
 * @param source Exact checked source function used to build debug segments.
 * @returns Instruction-entry PCs for call, immediate load and indexed store, or null.
 * @example const starts = retainedIndexDebugStarts(finalMain, checkedMain);
 */
export function retainedIndexDebugStarts(
  machine: CompleteC64Layout["program"]["functions"][number],
  source: SemanticFunction,
): readonly number[] | null {
  const proof = machine.retainedIndexLocal;
  if (proof === undefined || proof.transfer.source === null) return null;
  const block = machine.blocks.find(({ label }) => label === proof.block);
  const [transfer, call, load, use] = block?.instructions.slice(-4) ?? [];
  if (
    block?.origin === undefined ||
    transfer?.opcode !== "tay" ||
    !sameSpan(transfer.source, proof.transfer.source) ||
    call?.opcode !== "jsr" ||
    load?.opcode !== "lda" ||
    use?.opcode !== "sta" ||
    use.mode !== "absolute-y"
  )
    return null;
  const callPc = block.instructions
    .slice(0, -3)
    .reduce((pc, { cost }) => pc + cost.bytes, block.origin);
  const loadPc = callPc + call.cost.bytes;
  const usePc = loadPc + load.cost.bytes;
  const end = usePc + use.cost.bytes;
  if (
    machine.blocks.some(
      (other) =>
        other !== block &&
        other.origin !== undefined &&
        other.origin >= callPc &&
        other.origin < end,
    )
  )
    return null;
  const starts = [callPc, loadPc, usePc];
  const ends = [loadPc, usePc, end];
  try {
    const segments = machineFunctionSegments(machine, source);
    return starts.every(
      (start, index) =>
        segments.filter((segment) => segment.start === start && segment.end === ends[index])
          .length === 1,
    )
      ? starts
      : null;
  } catch {
    // A candidate that cannot map to the existing debug ranges may still use
    // the original spilled representation.
    return null;
  }
}

/**
 * Describe the exact conditional-capture byte leaf using final instruction PCs.
 *
 * Conservative SFA interference lifetime is not proof that a home was written.
 * This one finite shape has a fresh load/N-branch, a STA/JSR/LDA call arm and
 * a shared byte RTS. The bypass never stores, so the return value is in A on
 * both predecessors, not necessarily in memory. Identify the declaration by
 * its binding and retained source spans as well as its certified home; physical
 * address equality alone would confuse legitimate storage overlays.
 * No control-flow availability analysis or new sidecar fields are introduced.
 * @param machine The final bound and laid-out function, including empty aliases.
 * @param source The original semantic body retaining declaration/read ownership.
 * @param request The existing declared-local storage demand.
 * @param home Its certified one-byte physical home.
 * @returns Existing availability groups with exact instruction-entry PCs, or null.
 */
export function capturedByteLocations(
  machine: CompleteC64Layout["program"]["functions"][number],
  source: Pick<SemanticFunction, "blocks" | "source">,
  request: StorageRequest,
  home: StorageHome,
): readonly { readonly starts: readonly number[]; readonly availability: EvidenceRecord }[] | null {
  if (
    request.storageClass !== "local" ||
    request.binding === null ||
    request.bytes !== 1 ||
    home.bytes !== 1 ||
    (request.domain !== undefined && request.domain !== "main") ||
    request.activationRoot !== undefined ||
    machine.blocks.length !== 4
  )
    return null;
  const guard = machine.blocks[0]!;
  const called = machine.blocks.find((block) => block.instructions.length === 3);
  const returned = machine.blocks.find(
    (block) => block.instructions.length === 0 && block.terminator.kind === "return",
  );
  const bypass = machine.blocks.find(
    (block) => block !== guard && block !== called && block !== returned,
  );
  if (
    guard.instructions.length !== 1 ||
    guard.terminator.kind !== "branch" ||
    !["bmi", "bpl"].includes(guard.terminator.opcode) ||
    called === undefined ||
    returned === undefined ||
    bypass === undefined ||
    called === guard ||
    guard.origin === undefined ||
    called.origin === undefined ||
    returned.origin === undefined ||
    bypass.instructions.length !== 0 ||
    (bypass.terminator.kind !== "jump" && bypass.terminator.kind !== "fallthrough") ||
    bypass.terminator.target !== returned.label ||
    (called.terminator.kind !== "jump" && called.terminator.kind !== "fallthrough") ||
    called.terminator.target !== returned.label
  )
    return null;
  const targets = [guard.terminator.target, guard.terminator.fallthrough];
  if (
    !targets.includes(called.label) ||
    !targets.some((target) => target === bypass.label || target === returned.label)
  )
    return null;
  const load = guard.instructions[0]!;
  const [store, call, reload] = called.instructions;
  /** Match the already-certified byte and a private access, not an arbitrary equal address. */
  const readsHome = (instruction: typeof store, opcode: string): boolean =>
    instruction?.opcode === opcode &&
    ["absolute", "zero-page"].includes(instruction.mode) &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === home.address &&
    instruction.memory.length === 0;
  if (
    load.opcode !== "lda" ||
    !["absolute", "zero-page"].includes(load.mode) ||
    load.memory.length !== 1 ||
    load.memory[0]!.kind !== "read" ||
    load.memory[0]!.width !== 1 ||
    !load.memory[0]!.volatile ||
    !readsHome(store, "sta") ||
    !readsHome(reload, "lda") ||
    store === undefined ||
    reload === undefined ||
    call?.opcode !== "jsr" ||
    call.mode !== "absolute" ||
    call.operand?.kind !== "label" ||
    call.memory.length !== 0
  )
    return null;
  const binding = bindingIdentityKey(request.binding);
  const operations = source.blocks.flatMap((block) => block.operations);
  const declarations = operations.filter(
    (operation) =>
      operation.kind === "store" &&
      operation.place.path.length === 0 &&
      bindingIdentityKey(operation.place.root) === binding &&
      sameSpan(store.source, operation.span),
  );
  const declaration = declarations[0];
  if (declarations.length !== 1 || declaration?.kind !== "store") return null;
  const capture = operations.find(
    (operation) => "result" in operation && operation.result === declaration.value,
  );
  const calls = operations.filter(
    (operation) => operation.kind === "call" && sameSpan(call.source, operation.span),
  );
  if (
    capture?.kind !== "memory-read" ||
    capture.width !== 1 ||
    !sameSpan(load.source, capture.span) ||
    calls.length !== 1 ||
    calls[0]?.kind !== "call" ||
    calls[0].arguments.length !== 0
  )
    return null;
  const aStarts = [guard.origin + load.cost.bytes, called.origin, returned.origin];
  if (called.terminator.kind === "jump")
    aStarts.push(called.origin + store.cost.bytes + call.cost.bytes + reload.cost.bytes);
  if (bypass.terminator.kind === "jump") {
    if (bypass.origin === undefined) return null;
    aStarts.push(bypass.origin);
  }
  return Object.freeze([
    Object.freeze({
      starts: Object.freeze([guard.origin]),
      availability: Object.freeze({ kind: "unavailable", reason: "notMaterialized" }),
    }),
    Object.freeze({
      starts: Object.freeze(aStarts),
      availability: Object.freeze({
        kind: "available",
        pieces: Object.freeze([
          Object.freeze({ kind: "register", register: "A", valueOffset: 0, byteLength: 1 }),
        ]),
      }),
    }),
    Object.freeze({
      starts: Object.freeze([
        called.origin + store.cost.bytes,
        called.origin + store.cost.bytes + call.cost.bytes,
      ]),
      availability: privateHomeAvailability(home),
    }),
  ]);
}
/** Find the end of one exact placed byte store before advertising its memory value. */
export function guardMaterializationStart(
  machine: CompleteC64Layout["program"]["functions"][number],
  source: SourceSpan,
  address: number,
): number | undefined {
  for (const block of machine.blocks) {
    if (block.origin === undefined) continue;
    let end = block.origin;
    for (const instruction of block.instructions) {
      end += instruction.cost.bytes;
      if (
        ["sta", "stx", "sty"].includes(instruction.opcode) &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === address &&
        sameSpan(instruction.source, source)
      )
        return end;
    }
  }
}

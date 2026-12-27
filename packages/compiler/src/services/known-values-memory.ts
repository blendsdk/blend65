import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { KnownValueMemory } from "../machine/known-values.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import type { MachineProgram } from "../machine/machine-types.js";
import type { StorageClosureResult, StorageRequest } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { externalStoredByte, externalStoredWrites } from "./entry-firmware-writes.js";
import { storedWriters, storedWriterFootprints } from "./entry-stored-writers.js";
import { addressFormedBindings, isExposed } from "../storage/run-time-read-protection.js";
import { selectTargetProfile } from "../target/profile.js";
import { firmwareRoutingIntact } from "./entry-firmware-routing.js";
import type { SourceSpan } from "../project/types.js";
import type { SemanticOperation } from "../semantic/operations.js";
import { aggregateBackingValue } from "../machine/lower-aggregate.js";
import { bindingLabel } from "../machine/lower-control.js";

/**
 * Use source ownership, not a decoded machine address, to classify a frame home.
 * Caller-visible aggregate backing and persistent/unknown requests stay exposed.
 * A proved private construction temporary is not exposed merely by its type.
 */
function homeClass(
  request: StorageRequest | undefined,
  owners: ReadonlySet<string>,
  formed: ReadonlySet<string>,
  privateAggregates: ReadonlySet<string>,
): "private" | "declared" | "exposed" {
  if (
    request === undefined ||
    !owners.has(bindingIdentityKey(request.owner)) ||
    request.persistent === true
  )
    return "exposed";
  if (
    isExposed(request, formed) ||
    (request.binding !== null && formed.has(bindingIdentityKey(request.binding)))
  )
    return "exposed";
  if (request.binding !== null)
    return request.type !== null && ["local", "parameter"].includes(request.storageClass)
      ? "declared"
      : "exposed";
  if (
    (request.type?.kind === "array" || request.type?.kind === "struct") &&
    !privateAggregates.has(request.id)
  )
    return "exposed";
  return [
    "temporary",
    "pointer",
    "spill",
    "helper-scratch",
    "argument-stage",
    "return-stage",
  ].includes(request.storageClass)
    ? "private"
    : "exposed";
}

/**
 * Authenticate local aggregate scratch from its existing construction and
 * lifetime facts. It must not be live at a call, platform operation, address
 * formation, or a return of that aggregate. Unknown positions refuse the proof.
 * This distinguishes internal construction bytes from pointer-visible call
 * results and arguments without re-deriving aliases from machine instructions.
 */
function privateAggregateHomes(
  closed: Extract<StorageClosureResult, { readonly kind: "complete" }>,
): ReadonlySet<string> {
  const semantic =
    closed.inventory.program.semanticBeforeProjection ?? closed.inventory.program.semantic;
  const spanKey = (span: SourceSpan) => `${span.sourceId}\0${span.start}\0${span.end}`;
  const owners = new Map(
    semantic.functions.map((fn) => {
      const constructions = new Map<string, Extract<SemanticOperation, { kind: "aggregate" }>[]>();
      for (const block of fn.blocks)
        for (const op of block.operations) {
          if (op.kind !== "aggregate" || op.destination !== undefined) continue;
          const key = spanKey(op.span);
          const list = constructions.get(key) ?? [];
          list.push(op);
          constructions.set(key, list);
        }
      return [
        bindingIdentityKey(fn.id),
        {
          constructions,
          blocks: new Map(fn.blocks.map((block) => [block.id, block])),
        },
      ] as const;
    }),
  );
  const privateHomes = new Set<string>();
  for (const request of closed.inventory.requests) {
    if (
      request.binding !== null ||
      request.storageClass !== "temporary" ||
      request.persistent === true ||
      request.source === null ||
      (request.type?.kind !== "array" && request.type?.kind !== "struct")
    )
      continue;
    const owner = owners.get(bindingIdentityKey(request.owner));
    if (
      owner === undefined ||
      request.lifetime.callsCrossed.length !== 0 ||
      request.lifetime.liveAt.length === 0
    )
      continue;
    const constructions = owner.constructions.get(spanKey(request.source)) ?? [];
    const construction = constructions.length === 1 ? constructions[0] : undefined;
    // A source span can contain several values; require the producer's exact backing identity.
    if (
      construction?.kind !== "aggregate" ||
      request.value !== aggregateBackingValue(construction.result)
    )
      continue;
    const privateLifetime = request.lifetime.liveAt.every((point) => {
      const block = owner.blocks.get(point.block);
      if (block === undefined || point.operation < 0 || point.operation > block.operations.length)
        return false;
      if (point.operation === block.operations.length)
        return block.terminator.kind !== "return" || block.terminator.value !== construction.result;
      const op = block.operations[point.operation]!;
      return !["call", "indirect-call", "platform", "place-address"].includes(op.kind);
    });
    if (privateLifetime) privateHomes.add(request.id);
  }
  return privateHomes;
}

/**
 * Admit closed SFA bytes for value facts, and a narrower set for dead stores.
 * A dead-store byte must belong only to unbound temporaries of this source
 * function. Any possible raw or indexed/indirect access removes that privilege.
 * Unknown physical envelopes remove all privileges, rather than guessing.
 * Compiler-private bytes follow the language's raw-write ownership contract.
 * Unexposed declarations additionally require raw writes to preserve firmware
 * routing. Exposed bytes always need the complete firmware proof. Shared bytes
 * obey the strictest home; a failed proof excludes bytes, not the whole trial.
 * @example const memory = knownValueMemory(placed, closed, cpu);
 */
export function knownValueMemory(
  program: MachineProgram,
  closed: Extract<StorageClosureResult, { readonly kind: "complete" }>,
  cpu: CpuFacts,
): KnownValueMemory {
  const charge = () => true;
  const writers = storedWriters(program, charge);
  const footprints =
    writers === undefined ? undefined : storedWriterFootprints(program, writers, new Map(), charge);
  const external =
    writers === undefined || footprints === undefined
      ? undefined
      : externalStoredWrites(program, writers, footprints, charge);
  const finiteFirmwareWrites = external?.writes.flatMap((ranges) => ranges ?? []) ?? [];
  const bytes = new Set<number>();
  const denied = new Set<number>();
  const privateBytes = new Map<string, Set<number>>();
  const requests = new Map(closed.inventory.requests.map((r) => [r.id, r]));
  const semantic =
    closed.inventory.program.semanticBeforeProjection ?? closed.inventory.program.semantic;
  const owners = new Set(semantic.functions.map((fn) => bindingIdentityKey(fn.id)));
  const formed = addressFormedBindings(semantic);
  const privateAggregates = privateAggregateHomes(closed);
  const classes = new Map(
    closed.inventory.requests.map((request) => [
      request.id,
      homeClass(request, owners, formed, privateAggregates),
    ]),
  );
  const rawWrites = [...semantic.functions, ...semantic.globals].flatMap((fn) =>
    fn.blocks.flatMap((block) => block.operations.filter((op) => op.kind === "memory-write")),
  );
  const sameSpan = (a: SourceSpan | null, b: SourceSpan) =>
    a?.sourceId === b.sourceId && a.start === b.start && a.end === b.end;
  const raw = writers?.filter(
    ({ instruction }) =>
      instruction.observerOrigins?.some(
        (origin) => origin.kind === "raw" && origin.operation.kind === "memory-write",
      ) || rawWrites.some((op) => sameSpan(instruction.source, op.span)),
  );
  const allRawCovered =
    raw !== undefined &&
    rawWrites.every((op) =>
      raw.some(
        ({ instruction }) =>
          sameSpan(instruction.source, op.span) ||
          instruction.observerOrigins?.some((origin) => origin.operation === op),
      ),
    );
  const selected = selectTargetProfile(program.storageProfileId ?? "");
  const rawRoutingSafe =
    allRawCovered &&
    footprints !== undefined &&
    external?.hasCalls === false &&
    selected.kind === "complete" &&
    firmwareRoutingIntact(
      program,
      selected.profile.firmwareEffects,
      raw!,
      footprints,
      charge,
      () => false,
    );
  for (const home of closed.certificate.homes) {
    const kind = classes.get(home.requestId) ?? "exposed";
    for (let at = home.address; at < home.address + home.bytes; at++)
      if (
        kind === "private" ||
        (kind === "declared" && rawRoutingSafe) ||
        (external !== undefined && !externalStoredByte(external, at))
      )
        bytes.add(at);
      else denied.add(at);
  }
  // Module storage belongs to platform layout, not the function-storage certificate.
  // Its declared bytes obey the same exposure and firmware-routing requirements.
  const data = new Map(program.data.map((object) => [object.id, object]));
  const placedData = new Map(program.cycleData);
  for (const global of semantic.globals) {
    if (global.storage !== "module") continue;
    const label = bindingLabel("global", global.id);
    const object = data.get(label);
    const start = placedData.get(label);
    if (
      object === undefined ||
      start === undefined ||
      (object.kind !== "global" && object.kind !== "bss")
    )
      continue;
    const exposed = global.exported !== false || formed.has(bindingIdentityKey(global.id));
    for (let at = start; at < start + object.bytes.length; at++) {
      if (
        at >= 2 &&
        !(at >= 0xd000 && at <= 0xdfff) &&
        ((!exposed && rawRoutingSafe) ||
          (external !== undefined && !externalStoredByte(external, at)))
      )
        bytes.add(at);
      else denied.add(at);
    }
  }
  for (const at of denied) bytes.delete(at);
  // Private ownership does not override a positively known firmware writer.
  for (const at of bytes)
    if (finiteFirmwareWrites.some((range) => at >= range.start && at < range.start + range.length))
      bytes.delete(at);
  for (const fn of program.functions) {
    if (fn.sourceFunction === undefined) continue;
    const owner = bindingIdentityKey(fn.sourceFunction);
    const own = closed.certificate.homes.filter((home) => {
      const request = requests.get(home.requestId);
      return request !== undefined && bindingIdentityKey(request.owner) === owner;
    });
    const eligible = new Set<number>();
    for (const home of own) {
      const request = requests.get(home.requestId)!;
      if (
        request.storageClass !== "temporary" ||
        request.binding !== null ||
        request.persistent === true ||
        classes.get(request.id) !== "private"
      )
        continue;
      for (let at = home.address; at < home.address + home.bytes; at++)
        if (bytes.has(at)) eligible.add(at);
    }
    for (const home of own) {
      const request = requests.get(home.requestId)!;
      if (
        request.storageClass === "temporary" &&
        request.binding === null &&
        request.persistent !== true
      )
        continue;
      for (let at = home.address; at < home.address + home.bytes; at++) eligible.delete(at);
    }
    privateBytes.set(fn.id, eligible);
  }
  const exposed = new Set<number>();
  const labels = new Map(program.cycleData);
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      let pc = block.origin;
      for (const i of block.instructions) {
        const opaque =
          i.observerOrigins?.some((o) => o.kind === "raw") === true ||
          i.memory.some((m) => m.volatile) ||
          !["immediate", "implied", "accumulator", "absolute", "zero-page"].includes(i.mode);
        if (opaque && i.opcode !== "jsr" && i.mode !== "relative") {
          const accesses =
            pc === undefined
              ? null
              : instructionAccessEnvelope({ instruction: i, cpu, pc, labels });
          if (accesses === null) {
            for (const set of privateBytes.values()) set.clear();
            return { bytes, privateBytes };
          }
          for (const access of accesses)
            if (access.role === "data" || access.role === "pointer")
              for (const range of access.ranges)
                for (const at of bytes) if (at >= range.start && at <= range.end) exposed.add(at);
        }
        if (pc !== undefined) pc += i.cost.bytes;
      }
    }
  for (const set of privateBytes.values()) for (const at of exposed) set.delete(at);
  return { bytes, privateBytes };
}

import { createHash } from "node:crypto";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { semanticTypesEqual, semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { storageProofContent } from "../machine/lowering-provenance.js";
import type { MachineContentObservation } from "../machine/lowering-provenance.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { CallResultBacking, ResultCallEndpoint } from "./result-backing-types.js";
import type {
  StorageClosureCertificate,
  StorageInventory,
  StorageRequest,
} from "./storage-types.js";

/** Source association retained by the actual lowering producer, not by copied record fields. */
const origins = new WeakMap<CallResultBacking, WholeProgram>();
/** Exact certificate association; copied markers or matching hashes do not acquire authority. */
const certificates = new WeakMap<
  StorageClosureCertificate,
  {
    readonly source: WholeProgram;
    readonly content: MachineContentObservation;
    readonly identity: object;
  }
>();

/**
 * Retain an immutable lowering-created destination under its original source identity.
 * The closure owner separately checks source membership, ABI, lifetime and backing extent.
 */
export function retainResultBacking(
  relation: CallResultBacking,
  source: WholeProgram,
): CallResultBacking {
  origins.set(relation, source);
  return relation;
}

/** Remap only the existing invocation/body/request identities during context specialization. */
export function remapResultBacking(
  relation: CallResultBacking,
  caller: ResultCallEndpoint,
  callee: ResultCallEndpoint,
  requestId: (id: string, endpoint: "caller" | "callee") => string,
): CallResultBacking | undefined {
  const source = origins.get(relation);
  if (!source) return undefined;
  const destination = relation.destination;
  return retainResultBacking(
    Object.freeze({
      ...relation,
      caller,
      callee,
      pointerRequestId: requestId(relation.pointerRequestId, "callee"),
      destination:
        destination.kind === "temporary"
          ? Object.freeze({ ...destination, requestId: requestId(destination.requestId, "caller") })
          : destination.kind === "caller"
            ? Object.freeze({
                ...destination,
                callerPointerRequestId: requestId(destination.callerPointerRequestId, "caller"),
              })
            : destination,
    }),
    source,
  );
}

/**
 * A request belongs to an invocation, not merely to a source display name.
 * A domain-shared ABI may omit a root even when its execution descriptor names
 * the current handler. Explicit root-qualified storage must match that root;
 * the existing ABI request and interference graph decide which form was selected.
 */
function owns(request: StorageRequest, endpoint: ResultCallEndpoint): boolean {
  return (
    request.owner === endpoint.function &&
    (request.domain ?? "main") === endpoint.context.domain &&
    (request.activationRoot === undefined ||
      request.activationRoot === endpoint.context.activationRoot)
  );
}

/** Validate existing lifetime coverage through every semantic consumption of an anonymous result. */
function coversConsumption(
  request: StorageRequest,
  relation: CallResultBacking,
  source: WholeProgram,
): boolean {
  const lifetime = request.lifetime;
  const ownerKey = bindingIdentityKey(relation.caller.function);
  const lifetimes =
    source.initializers?.find((initializer) => bindingIdentityKey(initializer.binding) === ownerKey)
      ?.lifetimes ?? source.lifetimes;
  const semantic = lifetimes.find(
    (life) =>
      bindingIdentityKey(life.function) === ownerKey &&
      life.value === relation.call.operation.result,
  );
  const owner = [...source.semantic.functions, ...source.semantic.globals].find(
    (owner) => bindingIdentityKey(owner.id) === ownerKey,
  );
  if (!owner) return false;
  // Missing per-value evidence requires the same whole-owner fallback as machine scratch.
  const positions = [
    relation.call.position,
    ...(semantic?.liveAt ??
      owner.blocks.flatMap((block) =>
        Array.from({ length: block.operations.length + 1 }, (_, operation) => ({
          block: block.id,
          operation,
        })),
      )),
  ];
  const calls =
    semantic?.callsCrossed ??
    owner.blocks.flatMap((block) =>
      block.operations.flatMap((operation) =>
        operation.kind === "call" || operation.kind === "indirect-call" ? [operation.span] : [],
      ),
    );
  return (
    positions.every((at) =>
      lifetime.liveAt.some((live) => live.block === at.block && live.operation === at.operation),
    ) && calls.every((span) => lifetime.callsCrossed.includes(span))
  );
}

/** Validate a symbolic row against the stable inventory without allocating or adding conflicts. */
function validRelation(
  inventory: StorageInventory,
  relation: CallResultBacking,
  requests: ReadonlyMap<string, StorageRequest>,
): boolean {
  const source = inventory.program;
  const operation = relation.call.operation;
  const owner = [...source.semantic.functions, ...source.semantic.globals].find(
    (fn) => fn.id === relation.call.owner,
  );
  const block = owner?.blocks.find((block) => block.id === relation.call.position.block);
  const pointer = requests.get(relation.pointerRequestId);
  const result = inventory.results.find(
    (result) =>
      result.function === relation.callee.function &&
      (result.domain ?? "main") === relation.callee.context.domain &&
      (result.activationRoot === undefined ||
        result.activationRoot === relation.callee.context.activationRoot) &&
      result.location.kind === "storage" &&
      result.location.requestId === relation.pointerRequestId,
  );
  if (
    origins.get(relation) !== source ||
    relation.caller.function !== relation.call.owner ||
    block?.operations[relation.call.position.operation] !== operation ||
    (operation.kind === "call"
      ? operation.callee !== relation.callee.function
      : !source.indirectTargets?.get(operation)?.includes(relation.callee.function)) ||
    !source.semantic.functions.some((fn) => fn.id === relation.callee.function) ||
    relation.occurrence.length === 0 ||
    !pointer ||
    pointer.bytes !== 2 ||
    !owns(pointer, relation.callee) ||
    result?.location.kind !== "storage" ||
    result.location.requestId !== pointer.id ||
    relation.bytes !== semanticTypeSize(relation.type) ||
    !semanticTypesEqual(operation.type, relation.type)
  )
    return false;
  const destination = relation.destination;
  if (destination.kind === "temporary") {
    const request = requests.get(destination.requestId);
    return (
      request !== undefined &&
      request.storageClass === "temporary" &&
      owns(request, relation.caller) &&
      request.bytes === relation.bytes &&
      request.type !== null &&
      semanticTypesEqual(request.type, relation.type) &&
      coversConsumption(request, relation, source)
    );
  }
  if (destination.kind === "caller") {
    const request = requests.get(destination.callerPointerRequestId);
    const incoming = inventory.results.find(
      (result) =>
        result.function === relation.caller.function &&
        (result.domain ?? "main") === relation.caller.context.domain &&
        (result.activationRoot === undefined ||
          result.activationRoot === relation.caller.context.activationRoot) &&
        result.location.kind === "storage" &&
        result.location.requestId === destination.callerPointerRequestId,
    );
    return (
      owner !== undefined &&
      "result" in owner &&
      semanticTypesEqual(owner.result, relation.type) &&
      request !== undefined &&
      request.bytes === 2 &&
      owns(request, relation.caller) &&
      incoming?.location.kind === "storage" &&
      incoming.location.requestId === request.id
    );
  }
  const rootType = destination.place.rootType;
  const bounds = destination.offsets;
  let selected = rootType;
  for (const part of destination.place.path) {
    if (part.kind === "field")
      selected =
        selected?.kind === "struct"
          ? selected.fields.find((field) => field.name === part.name)?.type
          : undefined;
    else selected = selected?.kind === "array" ? selected.element : undefined;
    if (selected === undefined) return false;
  }
  return (
    rootType !== undefined &&
    selected !== undefined &&
    semanticTypesEqual(selected, relation.type) &&
    destination.rootBytes === semanticTypeSize(rootType) &&
    (bounds === null ||
      (Number.isSafeInteger(bounds.minimum) &&
        Number.isSafeInteger(bounds.maximum) &&
        bounds.minimum >= 0 &&
        bounds.maximum >= bounds.minimum &&
        bounds.maximum + relation.bytes <= destination.rootBytes &&
        bounds.premises.every((fact) => fact.program === source && fact.function.id === owner?.id)))
  );
}

/**
 * Validate and identify the separate call-result table after existing storage discovery closes.
 * Null is a malformed claimed handoff; an absent optional table remains absent.
 */
export function resultBackingsHash(
  inventory: StorageInventory,
  relations: readonly CallResultBacking[] | undefined,
): string | undefined | null {
  if (relations === undefined) return undefined;
  const requests = new Map(inventory.requests.map((request) => [request.id, request]));
  const seen = new Set<string>();
  const records: string[] = [];
  for (const relation of relations) {
    if (!validRelation(inventory, relation, requests)) return null;
    const destination = relation.destination;
    const key = JSON.stringify([
      bindingIdentityKey(relation.call.owner),
      relation.call.position,
      relation.occurrence,
      relation.caller.bodyId,
      relation.caller.context,
      relation.callee.bodyId,
      relation.callee.context,
      bindingIdentityKey(relation.callee.function),
    ]);
    if (seen.has(key)) return null;
    seen.add(key);
    records.push(
      JSON.stringify([
        key,
        relation.pointerRequestId,
        relation.bytes,
        relation.type,
        destination.kind === "temporary"
          ? [destination.kind, destination.requestId]
          : destination.kind === "caller"
            ? [destination.kind, destination.callerPointerRequestId]
            : [
                destination.kind,
                bindingIdentityKey(destination.place.root),
                destination.place.path,
                destination.rootBytes,
                destination.offsets === null
                  ? null
                  : [
                      destination.offsets.minimum,
                      destination.offsets.maximum,
                      destination.offsets.premises.map((fact) => fact.header.id),
                    ],
              ],
      ]),
    );
  }
  return createHash("sha256").update(JSON.stringify(records)).digest("hex");
}

/** Associate an actual completed certificate with its original source and nested proof contents. */
export function retainResultBackingCertificate(
  certificate: StorageClosureCertificate,
  source: WholeProgram,
): StorageClosureCertificate {
  if (certificate.resultBackings !== undefined)
    certificates.set(certificate, {
      source,
      content: storageProofContent(certificate, source),
      identity: Object.freeze({}),
    });
  return certificate;
}

/**
 * Identify the current private certificate/source association without exposing it.
 * This token does not validate content. A consumer may retain it only after the
 * full validator succeeds, and must independently revalidate every mutable edge.
 * Re-associating even the same certificate and source produces a different token.
 * @param certificate Actual closure-owned certificate.
 * @param source Exact source associated with the certificate.
 * @returns Its opaque association identity, or no matching producer association.
 */
export function resultBackingCertificateIdentity(
  certificate: StorageClosureCertificate,
  source: WholeProgram,
): object | undefined {
  const original = certificates.get(certificate);
  return original?.source === source ? original.identity : undefined;
}

/**
 * Reject missing, copied or changed certificate/source evidence before a cycle query uses it.
 * Content equality alone is insufficient: nested collection and record identities must also agree.
 * @param certificate Exact completed certificate associated by its original closure.
 * @param source Exact source associated with that certificate.
 * @param reserve Optional caller work debit for the actual fresh full-mode observation.
 * Returning false refuses the check; returning true never establishes validity.
 * @returns True only for the unchanged original certificate and source.
 * @example const valid = validResultBackingCertificate(certificate, source);
 */
export function validResultBackingCertificate(
  certificate: StorageClosureCertificate,
  source: WholeProgram,
  reserve?: (content: MachineContentObservation) => boolean,
): boolean {
  const original = certificates.get(certificate);
  if (!original || original.source !== source) return false;
  try {
    const current = storageProofContent(certificate, source);
    if (reserve !== undefined && !reserve(current)) return false;
    return (
      current.fingerprint === original.content.fingerprint &&
      current.references.length === original.content.references.length &&
      current.references.every(
        (reference, index) => reference === original.content.references[index],
      )
    );
  } catch {
    return false;
  }
}

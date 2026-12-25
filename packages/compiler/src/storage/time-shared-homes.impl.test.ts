import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { validateSizeObservers } from "../services/size-observers.js";
import type { FinalObserverInput } from "../services/size-observers.js";
import { allocateStorage } from "./allocate.js";
import {
  buildInterference,
  coveredBindingRequests,
  machineStorageAccesses,
} from "./interference.js";
import type { MachineStorageAccess } from "./interference.js";
import { valueScopedTemporaries } from "./lifetime-narrowing.js";
import type { StorageRequest } from "./storage-types.js";

/**
 * Two word locals whose lifetimes do not overlap, each feeding two temporaries:
 * the first local and its temporaries are dead before the second is defined.
 */
const SOURCE = `module Game;function main(): void { let first: word = peekw($C300) + 1; pokew($C200, first); pokew($C202, first); let second: word = peekw($C302) + 2; pokew($C204, second); pokew($C206, second); }`;

/** Two records of one function, each built whole and finished before the next is built. */
const RECORDS = `module Game;struct Sample { value: word; colour: byte; } function main(): void { let first: Sample = { value: peekw($C300), colour: peek($C302) }; pokew($C200, first.value + 1); poke($C202, first.colour + 1); let second: Sample = { value: peekw($C303), colour: peek($C305) }; pokew($C203, second.value + 2); poke($C205, second.colour + 2); }`;

/** Two records of one function, each returned by a call that keeps a value of its own. */
const RETURNED = `module Game;struct Sample { value: word; colour: byte; } function make(at: word): Sample { let base: word = peekw(at) + 1; pokew($C210, base); return { value: base + 2, colour: byte(base) }; } function main(): void { let first: Sample = make($C300); pokew($C200, first.value + 1); poke($C202, first.colour + 1); let second: Sample = make($C303); pokew($C203, second.value + 2); poke($C205, second.colour + 2); }`;

type Accesses = ReadonlyMap<string, readonly MachineStorageAccess[]>;

/** Two byte locals, each read in both arms of its own branch, with disjoint lifetimes. */
const BRANCHING = `module Game;function main(): void { let first: byte = peek($C300) + 1; if (first == 7) { poke($C200, first); } else { poke($C201, first); } let second: byte = peek($C302) + 2; if (second == 9) { poke($C202, second); } else { poke($C203, second); } }`;

/**
 * Move one of `request`'s accesses into the last block that accesses `other`,
 * keeping its source attribution: it still names a position the request
 * occupies, but now executes where only the other request lives.
 */
function withRelocatedAccess(accesses: Accesses, request: string, other: string): Accesses {
  const moved = accesses.get(request)?.[0];
  const destination = accesses.get(other)?.at(-1);
  if (moved === undefined || destination === undefined) throw new Error("Expected accesses");
  const fn = moved.function;
  const target = fn.blocks.find((block) => block.instructions.includes(destination.instruction));
  if (target === undefined) throw new Error("Expected the other request's block");
  const relocated = {
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instructions: [
        ...block.instructions.filter((instruction) => instruction !== moved.instruction),
        ...(block === target ? [moved.instruction] : []),
      ],
    })),
  };
  return new Map(
    [...accesses].map(([id, list]) => [
      id,
      list.map((access) => (access.function === fn ? { ...access, function: relocated } : access)),
    ]),
  );
}

/** An independently lowered and closed size candidate beside its proof reference. */
function candidate(): FinalObserverInput {
  const input = effectFixture(SOURCE, "size", false, "original");
  if (input.reference.kind !== "feasible") throw new Error("Expected a feasible reference");
  return input;
}

/** Requests of one storage class whose final homes share at least one byte. */
function sharingPairs(input: FinalObserverInput, storageClass: StorageRequest["storageClass"]) {
  const { inventory, certificate } = input.candidate.shared.certificate;
  const homes = new Map(certificate.homes.map((home) => [home.requestId, home]));
  const requests = inventory.requests.filter((request) => request.storageClass === storageClass);
  return requests.flatMap((left, index) =>
    requests.slice(index + 1).flatMap((right) => {
      const a = homes.get(left.id)!,
        b = homes.get(right.id)!;
      return a.address < b.address + b.bytes && b.address < a.address + a.bytes
        ? [[left, right] as const]
        : [];
    }),
  );
}

/** Source positions a request occupies. */
const positions = (request: StorageRequest) =>
  new Set(request.lifetime.liveAt.map(({ block, operation }) => `${block}:${operation}`));

/** The proof reference's declaration of a request, with its whole-routine lifetime. */
function declared(input: FinalObserverInput, id: string): StorageRequest {
  if (input.reference.kind !== "feasible") throw new Error("Expected a feasible reference");
  const found = input.reference.shared.certificate.inventory.requests.find(
    (request) => request.id === id,
  );
  if (found === undefined) throw new Error(`The reference does not declare ${id}`);
  return found;
}

/** Give `target` one access the other request makes, where only the other is live. */
function withForeignAccess(accesses: Accesses, target: string, from: string): Accesses {
  const foreign = accesses.get(from)?.[0];
  if (foreign === undefined) throw new Error(`No access to borrow from ${from}`);
  return new Map([...accesses, [target, [...(accesses.get(target) ?? []), foreign]]]);
}

/** Close storage for the given requests and report whether the two homes overlap. */
function homesOverlap(
  input: FinalObserverInput,
  requests: readonly StorageRequest[],
  left: string,
  right: string,
): boolean {
  const inventory = { ...input.candidate.shared.certificate.inventory, requests };
  const profile = input.candidate.lowered.program.storageProfile;
  if (profile === undefined) throw new Error("Expected the candidate's storage profile");
  const allocated = allocateStorage(inventory, buildInterference(inventory), profile);
  if (allocated.kind !== "complete") throw new Error("Expected storage to close");
  const a = allocated.placement.homes.find(({ requestId }) => requestId === left)!;
  const b = allocated.placement.homes.find(({ requestId }) => requestId === right)!;
  return a.address < b.address + b.bytes && b.address < a.address + a.bytes;
}

describe("time-shared homes in size candidates", () => {
  it("should keep a local's whole lifetime when an access runs outside its attributed block", () => {
    const input = effectFixture(BRANCHING, "size", false, "original");
    const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
    if (facts === undefined) throw new Error("Expected size-candidate source facts");
    const accesses = machineStorageAccesses(input.candidate.lowered.program.functions);
    const [left, right] = sharingPairs(input, "local")[0]!;
    const requests = input.candidate.shared.certificate.inventory.requests.map((request) =>
      request.id === left.id || request.id === right.id ? declared(input, request.id) : request,
    );
    expect(
      homesOverlap(input, coveredBindingRequests(facts, requests, accesses), left.id, right.id),
    ).toBe(true);

    const relocated = coveredBindingRequests(
      facts,
      requests,
      withRelocatedAccess(accesses, left.id, right.id),
    );
    expect(relocated.find(({ id }) => id === left.id)!.lifetime).toBe(
      declared(input, left.id).lifetime,
    );
    expect(homesOverlap(input, relocated, left.id, right.id)).toBe(false);
  });

  it("should share bytes only between requests whose proved occupancy is disjoint", () => {
    const input = candidate();
    expect(input.candidate.lowered).not.toBe(
      input.reference.kind === "feasible" ? input.reference.checked.lowered : undefined,
    );
    const accesses = machineStorageAccesses(input.candidate.lowered.program.functions);
    const pairs = [...sharingPairs(input, "temporary"), ...sharingPairs(input, "local")];
    expect(pairs.length).toBeGreaterThanOrEqual(3);
    for (const [left, right] of pairs) {
      expect(left.id).not.toBe(right.id);
      expect([...positions(left)].filter((at) => positions(right).has(at))).toEqual([]);
      for (const request of [left, right]) {
        expect(accesses.get(request.id)?.length ?? 0).toBeGreaterThan(0);
        expect(positions(request).size).toBeLessThan(positions(declared(input, request.id)).size);
      }
    }
    expect(validateSizeObservers(input).kind).toBe("complete");
  });

  it("should keep a temporary's whole lifetime when it is accessed where another one lives", () => {
    const input = candidate();
    const accesses = machineStorageAccesses(input.candidate.lowered.program.functions);
    const [left, right] = sharingPairs(input, "temporary")[0]!;
    const requests = input.candidate.shared.certificate.inventory.requests.map((request) =>
      request.id === left.id || request.id === right.id ? declared(input, request.id) : request,
    );
    const replay = (map: Accesses) =>
      valueScopedTemporaries(input.checked.program, requests, map).filter(
        ({ id }) => id === left.id || id === right.id,
      );

    const genuine = replay(accesses);
    expect(genuine.map(({ lifetime }) => lifetime)).toEqual([left.lifetime, right.lifetime]);
    expect(
      homesOverlap(
        input,
        valueScopedTemporaries(input.checked.program, requests, accesses),
        left.id,
        right.id,
      ),
    ).toBe(true);

    const faulty = withForeignAccess(accesses, left.id, right.id);
    const [kept, other] = replay(faulty);
    expect(kept!.lifetime).toBe(declared(input, left.id).lifetime);
    expect(other!.lifetime).toEqual(right.lifetime);
    const narrowed = valueScopedTemporaries(input.checked.program, requests, faulty);
    expect(homesOverlap(input, narrowed, left.id, right.id)).toBe(false);
  });

  it("should keep a local's whole lifetime when it is accessed where another one lives", () => {
    const input = candidate();
    const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
    if (facts === undefined) throw new Error("Expected size-candidate source facts");
    const accesses = machineStorageAccesses(input.candidate.lowered.program.functions);
    const [left, right] = sharingPairs(input, "local")[0]!;
    const requests = input.candidate.shared.certificate.inventory.requests.map((request) =>
      request.id === left.id || request.id === right.id ? declared(input, request.id) : request,
    );

    const genuine = coveredBindingRequests(facts, requests, accesses);
    expect(homesOverlap(input, genuine, left.id, right.id)).toBe(true);

    const faulty = coveredBindingRequests(
      facts,
      requests,
      withForeignAccess(accesses, left.id, right.id),
    );
    expect(faulty.find(({ id }) => id === left.id)!.lifetime).toBe(
      declared(input, left.id).lifetime,
    );
    expect(homesOverlap(input, faulty, left.id, right.id)).toBe(false);
  });

  it("should share bytes between records only while neither is accessed in the other's life", () => {
    const input = effectFixture(RECORDS, "size", false, "original");
    const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
    if (facts === undefined) throw new Error("Expected size-candidate source facts");
    const accesses = machineStorageAccesses(input.candidate.lowered.program.functions);
    const pairs = sharingPairs(input, "local");
    expect(pairs).toHaveLength(1);
    const [left, right] = pairs[0]!;
    expect([left.bytes, right.bytes]).toEqual([3, 3]);
    expect([...positions(left)].filter((at) => positions(right).has(at))).toEqual([]);
    expect(validateSizeObservers(input).kind).toBe("complete");

    const requests = input.candidate.shared.certificate.inventory.requests.map((request) =>
      request.id === left.id || request.id === right.id ? declared(input, request.id) : request,
    );
    const faulty = withForeignAccess(accesses, left.id, right.id);
    const kept = coveredBindingRequests(facts, requests, faulty);
    expect(homesOverlap(input, kept, left.id, right.id)).toBe(false);
  });

  it("should keep a returned record apart from the storage of the call that builds it", () => {
    const input = effectFixture(RETURNED, "size", false, "original");
    const { inventory, certificate } = input.candidate.shared.certificate;
    const homes = new Map(certificate.homes.map((home) => [home.requestId, home]));
    const make = input.checked.program.semantic.functions.find(({ name }) => name === "Game.make")!;
    const callee = inventory.requests.filter(({ owner }) => owner === make.id);
    expect(callee.some(({ storageClass }) => storageClass === "local")).toBe(true);

    const records = sharingPairs(input, "local").find(([left, right]) =>
      [left, right].every(({ owner, bytes }) => owner !== make.id && bytes === 3),
    );
    expect(records).toBeDefined();
    for (const record of records!) {
      expect(record.lifetime.callsCrossed).toHaveLength(1);
      const { address, bytes } = homes.get(record.id)!;
      for (const { id } of callee) {
        const other = homes.get(id)!;
        expect(address < other.address + other.bytes && other.address < address + bytes).toBe(
          false,
        );
      }
    }
    expect(validateSizeObservers(input).kind).toBe("complete");
  });
});

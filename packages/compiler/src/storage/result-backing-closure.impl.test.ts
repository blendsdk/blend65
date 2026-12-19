import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closeStorage } from "./closure.js";
import { resultBackingsHash, retainResultBacking } from "./result-backings.js";
import { closeSharedStorage, validSharedStorageProvenance } from "../services/shared-storage.js";
import { deriveEntryPathCycles } from "../services/entry-path-cycles.js";
import { resultBackingWrites } from "../services/entry-result-backings.js";
import { validResultCall } from "../machine/result-backing.js";
import { validResultStoreProof } from "../machine/result-store-proofs.js";

const SOURCE = `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at:$4000) let first: Record;
place(at:$4100) let second: Record;
function make(seed: byte): Record { return { x:seed, y:seed+1, z:seed+2 }; }
function main(): void { asm_sei(); first=make(20); second=make(30); }`;

it("should keep allocation, interference and resource totals identical with the proof table omitted", () => {
  const input = effectFixture(SOURCE, "none", false);
  const lowered = input.candidate.lowered;
  const { resultBackings: _relations, ...plain } = lowered.binder;
  const withProof = closeStorage(
    lowered.inventory,
    lowered.program.storageProfile!,
    lowered.binder,
  );
  const withoutProof = closeStorage(lowered.inventory, lowered.program.storageProfile!, plain);
  expect(withProof.kind).toBe("complete");
  expect(withoutProof.kind).toBe("complete");
  if (withProof.kind !== "complete" || withoutProof.kind !== "complete")
    throw new Error("Missing actual closed storage");
  const { resultBackings: _rows, resultBackingHash: _hash, ...ordinary } = withProof.certificate;
  expect(ordinary).toEqual(withoutProof.certificate);
});

it("should reject copied source identity and duplicated original call occurrences", () => {
  const input = effectFixture(SOURCE, "none", false);
  const inventory = input.reference.shared.certificate.inventory;
  const rows = input.candidate.lowered.binder.resultBackings;
  if (!rows?.length) throw new Error("Missing actual result call table");
  expect(resultBackingsHash(inventory, rows)).toMatch(/^[0-9a-f]{64}$/u);
  expect(resultBackingsHash({ ...inventory, program: { ...inventory.program } }, rows)).toBeNull();
  expect(resultBackingsHash(inventory, [...rows, rows[0]!])).toBeNull();
  expect(
    resultBackingsHash(
      inventory,
      rows.map((row) => ({ ...row })),
    ),
  ).toBeNull();
});

it.each(["width", "subobject", "extent", "context"] as const)(
  "should reject a producer's malformed %s claim independently of its receipt",
  (damage) => {
    const input = effectFixture(SOURCE, "none", false);
    const inventory = input.reference.shared.certificate.inventory;
    const rows = input.candidate.lowered.binder.resultBackings;
    const row = rows?.[0];
    if (!row || row.destination.kind !== "place") throw new Error("Missing actual place relation");
    const destination = row.destination;
    const wrong =
      damage === "width"
        ? { ...row, bytes: row.bytes - 1 }
        : damage === "context"
          ? {
              ...row,
              callee: { ...row.callee, context: { ...row.callee.context, domain: "irq" as const } },
            }
          : {
              ...row,
              destination:
                damage === "extent"
                  ? { ...destination, rootBytes: row.bytes - 1 }
                  : {
                      ...destination,
                      place: {
                        ...destination.place,
                        path: [{ kind: "field" as const, name: "x" }],
                      },
                    },
            };
    const claimed = retainResultBacking(Object.freeze(wrong), inventory.program);
    expect(resultBackingsHash(inventory, [claimed, ...rows!.slice(1)])).toBeNull();
  },
);

it("should validate anonymous result extent and lifetime through consumption", () => {
  const input = effectFixture(
    SOURCE.replace(
      "function main(): void { asm_sei(); first=make(20); second=make(30); }",
      `function consume(a: Record, b: Record): byte { return a.x+b.y; }
function main(): void { asm_sei(); poke($C000,consume(make(20),make(30))); }`,
    ),
    "none",
    false,
  );
  const inventory = input.reference.shared.certificate.inventory;
  const rows = input.candidate.lowered.binder.resultBackings;
  const row = rows?.find((row) => row.destination.kind === "temporary");
  if (!rows || !row || row.destination.kind !== "temporary")
    throw new Error("Missing actual anonymous result request");
  const id = row.destination.requestId;
  expect(resultBackingsHash(inventory, rows)).toMatch(/^[0-9a-f]{64}$/u);
  expect(
    resultBackingsHash(
      {
        ...inventory,
        requests: inventory.requests.map((request) =>
          request.id === id ? { ...request, bytes: 2 } : request,
        ),
      },
      rows,
    ),
  ).toBeNull();
  expect(
    resultBackingsHash(
      {
        ...inventory,
        requests: inventory.requests.map((request) =>
          request.id !== id
            ? request
            : {
                ...request,
                lifetime: { ...request.lifetime, liveAt: [row.call.position] },
              },
        ),
      },
      rows,
    ),
  ).toBeNull();
});

it("should authenticate the actual final certificate link when shared evidence is created", () => {
  const input = effectFixture(SOURCE, "size", false, "original");
  const { shared, lowered } = input.candidate;
  const certificate = shared.certificate.certificate;
  expect(certificate.resultBackings?.length).toBeGreaterThan(0);
  expect(shared.layout.program.cycleStorage).toBe(certificate);
  expect(
    validSharedStorageProvenance(lowered.program, lowered.binder, shared, input.checked.profile),
  ).toBe(true);
  expect(Object.isFrozen(shared)).toBe(true);
  expect(Object.isFrozen(shared.certificate)).toBe(true);
  expect(Object.isFrozen(certificate)).toBe(true);
  expect(Object.isFrozen(shared.layout.program)).toBe(true);
  expect(Reflect.set(shared.layout.program, "cycleStorage", { ...certificate })).toBe(false);
  expect(shared.layout.program.cycleStorage).toBe(certificate);
  expect(
    validSharedStorageProvenance(lowered.program, lowered.binder, shared, input.checked.profile),
  ).toBe(true);
});

it("should rebind from symbolic rows and never attest a copied input carrying a foreign certificate", () => {
  const input = effectFixture(SOURCE, "none", false);
  const lowered = input.candidate.lowered;
  const original = input.reference.shared;
  const symbolic = { ...lowered.program, cycleStorage: { ...original.certificate.certificate } };
  const result = closeSharedStorage(
    symbolic,
    lowered.binder,
    original.certificate,
    input.checked.profile,
  );
  expect(result.kind).toBe("complete");
  if (result.kind !== "complete") throw new Error("Missing geometric shared layout");
  expect(result.layout.program.cycleStorage).toBe(result.certificate.certificate);
  expect(result.certificate.certificate).not.toBe(symbolic.cycleStorage);
  expect(
    validSharedStorageProvenance(symbolic, lowered.binder, result, input.checked.profile),
  ).toBe(false);
});

it("should use final reclosed homes and reject another authentic allocation of the same inventory", () => {
  const input = effectFixture(
    SOURCE.replace(
      "function main(): void { asm_sei(); first=make(20); second=make(30); }",
      `function consume(a:Record,b:Record):byte { return a.x+b.y; }
function main():void { asm_sei(); poke($C000,consume(make(20),make(30))); }`,
    ),
    "none",
    false,
  );
  const { lowered, shared } = input.candidate;
  const provisional = closeStorage(
    lowered.inventory,
    lowered.program.storageProfile!,
    lowered.binder,
  );
  if (provisional.kind !== "complete") throw new Error("Missing actual provisional closure");
  const final = shared.certificate.certificate;
  expect(provisional.certificate.inventoryHash).toBe(final.inventoryHash);
  expect(provisional.certificate.resultBackingHash).toBe(final.resultBackingHash);
  expect(
    provisional.certificate.homes.some(
      (home) =>
        final.homes.find((selected) => selected.requestId === home.requestId)?.address !==
        home.address,
    ),
  ).toBe(true);
  const program = shared.layout.program;
  expect(resultBackingWrites(program, () => true, 6).envelopes.length).toBeGreaterThan(0);
  const instructions = program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) => block.instructions),
  );
  const call = instructions.flatMap((step) => step.resultCalls ?? [])[0];
  const label = instructions.find((step) => step.storeLabel?.result)?.storeLabel;
  if (!call || !label?.result) throw new Error("Missing genuinely bound call/store recipes");
  expect(validResultCall(call, final.homes)).toBe(true);
  expect(validResultCall(call, provisional.certificate.homes)).toBe(false);
  expect(validResultStoreProof(label.result, label.byte, label.formation, final.homes)).toBe(true);
  expect(
    validResultStoreProof(label.result, label.byte, label.formation, provisional.certificate.homes),
  ).toBe(false);
  const changed = { ...program, cycleStorage: provisional.certificate };
  expect(resultBackingWrites(changed, () => true, 6).envelopes).toHaveLength(0);
  expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
});

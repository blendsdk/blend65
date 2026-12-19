import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { resultBackingsHash, retainResultBacking } from "./result-backings.js";

const SOURCE = `module Game;
struct Record { x: byte; y: byte; z: byte; }
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
function consume(a: Record, b: Record): byte { return a.x + b.y; }
let observed: byte = consume(make(20), make(30));
function main(): void { asm_sei(); poke($C200, observed); }`;

it("should cover initializer consumption rather than only the producing call", () => {
  const input = effectFixture(SOURCE, "none", false);
  const inventory = input.reference.shared.certificate.inventory;
  const rows = input.candidate.lowered.binder.resultBackings;
  const row = rows?.find((row) => row.destination.kind === "temporary");
  if (!rows || !row || row.destination.kind !== "temporary")
    throw new Error("Missing real anonymous initializer result");
  const id = row.destination.requestId;
  const initializers = inventory.program.initializers;
  if (!initializers) throw new Error("Missing executable initializer lifetimes");
  const initializer = initializers.find(
    (initializer) => initializer.binding === row.caller.function,
  );
  const semantic = initializer?.lifetimes.find((life) => life.value === row.call.operation.result);
  if (!semantic) throw new Error("Missing the anonymous result's actual initializer lifetime");
  expect(semantic.liveAt.length).toBeGreaterThan(1);
  const hash = resultBackingsHash(inventory, rows);
  expect(hash).toMatch(/^[0-9a-f]{64}$/u);
  expect(
    resultBackingsHash(
      {
        ...inventory,
        requests: inventory.requests.map((request) =>
          request.id === id ? { ...request, lifetime: semantic } : request,
        ),
      },
      rows,
    ),
  ).toBe(hash);
  expect(
    resultBackingsHash(
      {
        ...inventory,
        requests: inventory.requests.map((request) =>
          request.id === id
            ? { ...request, lifetime: { ...request.lifetime, liveAt: [row.call.position] } }
            : request,
        ),
      },
      rows,
    ),
  ).toBeNull();
});

it("should require whole-owner coverage when an anonymous result has no semantic lifetime", () => {
  const input = effectFixture(SOURCE, "none", false);
  const original = input.reference.shared.certificate.inventory;
  const rows = input.candidate.lowered.binder.resultBackings;
  const row = rows?.find((row) => row.destination.kind === "temporary");
  if (!rows || !row || row.destination.kind !== "temporary")
    throw new Error("Missing real anonymous initializer result");
  const owner = original.program.semantic.globals.find((global) => global.id === row.call.owner);
  if (!owner) throw new Error("Missing executable initializer owner");
  const initializers = original.program.initializers;
  if (!initializers) throw new Error("Missing executable initializer lifetimes");
  const source = {
    ...original.program,
    initializers: initializers.map((initializer) => ({
      ...initializer,
      lifetimes: initializer.lifetimes.filter((life) => life.value !== row.call.operation.result),
    })),
  };
  const retained = rows.map((relation) =>
    retainResultBacking(Object.freeze({ ...relation }), source),
  );
  const id = row.destination.requestId;
  const inventory = {
    ...original,
    program: source,
    requests: original.requests.map((request) =>
      request.id === id
        ? {
            ...request,
            lifetime: {
              ...request.lifetime,
              liveAt: owner.blocks.flatMap((block) =>
                Array.from({ length: block.operations.length + 1 }, (_, operation) => ({
                  block: block.id,
                  operation,
                })),
              ),
              callsCrossed: owner.blocks.flatMap((block) =>
                block.operations.flatMap((operation) =>
                  operation.kind === "call" || operation.kind === "indirect-call"
                    ? [operation.span]
                    : [],
                ),
              ),
            },
          }
        : request,
    ),
  };
  expect(resultBackingsHash(inventory, retained)).toMatch(/^[0-9a-f]{64}$/u);
  expect(
    resultBackingsHash(
      {
        ...inventory,
        requests: inventory.requests.map((request) =>
          request.id === id
            ? { ...request, lifetime: { ...request.lifetime, liveAt: [row.call.position] } }
            : request,
        ),
      },
      retained,
    ),
  ).toBeNull();
  expect(
    resultBackingsHash(
      {
        ...inventory,
        requests: inventory.requests.map((request) =>
          request.id === id
            ? { ...request, lifetime: { ...request.lifetime, callsCrossed: [] } }
            : request,
        ),
      },
      retained,
    ),
  ).toBeNull();
});

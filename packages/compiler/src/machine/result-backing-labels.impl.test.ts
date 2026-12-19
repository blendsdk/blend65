import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";

const HEADER = `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at: $4000) let first: Record;
place(at: $4100) let second: Record;
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
`;

/** Read an additive internal field without assuming a yet-absent producer record exists. */
function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

/** Require an actual retained collection before testing its original operation identities. */
function records(value: unknown): readonly unknown[] {
  expect(Array.isArray(value)).toBe(true);
  if (!Array.isArray(value)) throw new Error("Missing caller-owned result backing collection");
  return value;
}

describe("caller-owned result backing production", () => {
  it("should retain every direct caller's actual destination and original operation", () => {
    const input = effectFixture(
      HEADER + `function main(): void { asm_sei(); first = make(20); second = make(30); }`,
      "none",
      false,
    );
    const source = input.checked.program;
    const calls = source.semantic.functions.flatMap((fn) =>
      fn.blocks.flatMap((block) =>
        block.operations.filter((operation) => operation.kind === "call"),
      ),
    );
    const retained = records(field(input.candidate.lowered.binder, "resultBackings"));
    expect(retained).toHaveLength(2);
    for (const call of calls) {
      expect(retained.some((record) => field(field(record, "call"), "operation") === call)).toBe(
        true,
      );
    }
    expect(retained.map((record) => field(field(record, "destination"), "kind"))).toEqual([
      "place",
      "place",
    ]);
    expect(field(input.reference.shared.certificate.certificate, "resultBackings")).toEqual(
      retained,
    );
    expect(field(input.reference.shared.certificate.certificate, "resultBackingHash")).toMatch(
      /^[0-9a-f]{64}$/u,
    );
  });

  it("should keep both anonymous argument results alive until their consumption", () => {
    const input = effectFixture(
      HEADER +
        `function consume(a: Record, b: Record): byte { return a.x + b.y; }
function main(): void { asm_sei(); poke($C000, consume(make(20), make(30))); }`,
      "none",
      false,
    );
    const lowered = input.candidate.lowered;
    const retained = records(field(lowered.binder, "resultBackings"));
    expect(retained).toHaveLength(2);
    const ids = retained.map((record) => field(field(record, "destination"), "requestId"));
    expect(new Set(ids).size).toBe(2);
    const requests = input.reference.shared.certificate.inventory.requests.filter((request) =>
      ids.includes(request.id),
    );
    expect(requests).toHaveLength(2);
    const main = input.checked.program.semantic.functions.find((fn) => fn.name === "Game.main");
    const consume = main?.blocks
      .flatMap((block) => block.operations)
      .find(
        (operation) =>
          operation.kind === "call" &&
          input.checked.program.semantic.functions.some(
            (fn) => fn.id === operation.callee && fn.name === "Game.consume",
          ),
      );
    if (!consume || consume.kind !== "call") throw new Error("Missing real consuming call");
    for (const request of requests) {
      expect(request.bytes).toBe(3);
      expect(request.lifetime.callsCrossed).toContain(consume.span);
      expect(request.lifetime.liveAt.length).toBeGreaterThan(1);
    }
    const final = input.reference.shared.certificate.certificate;
    const homes = ids.map((id) => final.homes.find((home) => home.requestId === id));
    expect(homes.every((home) => home?.bytes === 3)).toBe(true);
    expect(homes[0]?.address).not.toBe(homes[1]?.address);
  });

  it("should retain a forwarded destination as the existing incoming result pointer", () => {
    const input = effectFixture(
      HEADER +
        `function wrap(seed: byte): Record { return make(seed); }
function main(): void { asm_sei(); first = wrap(20); second = wrap(30); }`,
      "none",
      false,
    );
    const retained = records(field(input.candidate.lowered.binder, "resultBackings"));
    expect(retained).toHaveLength(3);
    expect(
      retained.filter((record) => field(field(record, "destination"), "kind") === "caller"),
    ).toHaveLength(1);
    expect(
      input.candidate.lowered.inventory.requests.filter(
        (request) => request.reason === "Caller-owned aggregate expression result",
      ),
    ).toHaveLength(0);
  });
});

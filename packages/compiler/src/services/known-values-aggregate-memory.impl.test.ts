import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { knownValueMemory } from "./known-values-memory.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticOperation } from "../semantic/operations.js";

const TYPES = `module Game;
struct Pair { left: byte; right: byte; }
struct Outer { pair: Pair; tag: byte; }
place(at: $8000) let bitmap: byte[8000];
`;
const FILL = `for (let i: word = 0; i < 8000; i += 1) { bitmap[i] = 0; }`;
const PURE = `${TYPES}
function make(): Outer { return { pair: { left: 1, right: 2 }, tag: 3 }; }
function main(): void { ${FILL}
  let item: Outer = make(); poke($C100, item.pair.left);
}`;

/** Find actual aggregate bytes, not a pointer slot whose type happens to be aggregate. */
function aggregateHome(input: ReturnType<typeof effectFixture>) {
  const { certificate } = input.reference.shared;
  const requests = certificate.inventory.requests.filter(
    (r) =>
      r.storageClass === "temporary" &&
      r.binding === null &&
      r.bytes === 2 &&
      (r.type?.kind === "array" || r.type?.kind === "struct"),
  );
  expect(requests).toHaveLength(1);
  const request = requests[0]!;
  const home = certificate.certificate.homes.find((h) => h.requestId === request.id);
  if (home === undefined) throw new Error("Missing actual aggregate home");
  return { request, home };
}

describe("private aggregate construction versus pointer-visible backing", () => {
  it("should keep pure compiler construction bytes known despite an unproved firmware route", () => {
    const input = effectFixture(PURE, "size", false);
    const { request, home } = aggregateHome(input);
    expect(request.lifetime.callsCrossed).toEqual([]);
    const { layout, certificate } = input.reference.shared;
    const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
    for (let at = home.address; at < home.address + home.bytes; at++)
      expect(memory.bytes.has(at)).toBe(true);
  });

  it.each([
    ["literal argument", "", "consume({ left: 1, right: 2 })"],
    [
      "returned argument",
      "function make(): Pair { return { left: 1, right: 2 }; }",
      "consume(make())",
    ],
  ])(
    "should exclude the %s backing read by another function through a pointer",
    (_kind, make, call) => {
      const input = effectFixture(
        `${TYPES}
      function consume(pair: const Pair): byte { return pair.left; }
      ${make}
      function main(): void { ${FILL} poke($C100, ${call}); }`,
        "size",
        false,
      );
      const { home } = aggregateHome(input);
      const { layout, certificate } = input.reference.shared;
      const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
      for (let at = home.address; at < home.address + home.bytes; at++)
        expect(memory.bytes.has(at)).toBe(false);
    },
  );

  it("should refuse private-construction status when its lifetime facts are absent", () => {
    const input = effectFixture(PURE, "size", false);
    const { request, home } = aggregateHome(input);
    const { layout, certificate } = input.reference.shared;
    const missing = {
      ...certificate,
      inventory: {
        ...certificate.inventory,
        requests: certificate.inventory.requests.map((r) =>
          r.id === request.id ? { ...r, lifetime: { ...r.lifetime, liveAt: [] } } : r,
        ),
      },
    };
    const memory = knownValueMemory(layout.program, missing, input.checked.profile.cpu);
    for (let at = home.address; at < home.address + home.bytes; at++)
      expect(memory.bytes.has(at)).toBe(false);
  });

  it("should exclude a request whose value differs from the construction at the same source span", () => {
    const input = effectFixture(PURE, "size", false);
    const { request, home } = aggregateHome(input);
    const { layout, certificate } = input.reference.shared;
    const mismatched = {
      ...certificate,
      inventory: {
        ...certificate.inventory,
        requests: certificate.inventory.requests.map((r) =>
          r === request ? { ...r, value: `${request.value}:other` } : r,
        ),
      },
    };
    const memory = knownValueMemory(layout.program, mismatched, input.checked.profile.cpu);
    for (let at = home.address; at < home.address + home.bytes; at++)
      expect(memory.bytes.has(at)).toBe(false);
  });

  it.each(["platform", "place-address", "return"] as const)(
    "should exclude construction bytes live at a %s boundary",
    (boundary) => {
      const input = effectFixture(PURE, "size", false);
      const { request, home } = aggregateHome(input);
      const { layout, certificate } = input.reference.shared;
      const program = certificate.inventory.program;
      const semantic = program.semanticBeforeProjection ?? program.semantic;
      const owner = semantic.functions.find(
        (fn) => bindingIdentityKey(fn.id) === bindingIdentityKey(request.owner),
      );
      const block = owner?.blocks.find((block) =>
        block.operations.some(
          (op) => op.kind === "aggregate" && `aggregate:${op.result}` === request.value,
        ),
      );
      const construction = block?.operations.find(
        (op) => op.kind === "aggregate" && `aggregate:${op.result}` === request.value,
      );
      const bitmap = semantic.globals.find((global) => global.type.kind === "array");
      if (
        owner === undefined ||
        block === undefined ||
        construction?.kind !== "aggregate" ||
        bitmap === undefined
      )
        throw new Error("Missing actual construction ownership");

      // Keep the real home and extend its recorded lifetime to one denied boundary.
      const operation: SemanticOperation =
        boundary === "place-address"
          ? {
              kind: "place-address",
              result: `${construction.result}:address`,
              type: { kind: "scalar", name: "word" },
              integer: null,
              span: construction.span,
              place: { root: bitmap.id, rootType: bitmap.type, path: [] },
            }
          : {
              kind: "platform",
              result: null,
              arguments: [],
              capability: "c64.video.waitNextFrame",
              effect: "ordered-wait",
              type: { kind: "scalar", name: "void" },
              span: construction.span,
            };
      const changedSemantic = {
        ...semantic,
        functions: semantic.functions.map((fn) =>
          fn !== owner
            ? fn
            : {
                ...fn,
                result: boundary === "return" ? construction.type : fn.result,
                blocks: fn.blocks.map((entry) =>
                  entry !== block
                    ? entry
                    : {
                        ...entry,
                        operations:
                          boundary === "return"
                            ? entry.operations
                            : [...entry.operations, operation],
                        terminator:
                          boundary === "return"
                            ? { kind: "return" as const, value: construction.result }
                            : entry.terminator,
                      },
                ),
              },
        ),
      };
      const atBoundary = {
        ...certificate,
        inventory: {
          ...certificate.inventory,
          program: {
            ...program,
            semantic: changedSemantic,
            semanticBeforeProjection: changedSemantic,
          },
          requests: certificate.inventory.requests.map((r) =>
            r !== request
              ? r
              : {
                  ...r,
                  lifetime: {
                    ...r.lifetime,
                    liveAt: [
                      ...r.lifetime.liveAt,
                      {
                        block: block.id,
                        operation: block.operations.length,
                      },
                    ],
                  },
                },
          ),
        },
      };
      const memory = knownValueMemory(layout.program, atBoundary, input.checked.profile.cpu);
      for (let at = home.address; at < home.address + home.bytes; at++)
        expect(memory.bytes.has(at)).toBe(false);
    },
  );
});

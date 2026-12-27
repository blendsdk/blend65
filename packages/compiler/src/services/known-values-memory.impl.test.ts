import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { knownValueMemory } from "./known-values-memory.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { addressFormedBindings } from "../storage/run-time-read-protection.js";
import { reuseKnownValues } from "../machine/known-values.js";
import { checkKnownValues } from "../machine/known-values-check.js";
import { externalStoredWrites } from "./entry-firmware-writes.js";
import { storedWriters, storedWriterFootprints } from "./entry-stored-writers.js";

/** A placed own byte supplies a legal persistent destination for the editor pointer. */
function fixture(redirect: boolean) {
  return effectFixture(
    `module Game;
place(at: $C200) let editorByte: byte;
function main(): void {
  let own: byte = 7;
  ${redirect ? "pokew($D1, $C200); poke($D3, 0); poke($CC, 0); poke($CD, 1);" : ""}
  poke($C100, own); poke($C101, own); while (true) {}
}`,
    "size",
    false,
  );
}

/** Source exposure must not taint an unrelated language-private scalar in the same body. */
const REDIRECT = `module Game;
function main(): void {
  let exposed: byte = 7; let hidden: byte = 11;
  let observed: byte = peek(&exposed) + peek(peekw($C110));
  poke($D1, $02); poke($D2, 0);
  poke($D3, 0); poke($CC, 0); poke($CD, 1);
  poke($C100, exposed); poke($C101, hidden);
  poke($C102, exposed); poke($C103, hidden);
  poke($C104, observed);
  while (true) {}
}`;

/** Match a real local request by its declaration span, not by an invented frame address. */
function localHome(input: ReturnType<typeof effectFixture>, name: string) {
  const { certificate } = input.reference.shared;
  const request = certificate.inventory.requests.find((request) => {
    const span = request.binding?.span;
    const source = input.checked.snapshot.sources.find(
      (source) => source.sourceId === span?.sourceId,
    );
    if (span === undefined || source === undefined) return false;
    const text = source.text.slice(span.start, span.end);
    return (
      text === name ||
      new RegExp(`^(?:let|const)\\s+${name}\\b`, "u").test(text) ||
      input.checked.bindingNames.get(bindingIdentityKey(request.binding!)) === name
    );
  });
  if (request === undefined)
    throw new Error(
      `Missing real local ${name}: ` +
        JSON.stringify(
          certificate.inventory.requests
            .filter((r) => r.binding !== null)
            .map((r) => ({
              name: input.checked.bindingNames.get(bindingIdentityKey(r.binding!)),
              span: r.binding?.span,
            })),
        ),
    );
  const home = certificate.certificate.homes.find((home) => home.requestId === request.id);
  if (home === undefined) throw new Error(`Missing home for ${name}`);
  return { request, home };
}

/** Use the allocator's real numeric address without leaking a local borrow through an intrinsic. */
function redirected(target: "exposed" | "hidden" = "exposed") {
  const first = effectFixture(REDIRECT, "size", false);
  const address = localHome(first, target).home.address;
  const source = REDIRECT.replace(
    "poke($D1, $02); poke($D2, 0);",
    `poke($D1, ${address & 255}); poke($D2, ${address >> 8});`,
  );
  const result = effectFixture(source, "size", false);
  expect(localHome(result, target).home.address).toBe(address);
  return result;
}

describe("known-value memory and asynchronous firmware", () => {
  it("should exclude compiler-private bytes inside a finite known firmware write range", () => {
    const input = effectFixture(
      `module Game;
      function main(): void {
        let own: word = peekw($C110);
        poke($C100, byte(own + 1)); poke($C101, byte(own + 2));
        while (true) {}
      }`,
      "size",
      false,
    );
    const { layout, certificate } = input.reference.shared;
    const charge = () => true;
    const writers = storedWriters(layout.program, charge)!;
    const footprints = storedWriterFootprints(layout.program, writers, new Map(), charge)!;
    const external = externalStoredWrites(layout.program, writers, footprints, charge);
    const request = certificate.inventory.requests.find(
      (r) => r.binding === null && r.storageClass === "temporary",
    );
    const home = certificate.certificate.homes.find((h) => h.requestId === request?.id);
    if (home === undefined) throw new Error("Missing actual compiler temporary");
    const range = external.writes
      .flatMap((ranges) => ranges ?? [])
      .find((range) => range.start >= 2 && range.start < 0xd000 && range.length >= home.bytes);
    if (range === undefined) throw new Error("Missing finite firmware footprint");
    const overlapping = {
      ...certificate,
      certificate: {
        ...certificate.certificate,
        homes: certificate.certificate.homes.map((entry) =>
          entry === home ? { ...entry, address: range.start } : entry,
        ),
      },
    };
    const control = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
    expect(control.bytes.has(home.address)).toBe(true);
    const memory = knownValueMemory(layout.program, overlapping, input.checked.profile.cpu);
    for (let at = range.start; at < range.start + home.bytes; at++)
      expect(memory.bytes.has(at)).toBe(false);
  });

  it.each(["exposed", "hidden"] as const)(
    "should refuse the %s numeric cursor target but keep compiler temporaries",
    (target) => {
      const input = redirected(target);
      const { layout, certificate } = input.reference.shared;
      const exposed = localHome(input, "exposed");
      const hidden = localHome(input, "hidden");
      const formed = addressFormedBindings(certificate.inventory.program.semantic);
      expect(formed.has(bindingIdentityKey(exposed.request.binding!))).toBe(true);
      expect(formed.has(bindingIdentityKey(hidden.request.binding!))).toBe(false);
      const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
      expect(memory).toBeDefined();
      expect(memory!.bytes.has(exposed.home.address)).toBe(false);
      expect(memory!.bytes.has(hidden.home.address)).toBe(false);
      const temporary = certificate.inventory.requests.find(
        (r) =>
          r.binding === null &&
          r.storageClass === "temporary" &&
          certificate.certificate.homes.some(
            (h) => h.requestId === r.id && memory!.bytes.has(h.address),
          ),
      );
      expect(temporary).toBeDefined();
      const result = reuseKnownValues(layout.program, input.checked.profile.cpu, memory!);
      expect(result.edits.length).toBeGreaterThan(0);
      expect(
        result.edits.some((edit) =>
          edit.before.some(
            (i) =>
              i.opcode === "lda" &&
              i.mode !== "immediate" &&
              i.operand?.kind === "absolute" &&
              i.operand.value === exposed.home.address,
          ),
        ),
      ).toBe(false);
      expect(checkKnownValues(layout.program, result.program, result.edits, memory!)).toBe(true);
    },
  );

  it.each([0xd020, 0xc100])(
    "should keep declared homes eligible for a harmless raw write at $%s",
    (address) => {
      const input = effectFixture(
        `module Game; function main():void {
      let own:byte=7; poke(${address},0); poke($C101,own); poke($C102,own); }`,
        "size",
        false,
      );
      const { layout, certificate } = input.reference.shared;
      const own = localHome(input, "own");
      const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
      expect(memory.bytes.has(own.home.address)).toBe(true);
    },
  );

  it("should apply the exposed requirement to a compiler temporary sharing that physical byte", () => {
    const input = redirected();
    const { layout, certificate } = input.reference.shared;
    const exposed = localHome(input, "exposed");
    const temporary = certificate.inventory.requests.find(
      (r) => r.binding === null && r.storageClass === "temporary",
    );
    if (temporary === undefined) throw new Error("Missing actual compiler temporary");
    const shared = {
      ...certificate,
      certificate: {
        ...certificate.certificate,
        homes: certificate.certificate.homes.map((home) =>
          home.requestId === temporary.id ? { ...home, address: exposed.home.address } : home,
        ),
      },
    };
    const memory = knownValueMemory(layout.program, shared, input.checked.profile.cpu);
    expect(memory.bytes.has(exposed.home.address)).toBe(false);
  });

  it("should treat missing source ownership facts as exposure rather than private storage", () => {
    const input = redirected();
    const { layout, certificate } = input.reference.shared;
    const hidden = localHome(input, "hidden");
    const missing = {
      ...certificate,
      inventory: {
        ...certificate.inventory,
        program: {
          ...certificate.inventory.program,
          semantic: {
            ...certificate.inventory.program.semantic,
            functions: [],
          },
        },
      },
    };
    const memory = knownValueMemory(layout.program, missing, input.checked.profile.cpu);
    expect(memory).toBeDefined();
    expect(memory!.bytes.has(hidden.home.address)).toBe(false);
  });

  it("should retain proved own RAM bytes while stock firmware routing is intact", () => {
    const input = fixture(false);
    const { layout, certificate } = input.reference.shared;
    const memory = knownValueMemory(layout.program, certificate, input.checked.profile.cpu);
    expect(memory).toBeDefined();
    expect(memory!.bytes.size).toBeGreaterThan(0);
    expect(
      [...memory!.bytes].every(
        (byte) => (byte >= 2 && byte < 0x90) || (byte >= 0x0800 && byte < 0xd000),
      ),
    ).toBe(true);
  });

  it("should never classify a persistent compiler request as a dead-store byte", () => {
    const input = effectFixture(
      `module Game; let answer: byte;
      function main(): void { let own: byte = 7; answer = own; }`,
      "size",
      false,
    );
    const { layout, certificate } = input.reference.shared;
    const persistent = {
      ...certificate,
      inventory: {
        ...certificate.inventory,
        requests: certificate.inventory.requests.map((request) => ({
          ...request,
          storageClass: "temporary" as const,
          binding: null,
          persistent: true,
        })),
      },
    };
    const memory = knownValueMemory(layout.program, persistent, input.checked.profile.cpu);
    expect(memory).toBeDefined();
    const transient = {
      ...persistent,
      inventory: {
        ...persistent.inventory,
        requests: persistent.inventory.requests.map((request) => ({
          ...request,
          persistent: false,
        })),
      },
    };
    const control = knownValueMemory(layout.program, transient, input.checked.profile.cpu);
    expect([...control!.privateBytes.values()].some((bytes) => bytes.size > 0)).toBe(true);
    expect([...memory!.privateBytes.values()].every((bytes) => bytes.size === 0)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { FinalObserverInput } from "./size-observers.js";
import { validateSizeObservers } from "./size-observers.js";
import { validateNamedBorrows } from "./size-observer-borrows.js";

/** One routine called on two placed records keeps its ordinary pointer parameter. */
function shared(parameter: "const Rec" | "Rec", body: string): FinalObserverInput {
  return effectFixture(
    `module Game;struct Rec { a: byte; b: byte; c: byte; }place(at: $C100) let object: Rec;place(at: $C110) let other: Rec;function visit(r: ${parameter}): void { ${body} }function main(): void { object.a = peek($C300); object.b = peek($C301); object.c = peek($C302); other.a = peek($C310); other.b = peek($C311); other.c = peek($C312); visit(object); poke($C203, object.b); visit(other); poke($C204, other.c); }`,
    "size",
    false,
    "original",
  );
}

const READS = "if (r.b == 0) { poke($C201, r.c); } else { poke($C202, r.a); }";
const WRITES = "if (r.a == 0) { r.b = 5; poke($C201, r.c); } else { r.c = 6; poke($C202, r.b); }";

/** The refusal reason, or the completed kind when the candidate is accepted. */
function verdict(input: FinalObserverInput): string {
  const result = validateSizeObservers(input);
  return result.kind === "complete" ? "complete" : result.reason;
}

/** Two compiler-allocated records passed to one routine that writes through its pointer. */
const LOCALS = `module Game;struct Rec { a: byte; b: byte; c: byte; }function visit(r: Rec): void { ${WRITES} }function main(): void { let first: Rec = { a: peek($C300), b: peek($C301), c: peek($C302) }; let second: Rec = { a: peek($C310), b: peek($C311), c: peek($C312) }; visit(first); poke($C203, first.b); visit(second); poke($C204, second.c); poke($C205, first.c); }`;

/** The same two records, passed to `outer`, which forwards its pointer or uses helpers. */
function viaOuter(routines: string): string {
  return `module Game;struct Rec { a: byte; b: byte; c: byte; }${routines}function main(): void { let first: Rec = { a: peek($C300), b: peek($C301), c: peek($C302) }; let second: Rec = { a: peek($C310), b: peek($C311), c: peek($C312) }; outer(first); poke($C203, first.b); outer(second); poke($C204, second.c); poke($C205, first.c); }`;
}

const FORWARDED = viaOuter(
  "function inner(r: Rec): void { if (r.a == 0) { r.b = 5; } else { r.c = 6; } }function outer(r: Rec): void { inner(r); poke($C201, r.b); }",
);
const CONST_FORWARDED = viaOuter(
  "function inner(r: const Rec): void { if (r.a == 0) { poke($C201, r.b); } else { poke($C202, r.c); } }function outer(r: const Rec): void { inner(r); poke($C203, r.b); }",
);
/** Three routines deep, ending in one that needs a runtime helper. */
const DEEP = viaOuter(
  "function leaf(r: Rec): void { r.b = r.a * r.c; poke($C201, r.b / 3); }function mid(r: Rec): void { leaf(r); poke($C202, r.a); }function outer(r: Rec): void { mid(r); poke($C203, r.c); }",
);
/** An interrupt handler forwards a record that the main program never touches. */
const INTERRUPT_FORWARDED = `module Game;import { setIRQ, restoreIRQ } from c64.system;struct Rec { a: byte; b: byte; c: byte; }place(at: $C100) let object: Rec;place(at: $C120) let third: Rec;function inner(r: Rec): void { r.b = r.a + 1; }function outer(r: Rec): void { inner(r); }interrupt function onIRQ(): void { outer(third); }function main(): void { asm_cli(); setIRQ(&onIRQ); poke($C201, object.a); restoreIRQ(); }`;
/** A scalar parameter's address names that parameter's own home, never a caller's record. */
const SCALAR_ADDRESS = `module Game;function inner(p: word): void { poke($C201, peek(p)); }function outer(v: word): void { inner(&v); }function main(): void { outer(peekw($C300)); outer(peekw($C310)); }`;
const HELPERS = viaOuter("function outer(r: Rec): void { r.b = r.a * r.c; poke($C201, r.b / 3); }");

/** Two placed records passed to one routine while an interrupt handler runs `write`. */
function withInterrupt(write: string): string {
  return `module Game;import { setIRQ, restoreIRQ } from c64.system;struct Rec { a: byte; b: byte; c: byte; }place(at: $C100) let object: Rec;place(at: $C110) let other: Rec;let count: byte;function visit(r: const Rec): void { if (r.b == 0) { poke($C201, r.c); } else { poke($C202, r.a); } }interrupt function onIRQ(): void { ${write} }function main(): void { object.a = peek($C300); object.b = peek($C301); object.c = peek($C302); other.a = peek($C310); other.b = peek($C311); other.c = peek($C312); asm_cli(); setIRQ(&onIRQ); visit(object); visit(other); restoreIRQ(); }`;
}

type Certificate = FinalObserverInput["candidate"]["shared"]["certificate"]["certificate"];

/** The candidate's storage request for one named binding of one routine. */
function request(input: FinalObserverInput, owner: string, name: string) {
  const found = input.candidate.shared.certificate.inventory.requests.filter(
    (candidate) =>
      candidate.binding !== null &&
      input.checked.bindingNames.get(bindingIdentityKey(candidate.owner)) === owner &&
      input.checked.bindingNames.get(bindingIdentityKey(candidate.binding))?.split(".").at(-1) ===
        name,
  );
  if (found.length !== 1) throw new Error(`Expected one storage request for ${owner} ${name}`);
  return found[0]!;
}

/** Replace the candidate's storage certificate; the reference stays genuine. */
function withCertificate(
  input: FinalObserverInput,
  change: (certificate: Certificate) => Certificate,
): FinalObserverInput {
  const shared = input.candidate.shared;
  return {
    ...input,
    candidate: {
      ...input.candidate,
      shared: {
        ...shared,
        certificate: { ...shared.certificate, certificate: change(shared.certificate.certificate) },
      },
    },
  };
}

/** The borrow proof's refusal reason, or its completed kind. */
function borrowVerdict(input: FinalObserverInput): string {
  const result = validateNamedBorrows(input);
  return result.kind === "complete" ? "complete" : result.reason;
}

describe("a routine shared by several records", () => {
  it("should accept read-only borrows of two records through one pointer parameter", () => {
    expect(verdict(shared("const Rec", READS))).toBe("complete");
  });

  it("should accept writes through the pointer parameter of a shared routine", () => {
    expect(verdict(shared("Rec", WRITES))).toBe("complete");
  });

  it("should accept two compiler-allocated records passed to the same routine", () => {
    const input = effectFixture(LOCALS, "size", false, "original");
    expect(borrowVerdict(input)).toBe("complete");
    expect(verdict(input)).toBe("complete");
  });

  it("should refuse when the routine's own storage overlaps a record it borrows", () => {
    const input = effectFixture(LOCALS, "size", false, "original");
    const first = request(input, "Game.main", "first");
    const parameter = request(input, "Game.visit", "r");
    const changed = withCertificate(input, (certificate) => {
      const target = certificate.homes.find(({ requestId }) => requestId === first.id)!;
      return {
        ...certificate,
        homes: certificate.homes.map((home) =>
          home.requestId === parameter.id ? { ...home, address: target.address } : home,
        ),
      };
    });
    expect(borrowVerdict(changed)).toBe(
      "Borrowed object overlaps or lacks conflict proof against live call storage",
    );
  });

  it("should refuse when no interference separates the record from the routine's storage", () => {
    const input = effectFixture(LOCALS, "size", false, "original");
    const first = request(input, "Game.main", "first");
    const parameter = request(input, "Game.visit", "r");
    const changed = withCertificate(input, (certificate) => {
      const interference = certificate.interference.filter(
        ({ left, right }) =>
          !(
            (left === first.id && right === parameter.id) ||
            (left === parameter.id && right === first.id)
          ),
      );
      expect(interference.length).toBe(certificate.interference.length - 1);
      return { ...certificate, interference };
    });
    expect(borrowVerdict(changed)).toBe(
      "Borrowed object overlaps or lacks conflict proof against live call storage",
    );
  });

  it("should accept a record that a shared routine forwards to another shared routine", () => {
    const input = effectFixture(FORWARDED, "size", false, "original");
    expect(borrowVerdict(input)).toBe("complete");
    expect(verdict(input)).toBe("complete");
  });

  it("should accept a read-only record forwarded to another shared routine", () => {
    const input = effectFixture(CONST_FORWARDED, "size", false, "original");
    expect(borrowVerdict(input)).toBe("complete");
    expect(verdict(input)).toBe("complete");
  });

  it("should accept a record forwarded through three routines to one that uses a helper", () => {
    const input = effectFixture(DEEP, "size", false, "original");
    expect(borrowVerdict(input)).toBe("complete");
    expect(verdict(input)).toBe("complete");
  });

  it("should refuse when the deepest forwarded-to routine's storage overlaps the record", () => {
    const input = effectFixture(DEEP, "size", false, "original");
    const first = request(input, "Game.main", "first");
    const leaf = request(input, "Game.leaf", "r");
    const changed = withCertificate(input, (certificate) => {
      const target = certificate.homes.find(({ requestId }) => requestId === first.id)!;
      return {
        ...certificate,
        homes: certificate.homes.map((home) =>
          home.requestId === leaf.id ? { ...home, address: target.address } : home,
        ),
      };
    });
    expect(borrowVerdict(changed)).toBe(
      "Borrowed object overlaps or lacks conflict proof against live call storage",
    );
  });

  // Writes through a pointer an interrupt handler forwards are not yet proved; the
  // build keeps the ordinary form instead of trusting them.
  it("should keep refusing writes through a record an interrupt handler forwards", () => {
    const input = effectFixture(INTERRUPT_FORWARDED, "size", false, "original");
    expect(borrowVerdict(input)).toBe("Asynchronous entry writes an unproved binding");
  });

  it("should not treat the address of a scalar parameter as a forwarded record", () => {
    const input = effectFixture(SCALAR_ADDRESS, "size", false, "original");
    expect(borrowVerdict(input)).toBe("Address transport has no complete named aggregate backing");
  });

  it("should refuse when a forwarded-to routine's storage overlaps the record", () => {
    const input = effectFixture(FORWARDED, "size", false, "original");
    const first = request(input, "Game.main", "first");
    const inner = request(input, "Game.inner", "r");
    const changed = withCertificate(input, (certificate) => {
      const target = certificate.homes.find(({ requestId }) => requestId === first.id)!;
      return {
        ...certificate,
        homes: certificate.homes.map((home) =>
          home.requestId === inner.id ? { ...home, address: target.address } : home,
        ),
      };
    });
    expect(borrowVerdict(changed)).toBe(
      "Borrowed object overlaps or lacks conflict proof against live call storage",
    );
  });

  it("should refuse when a helper's scratch storage overlaps a borrowed record", () => {
    const input = effectFixture(HELPERS, "size", false, "original");
    expect(borrowVerdict(input)).toBe("complete");
    const first = request(input, "Game.main", "first");
    const helper =
      input.candidate.shared.certificate.certificate.helperCalls[0]?.helperRequestIds[0];
    if (helper === undefined) throw new Error("Expected helper scratch storage");
    const changed = withCertificate(input, (certificate) => {
      const target = certificate.homes.find(({ requestId }) => requestId === first.id)!;
      return {
        ...certificate,
        homes: certificate.homes.map((home) =>
          home.requestId === helper ? { ...home, address: target.address } : home,
        ),
      };
    });
    expect(borrowVerdict(changed)).toBe(
      "Borrowed object overlaps or lacks conflict proof against live call storage",
    );
  });

  // Copying or returning the caller's record needs an object proof that a
  // pass-through pointer does not have, so those builds keep the fallback.
  it.each([
    [
      "copies it into a local",
      "function outer(r: Rec): void { let copy: Rec = r; copy.b = 1; poke($C201, copy.b); poke($C202, r.b); }",
      "A forwarded pointer parameter reaches a consumer without an ordinary pointer parameter",
    ],
    [
      "copies it into a global",
      "let keep: Rec;function outer(r: Rec): void { keep = r; poke($C201, keep.b); }",
      "A forwarded pointer parameter reaches a consumer without an ordinary pointer parameter",
    ],
    [
      "returns it from another routine",
      "function pick(r: Rec): Rec { return r; }function outer(r: Rec): void { let got: Rec = pick(r); poke($C201, got.b); }",
      "A forwarded pointer parameter reaches a return or branch",
    ],
  ])("should keep refusing a shared routine that %s", (_, routines, reason) => {
    expect(borrowVerdict(effectFixture(viaOuter(routines), "size", false, "original"))).toBe(
      reason,
    );
  });

  it("should refuse a shared borrow of a record that an interrupt handler writes", () => {
    const input = effectFixture(withInterrupt("object.b = 9;"), "size", false, "original");
    expect(borrowVerdict(input)).toBe("Borrowed object overlaps an asynchronous write");
  });

  it("should accept a shared borrow while an interrupt handler writes other data", () => {
    const input = effectFixture(withInterrupt("count = count + 1;"), "size", false, "original");
    expect(borrowVerdict(input)).toBe("complete");
    expect(verdict(input)).toBe("complete");
  });

  it("should refuse when the borrowed record has no backing bytes", () => {
    const input = effectFixture(LOCALS, "size", false, "original");
    const first = request(input, "Game.main", "first");
    const changed = withCertificate(input, (certificate) => ({
      ...certificate,
      homes: certificate.homes.filter(({ requestId }) => requestId !== first.id),
    }));
    expect(borrowVerdict(changed)).toBe(
      "A named aggregate has no actual complete backing in both layouts",
    );
  });
});

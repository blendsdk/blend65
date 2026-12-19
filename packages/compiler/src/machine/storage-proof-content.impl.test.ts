import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import * as provenance from "./lowering-provenance.js";
import { storageProofContent } from "./lowering-provenance.js";

it("should expose a read-only observation of the original storage certificate and source", () => {
  const input = effectFixture("module Game; function main(): void {}", "none", false);
  const observe: unknown = Reflect.get(provenance, "storageProofContent");
  expect(typeof observe).toBe("function");
  if (typeof observe !== "function") throw new Error("Missing storage proof observer");
  const certificate = input.reference.shared.certificate.certificate;
  const source = input.checked.program;
  const before: unknown = observe(certificate, source);
  const repeat: unknown = observe(certificate, source);
  expect(repeat).toEqual(before);
  expect(before).toMatchObject({
    fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/u),
    references: expect.arrayContaining([certificate, source]),
  });
});

it("should distinguish a copied certificate even when its observed values have not changed", () => {
  const input = effectFixture("module Game; function main(): void {}", "none", false);
  const certificate = input.reference.shared.certificate.certificate;
  const before = storageProofContent(certificate, input.checked.program);
  const copy = { ...certificate };
  const after = storageProofContent(copy, input.checked.program);
  expect(after.fingerprint).toBe(before.fingerprint);
  expect(after.references[0]).toBe(copy);
  expect(before.references[0]).toBe(certificate);
  expect(after.references[0]).not.toBe(before.references[0]);
});

it("should observe both nested Set membership and same-content Set replacement", () => {
  const input = effectFixture(
    `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at:$4000) let records: Record[4];
function make(seed: byte): Record { return { x:seed, y:seed+1, z:seed+2 }; }
function main(): void {
  asm_sei(); for(let i:word=0;i<4;i+=1) { records[i]=make(byte(i)); }
}`,
    "none",
    false,
  );
  const certificate = input.reference.shared.certificate.certificate;
  const relation = certificate.resultBackings?.find(
    (row) => row.destination.kind === "place" && row.destination.offsets?.premises.length,
  );
  if (!relation || relation.destination.kind !== "place" || !relation.destination.offsets)
    throw new Error("Missing actual nested guard proof");
  const fact = relation.destination.offsets.premises[0]!;
  const destination = relation.destination;
  const offsets = relation.destination.offsets;
  const members = fact.members;
  if (!(members instanceof Set)) throw new Error("Missing observed source membership Set");
  const before = storageProofContent(certificate, input.checked.program);
  members.add("foreign-member");
  expect(storageProofContent(certificate, input.checked.program).fingerprint).not.toBe(
    before.fingerprint,
  );
  members.delete("foreign-member");
  expect(storageProofContent(certificate, input.checked.program).fingerprint).toBe(
    before.fingerprint,
  );
  const copied = { ...fact, members: new Set(members) };
  const after = storageProofContent(
    {
      ...certificate,
      resultBackings: certificate.resultBackings!.map((row) =>
        row !== relation
          ? row
          : {
              ...relation,
              destination: {
                ...destination,
                offsets: {
                  ...offsets,
                  premises: [copied],
                },
              },
            },
      ),
    },
    input.checked.program,
  );
  expect(after.references.some((reference) => reference === copied.members)).toBe(true);
  expect(before.references.some((reference) => reference === copied.members)).toBe(false);
});

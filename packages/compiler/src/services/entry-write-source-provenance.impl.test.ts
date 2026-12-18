import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { cycleRawWriteAddress } from "./entry-write-address.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { writeProvenanceResolver } from "./entry-write-provenance.js";

/** Lower real source so local copies and operator nesting retain their actual identities. */
function fixture(body: string, helpers = "") {
  const program = effectFixture(
    `module Game; ${helpers} function main():void { ${body} }`,
    "none",
    false,
  ).reference.shared.layout.program;
  const operation = program.cycleSource?.semantic.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .filter((op) => op.kind === "memory-write")
    .at(-1);
  if (!operation) throw new Error("Missing actual raw write");
  return { program, operation };
}

it.each(["write($0100);", "forward($0100);"])(
  "should retain the pinned address through scalar copies in %s",
  (body) => {
    const { program, operation } = fixture(
      body,
      `function write(address:word):void { let p:word=address; poke(p,42); }
       function forward(address:word):void { let p:word=address; let q:word=p; write(q); }`,
    );
    expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
  },
);

it.each(["write(peekw($C110));", "forward(peekw($C110));"])(
  "should retain genuinely runtime provenance through scalar copies in %s",
  (body) => {
    const { program, operation } = fixture(
      body,
      `function write(address:word):void { let p:word=address; poke(p,42); }
       function forward(address:word):void { let p:word=address; let q:word=p; write(q); }`,
    );
    expect(cycleRawWriteAddress(program, operation).kind).toBe("unbounded");
    expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
  },
);

it.each([
  "(peekw($C110)&$01FF)^$0100",
  "(peekw($C110)&$01FF)+$0100",
  "(peekw($C110)&$01FF)-$0100",
  "(peekw($C110)&$01FF)|$0100",
  "(peekw($C110)&$01FF)&$0100",
  "(peekw($C110)>>8)^$0100",
  "(peekw($C110)<<8)^$0100",
  "(peekw($C110)|$FE00)^$FF00",
])("should not erase a nested address constraint in %s", (address) => {
  const { program, operation } = fixture(`poke(${address},42);`);
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it.each(["peekw($C110)^$0100", "peekw($C110)+$0100", "peekw($C110)-$0100"])(
  "should price a modelled full-word runtime transformation in %s",
  (address) => {
    const { program, operation } = fixture(`poke(${address},42);`);
    expect(cycleRawWriteAddress(program, operation).kind).toBe("unbounded");
    expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
  },
);

it("should not treat cancellation of two copies as unrelated runtime data", () => {
  const { program, operation } = fixture("let p:word=peekw($C110); let q:word=p; poke(p^q,42);");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should keep banking and vector obligations for a masked four-page XOR", () => {
  expect((0x0301 & 0x03ff) ^ 0x0300).toBe(0x0001);
  expect((0x0014 & 0x03ff) ^ 0x0300).toBe(0x0314);
  const { program, operation } = fixture("poke((peekw($C110)&$03FF)^$0300,42);");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  const context = closedExecutionContext(program);
  expect(context?.mapping).toBeUndefined();
  expect(context?.interruptsClosed).toBe(false);
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should not call a raw read of known resident bytes a runtime input", () => {
  const { program, operation } = fixture(
    "poke(peekw($C110),42);",
    "place(at:$C110) const address:word=$0100;",
  );
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
});

it("should not call a raw read with explicit stored bytes a runtime input", () => {
  const { program, operation } = fixture("poke($C110,0); poke($C111,1); poke(peekw($C110),42);");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
});

it("should not assume overlapping word and byte reads are independent runtime inputs", () => {
  const { program, operation } = fixture("let p:word=peekw($C110); poke(p^word(peek($C110)),42);");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
});

it("should keep unresolved reassignment provenance unknown", () => {
  const { program, operation } = fixture(
    "let p:word=peekw($C110); p=destination(); poke(p,42);",
    "function destination():word { return $0100; }",
  );
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
});

it("should not follow an exposed scalar copy as an unaliased definition", () => {
  const { program, operation } = fixture("let p:word=peekw($C110); pokew(&p,$0100); poke(p,42);");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
});

it("should retain the alias obligation when a copied scalar is exposed to a callee", () => {
  const { program } = fixture(
    "let p:word=peekw($C110); overwrite(&p); poke(p,42);",
    "function overwrite(address:word):void { pokew(address,$0100); }",
  );
  const semantic = program.cycleSource?.semantic;
  if (!semantic) throw new Error("Missing actual checked source");
  const operation = semantic.functions
    .find((fn) => bindingIdentityKey(fn.id) === bindingIdentityKey(semantic.main))
    ?.blocks.flatMap((block) => block.operations)
    .find((op) => op.kind === "memory-write");
  if (!operation) throw new Error("Missing actual main raw write");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
});

it("should reject an exposed copy independently of physical read-interference guards", () => {
  const { program } = fixture(
    "let p:word=peekw($C110); overwrite(&p); poke(p,42);",
    "function overwrite(address:word):void { pokew(address,$0100); }",
  );
  const semantic = program.cycleSource?.semantic;
  if (!semantic) throw new Error("Missing actual checked source");
  const main = semantic.functions.find(
    (fn) => bindingIdentityKey(fn.id) === bindingIdentityKey(semantic.main),
  );
  const operation = main?.blocks
    .flatMap((block) => block.operations)
    .find((op) => op.kind === "memory-write");
  if (!main || !operation) throw new Error("Missing actual main raw write");
  const definitions = valueDefinitions(main.blocks);
  const provenance = writeProvenanceResolver({
    entry: main.entry,
    blocks: main.blocks,
    definitions,
    parameters: new Map(),
    constrainedPlaces: new Set(),
    counters: new Set(),
    literal: literalResolver(definitions),
    // The value query must reject the exposed copy even when the input read is
    // runtime. Physical machine exclusions are a separate, independent guard.
    runtimeRead: () => true,
    charge: () => true,
  });
  expect(provenance(operation.address).runtime).toBe(false);
});

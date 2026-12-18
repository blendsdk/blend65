import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { cycleRawWriteAddress } from "./entry-write-address.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

/** Retain the checked operation so ordering failures cannot hide behind an unrelated cost failure. */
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
  "should not use a later parameter store to erase the incoming constraint in %s",
  (body) => {
    const { program, operation } = fixture(
      body,
      `function write(address:word):void { poke(address,42); address=peekw($C110); }
       function forward(address:word):void { let p:word=address; write(p); }`,
    );
    expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
  },
);

it("should not treat a conditional parameter store as a definite replacement", () => {
  const { program, operation } = fixture(
    "write($0100);",
    `function write(address:word):void {
       if(peek($C112)!=0) { address=peekw($C110); }
       poke(address,42);
     }`,
  );
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should not follow a local definition which occurs after its load", () => {
  const { program, operation } = fixture("let p:word; poke(p,42); p=peekw($C110);");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
});

it("should not follow a local definition which fails to dominate its load", () => {
  const { program, operation } = fixture(
    "let p:word; if(peek($C112)!=0) { p=peekw($C110); } poke(p,42);",
  );
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
});

it("should follow an earlier cross-block definition which dominates its load", () => {
  const { program, operation } = fixture(
    "let p:word=peekw($C110); if(peek($C112)!=0) { poke(p,42); }",
  );
  expect(cycleRawWriteAddress(program, operation).kind).toBe("unbounded");
  expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
});

it("should price a definite runtime replacement without preserving an overwritten argument", () => {
  const { program, operation } = fixture(
    "write($0100);",
    "function write(address:word):void { address=peekw($C110); poke(address,42); }",
  );
  expect(cycleRawWriteAddress(program, operation).kind).toBe("unbounded");
  expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
});

it("should not follow mutable module storage across an unmodelled call", () => {
  const { program, operation } = fixture(
    "destination=peekw($C110); pin(); poke(destination,42);",
    "let destination:word=peekw($C120); function pin():void { destination=$0100; }",
  );
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should retain runtime provenance through an earlier bounded local byte copy", () => {
  const { program, operation } = fixture(
    "let screen:word=peekw($C110); let x:byte=peek($C112); poke(screen+word(x),42);",
  );
  expect(cycleRawWriteAddress(program, operation).kind).toBe("unbounded");
  expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
});

it.each(["literal", "indexed-page"] as const)(
  "should not ignore a %s raw write covering the compiler-chosen copy home",
  (kind) => {
    let destination = 0xc300;
    for (let attempt = 0; attempt < 4; attempt++) {
      const address =
        kind === "literal"
          ? `$${destination.toString(16)}`
          : `(word(peek($C112))^$${(destination & 0xff00).toString(16)})`;
      const { program, operation } = fixture(
        `let p:word=peekw($C110); poke(${address},0); poke(p,42);`,
      );
      const request = program.certifiedStorage?.find(
        (item) =>
          item.storageClass === "local" &&
          item.type?.kind === "scalar" &&
          item.type.name === "word",
      );
      const home = program.cycleStorage?.homes.find((item) => item.requestId === request?.id);
      if (!home) throw new Error("Missing actual copied word home");
      if (home.address !== destination) {
        // The literal store has a fixed encoded width once its destination is in
        // ordinary RAM. Re-lowering stabilizes the actual chosen home, not a guess.
        destination = home.address;
        continue;
      }
      expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
      if (kind === "literal") {
        // Isolate the source/placed-home obligation from the independent emitted
        // writer scan. This query does not claim that the stripped program executes.
        const sourceOnly = {
          ...program,
          startup: { ...program.startup, blocks: [] },
          functions: [],
        };
        expect(cycleRawWriteAddress(sourceOnly, operation).kind).not.toBe("unbounded");
      }
      expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
      return;
    }
    throw new Error("Actual copied word home did not stabilize");
  },
);

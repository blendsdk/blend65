import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { cycleRawWriteAddress } from "./entry-write-address.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

/** Keep the final real raw operation separate from the write which supplies its read bytes. */
function fixture(
  address: string,
  value: string,
  finalWrite = "poke(peekw($C110),42);",
  helpers = "",
) {
  const program = effectFixture(
    `module Game; ${helpers} function main():void {
       let destination:word=${address};
       pokew(destination,${value});
       ${finalWrite}
     }`,
    "none",
    false,
  ).reference.shared.layout.program;
  const writes = program.cycleSource?.semantic.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .filter((op) => op.kind === "memory-write");
  const operation = writes?.find((op) => op.width === 1);
  const producer = writes?.find((op) => op.width === 2);
  if (!operation || !producer) throw new Error("Missing actual producer and final raw write");
  return { program, operation, producer };
}

it.each([
  { address: "$C110", form: "local exact" },
  { address: "word(peek($C112))^$C100", form: "indirect indexed page" },
])("should retain the stack obligation after a $form read-source write", ({ address }) => {
  const { program, operation } = fixture(address, "$0100");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(closedExecutionContext(program)?.stackSafe).toBe(false);
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should keep a read input unbounded after a disjoint recovered machine range", () => {
  const { program, operation } = fixture("word(peek($C112))^$C200", "$0100");
  expect(cycleRawWriteAddress(program, operation).kind).toBe("unbounded");
});

it("should keep unresolved earlier write interference unknown", () => {
  const { program, operation } = fixture(
    "destination()",
    "$0100",
    undefined,
    "function destination():word { return $C110; }",
  );
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(closedExecutionContext(program)?.stackSafe).toBe(false);
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should include a producer word's second byte in source-read exclusions", () => {
  const { program, operation } = fixture("$C10F", "$0100");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  const sourceOnly = { ...program, startup: { ...program.startup, blocks: [] }, functions: [] };
  expect(cycleRawWriteAddress(sourceOnly, operation).kind).not.toBe("unbounded");
});

it.each([
  { address: "$C110", value: "$0314", form: "local exact IRQ vector" },
  { address: "word(peek($C112))^$C100", value: "$0314", form: "indirect IRQ vector" },
])("should fail interrupt-vector closure after a $form read-source write", ({ address, value }) => {
  const { program, operation } = fixture(address, value);
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(closedExecutionContext(program)?.interruptsClosed).toBe(false);
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it.each([
  { address: "$C110", form: "local exact processor port" },
  { address: "word(peek($C112))^$C100", form: "indirect processor port" },
])("should retain the banking obligation after a $form read-source write", ({ address }) => {
  const { program, operation } = fixture(address, "$0001");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(closedExecutionContext(program)?.mapping).toBeUndefined();
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it.each(["$C210", "$C10E"])(
  "should still price a runtime read after a provably disjoint write through %s",
  (address) => {
    const { program, operation } = fixture(address, "$0100");
    expect(cycleRawWriteAddress(program, operation).kind).toBe("unbounded");
    const context = closedExecutionContext(program);
    expect(context?.stackSafe).toBe(true);
    expect(context?.interruptsClosed).toBe(true);
    expect(context?.mapping).toBe(6);
    expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
  },
);

it("should exclude exact local-value writes even without a machine refinement", () => {
  const { program, operation } = fixture("$C110", "$0100");
  // Isolate the source-address proof; this stripped program is not an execution witness.
  const sourceOnly = { ...program, startup: { ...program.startup, blocks: [] }, functions: [] };
  expect(cycleRawWriteAddress(sourceOnly, operation).kind).not.toBe("unbounded");
});

it.each([
  "let pointer:word=peekw($C110); poke(pointer,42);",
  "poke(peekw($C110)^$0100,42);",
  "poke(peekw($C110)+$0100,42);",
  "write(peekw($C110));",
  "forward(peekw($C110));",
])("should retain recovered read interference through %s", (finalWrite) => {
  const { program, operation } = fixture(
    "word(peek($C112))^$C100",
    "$0100",
    finalWrite,
    `function write(address:word):void { poke(address,42); }
     function forward(address:word):void { write(address); }`,
  );
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should not use an incomplete machine word-write proof to establish read separation", () => {
  const { program, operation, producer } = fixture("word(peek($C112))^$C200", "$0100");
  const stores = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .filter(
      (i) =>
        i.opcode === "sta" &&
        i.mode === "indirect-indexed-y" &&
        i.source?.start === producer.span.start &&
        i.source.end === producer.span.end,
    );
  expect(stores).toHaveLength(2);
  const omitted = stores[1]!;
  const partial = {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.filter((i) => i !== omitted),
      })),
    })),
  };
  // This isolates completeness of the address evidence, not execution of the stripped program.
  expect(cycleRawWriteAddress(partial, operation).kind).not.toBe("unbounded");
});

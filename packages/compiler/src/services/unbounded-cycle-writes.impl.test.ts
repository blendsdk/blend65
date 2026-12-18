import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import {
  placedLoopFixture,
  changeLoopBlock,
} from "../../test-support/entry-loop-control-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { preheaderState } from "./entry-loop-state.js";
import { closedLoopInterrupts } from "./entry-loop-environment.js";
import {
  cycleRawWriteAddress,
  cycleWriteAddress,
  cycleWritePreservesByte,
} from "./entry-write-address.js";
import { NMOS_6510 } from "../target/nmos6510.js";

/** Lower real raw operations and retain their actual source, storage and placement facts. */
function fixture(body: string, helpers = "") {
  return effectFixture(`module Game; ${helpers} function main():void { ${body} }`, "none", false)
    .reference.shared.layout.program;
}

it.each([
  "poke(peekw($C110),42);",
  "poke(peekw($C110),42); do { poke($C300,5); } while(false);",
  "for(let i:word=254;i<257;i+=1) { poke(peekw($C110),42); }",
  "poke(peekw($C110),42); for(let i:word=254;i<257;i+=1) { poke($C300,5); }",
  "let screen:word=peekw($C110); for(let i:word=0;i<3;i+=1) { poke(screen+word(peek($C112)),42); }",
])("should price the unbounded write without inventing interference: %s", (body) => {
  const program = fixture(body);
  const context = closedExecutionContext(program);
  expect(context?.codeStable).toBe(true);
  expect(context?.stackSafe).toBe(true);
  expect(context?.interruptsClosed).toBe(true);
  expect(context?.mapping).toBe(6);
  expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
});

it.each([
  "poke($0100+word(peek($C110)),42);",
  "poke($0310+word(peek($C110)),42);",
  "poke($0001+word(peek($C110)),42);",
  "poke($0800+word(peek($C110)),42);",
  "poke(peekw($C110)&$01FF,42);",
  "let address:word=$0100; poke(address,42);",
])("should retain the obligation for a bounded raw address: %s", (body) => {
  expect(deriveEntryPathCycles(fixture(body))).toEqual({ kind: "unknown" });
});

it("should not call a caller-proved stack pointer an unbounded parameter", () => {
  const program = fixture(
    "write($0100);",
    "function write(address:word):void { poke(address,42); }",
  );
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it.each(["write($0100+word(peek($C110)));", "forward($0100+word(peek($C110)));"])(
  "should retain the caller's indexed address envelope through %s",
  (body) => {
    const program = fixture(
      body,
      `function write(address:word):void { poke(address,42); }
       function forward(address:word):void { write(address); }`,
    );
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
  },
);

it("should not erase a known global-pointer constraint at a callee boundary", () => {
  const program = fixture(
    "write();",
    "let destination:word=$0100; function write():void { poke(destination,42); }",
  );
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should price a genuinely unbounded incoming word parameter", () => {
  const program = fixture(
    "write(peekw($C110));",
    "function write(address:word):void { poke(address,42); }",
  );
  expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
});

it("should retain a pinned parameter byte supplied by actual machine setup", () => {
  const original = fixture(
    "write(peekw($C110));",
    "function write(address:word):void { poke(address,42); }",
  );
  const request = original.certifiedStorage?.find((item) => item.storageClass === "parameter");
  const home = original.cycleStorage?.homes.find((item) => item.requestId === request?.id);
  const operation = original.cycleSource?.semantic.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .find((op) => op.kind === "memory-write");
  if (!home || !operation) throw new Error("Missing actual scalar parameter home and raw write");
  expect(cycleRawWriteAddress(original, operation).kind).toBe("unbounded");
  const program = {
    ...original,
    functions: original.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.flatMap((i) =>
          i.opcode === "jsr"
            ? [
                machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 1 }),
                machineInstruction(NMOS_6510, "sta", "absolute", {
                  kind: "absolute",
                  value: home.address + 1,
                }),
                i,
              ]
            : [i],
        ),
      })),
    })),
  };
  expect(cycleRawWriteAddress(program, operation).kind).toBe("unknown");
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should apply a caller constraint even when a store is associated only through its raw origin", () => {
  const original = fixture(
    "write($0100);",
    "function write(address:word):void { poke(address,42); }",
  );
  const operation = original.cycleSource?.semantic.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .find((op) => op.kind === "memory-write");
  if (!operation) throw new Error("Missing actual raw parameter store");
  const stores = original.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .filter((i) => i.opcode === "sta" && i.mode === "indirect-indexed-y");
  expect(stores.length).toBeGreaterThan(0);
  const replacements = new Map(
    stores.map((i) => [
      i,
      {
        ...i,
        source: null,
        observerOrigins: [
          {
            kind: "raw" as const,
            operation,
            byte: 0,
            recipe: "raw-indirect" as const,
            position: 0,
            length: 1,
          },
        ],
      },
    ]),
  );
  const program = {
    ...original,
    functions: original.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((i) => replacements.get(i) ?? i),
      })),
    })),
  };
  expect(cycleRawWriteAddress(program, operation).kind).toBe("unknown");
  for (const i of replacements.values()) expect(cycleWriteAddress(program, i).kind).toBe("unknown");
});

it.each(["missing-source", "typed", "partial-low"] as const)(
  "should distinguish an unbounded write from a %s proof",
  (kind) => {
    const original = fixture("poke(peekw($C110),42);");
    const store = original.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .find((i) => i.opcode === "sta" && i.mode === "indirect-indexed-y");
    if (!store?.source || store.operand?.kind !== "absolute")
      throw new Error("Missing actual raw indirect store");
    const replacement = {
      ...store,
      ...(kind === "missing-source" ? { source: null, observerOrigins: undefined } : {}),
      ...(kind === "typed"
        ? { storeLabel: { kind: "store" as const, span: store.source, place: null, byte: 0 } }
        : {}),
    };
    const setup =
      kind === "partial-low"
        ? [
            machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 0 }),
            machineInstruction(NMOS_6510, "sta", "zero-page", store.operand),
          ]
        : [];
    const program = {
      ...original,
      functions: original.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.flatMap((i) =>
            i === store ? [...setup, replacement] : [i],
          ),
        })),
      })),
    };
    expect(cycleWriteAddress(program, replacement).kind).toBe("unknown");
  },
);

it("should leave raw stores and MMIO in their actual order", () => {
  const program = fixture("poke(peekw($C110),42); poke($D020,7); poke(peekw($C112),43);");
  const before = program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter((i) => i.memory.some((m) => m.kind === "write" && m.volatile)),
    ),
  );
  expect(before).toHaveLength(3);
  expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
  const after = program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter((i) => i.memory.some((m) => m.kind === "write" && m.volatile)),
    ),
  );
  expect(after).toEqual(before);
  for (const [index, instruction] of after.entries()) expect(instruction).toBe(before[index]);
});

it.each(["poke($0319,42);", "pokew($FFFF,42);"])(
  "should retain the separate source-vector obligation for %s",
  (body) => {
    const checked = fixture(body).cycleSource;
    if (!checked) throw new Error("Missing actual checked source");
    // Isolate source closure from the independent emitted-writer check.
    const machine = { ...fixture(""), cycleSource: checked };
    expect(closedLoopInterrupts(checked, machine, () => true)).toBe(false);
  },
);

it("should keep an initialized private counter across an unbounded preheader write", () => {
  const input = placedLoopFixture(254, 257, 1, "none", "word", "poke(peekw($C110),42);");
  const body = input.program.functions
    .flatMap((fn) => fn.blocks)
    .find((block) => block.label === input.region.body);
  if (!body) throw new Error("Missing actual raw-write body");
  const program = changeLoopBlock(input.program, input.region.seed, (block) => ({
    ...block,
    instructions: [...block.instructions, ...body.instructions],
  }));
  expect(input.evaluate(program).result).not.toBeNull();
});

it("should preserve private carried bytes without freezing declared object values", () => {
  const program = fixture(
    "for(let i:word=254;i<257;i+=1) { poke(peekw($C110),42); visible=7; }",
    "place(at:$C200) let visible:byte;",
  );
  const request = program.certifiedStorage?.find(
    (request) =>
      request.storageClass === "local" &&
      request.type?.kind === "scalar" &&
      request.type.name === "word",
  );
  const home = program.cycleStorage?.homes.find((home) => home.requestId === request?.id);
  const store = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find(
      (i) =>
        i.opcode === "sta" &&
        i.mode === "indirect-indexed-y" &&
        cycleWriteAddress(program, i).kind === "unbounded",
    );
  if (!home || !store) throw new Error("Missing actual private counter and raw store");
  const cpu = NMOS_6510;
  const state = preheaderState(
    [
      machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 77 }),
      machineInstruction(cpu, "sta", "absolute", { kind: "absolute", value: home.address }),
      machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 88 }),
      machineInstruction(cpu, "sta", "absolute", { kind: "absolute", value: 0xc200 }),
      store,
    ],
    6,
    (i, byte) => cycleWritePreservesByte(program, i, byte),
  );
  expect(state.memory.get(home.address)).toBe(77);
  expect(state.memory.has(0xc200)).toBe(false);
});

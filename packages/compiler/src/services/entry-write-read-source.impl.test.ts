import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { cycleRawWriteAddress, cycleWriteAddress } from "./entry-write-address.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { loopMemoryMapping } from "./entry-loop-environment.js";
import { plainRamSource } from "./entry-write-read-source.js";

/** Lower real volatile accesses; the last raw write is the destination being classified. */
function fixture(body: string) {
  const program = effectFixture(`module Game; function main():void { ${body} }`, "none", false)
    .reference.shared.layout.program;
  const operation = program.cycleSource?.semantic.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .filter((op) => op.kind === "memory-write")
    .at(-1);
  if (!operation) throw new Error("Missing actual final raw write");
  return { program, operation };
}

/**
 * Change only the real startup's port-selection constant. The existing mapping
 * evaluator must prove the result; no source annotation supplies a bank fact.
 */
function startupPins(program: MachineProgram, pins: number): MachineProgram {
  let changed = 0;
  const result = {
    ...program,
    startup: {
      ...program.startup,
      blocks: program.startup.blocks.map((block, index) => ({
        ...block,
        instructions: block.instructions.map((i) => {
          if (
            index !== 0 ||
            i.opcode !== "ora" ||
            i.mode !== "immediate" ||
            i.operand?.kind !== "immediate" ||
            i.operand.value !== 6
          )
            return i;
          changed++;
          return { ...i, operand: { ...i.operand, value: pins } };
        }),
      })),
    },
  };
  expect(changed).toBe(1);
  return result;
}

it.each([
  "pokew($D040,$0314); poke(peekw($D000),42);",
  "poke(peekw($D02F)+2,42);",
  "pokew($D040,$0001); poke(peekw($D000),42);",
])("should retain vector and banking obligations for device readback in %s", (body) => {
  const { program, operation } = fixture(body);
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  const context = closedExecutionContext(program);
  expect(context?.interruptsClosed).toBe(false);
  expect(context?.mapping).toBeUndefined();
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it.each(["$C110", "$A100", "$9FFF"])(
  "should keep a proved ordinary-RAM input at %s unbounded and priced",
  (address) => {
    const { program, operation } = fixture(`poke(peekw(${address}),42);`);
    expect(cycleRawWriteAddress(program, operation).kind).toBe("unbounded");
    const context = closedExecutionContext(program);
    expect(context?.mapping).toBe(6);
    expect(context?.interruptsClosed).toBe(true);
    expect(context?.stackSafe).toBe(true);
    expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
  },
);

it.each(["$0000", "$0001", "$00FF", "$0100", "$01FF", "$CFFF", "$D800", "$DC00", "$E100"])(
  "should not authenticate every read byte at %s as ordinary RAM",
  (address) => {
    const { program, operation } = fixture(`poke(peekw(${address}),42);`);
    expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  },
);

it("should not authenticate a RAM-looking source when actual startup mapping is unknown", () => {
  const original = fixture("poke(peekw($C110),42);");
  let removed = 0;
  const program = {
    ...original.program,
    startup: {
      ...original.program.startup,
      blocks: original.program.startup.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.filter((i) => {
          if (i.opcode !== "sta" || i.operand?.kind !== "absolute" || i.operand.value !== 0)
            return true;
          removed++;
          return false;
        }),
      })),
    },
  };
  expect(removed).toBeGreaterThan(0);
  expect(loopMemoryMapping(program, new Set(), () => true)).toBeUndefined();
  expect(cycleRawWriteAddress(program, original.operation).kind).not.toBe("unbounded");
});

it.each([
  { address: "$A100", pins: 7, selection: "BASIC ROM" },
  { address: "$9FFF", pins: 7, selection: "RAM-to-BASIC boundary" },
  { address: "$D500", pins: 2, selection: "character ROM" },
])("should reject a source selected as $selection", ({ address, pins }) => {
  const original = fixture(`poke(peekw(${address}),42);`);
  const program = startupPins(original.program, pins);
  const application = new Set(
    program.functions.flatMap((fn) => fn.blocks.map((block) => block.label)),
  );
  expect(loopMemoryMapping(program, application, () => true)).toBe(pins);
  expect(cycleRawWriteAddress(program, original.operation).kind).not.toBe("unbounded");
  expect(closedExecutionContext(program)?.mapping).toBeUndefined();
});

it("should admit underlying I/O-window RAM when startup proves the $34 selection pins", () => {
  const original = fixture("poke(peekw($D500),42);");
  const program = startupPins(original.program, 4);
  expect(loopMemoryMapping(program, new Set(), () => true)).toBe(4);
  expect(cycleRawWriteAddress(program, original.operation).kind).toBe("unbounded");
  expect(closedExecutionContext(program)?.mapping).toBe(4);
  // The address classifier can see RAM here, but cooperative stock NMI entry
  // still requires KERNAL. Hiding that ROM prevents a whole-program timing proof.
  expect(closedExecutionContext(program)?.interruptCodeStable).toBe(false);
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it.each([
  { pins: 0, ranges: [[0x0200, 0xffff]] },
  {
    pins: 1,
    ranges: [
      [0x0200, 0xcfff],
      [0xe000, 0xffff],
    ],
  },
  { pins: 2, ranges: [[0x0200, 0xcfff]] },
  {
    pins: 3,
    ranges: [
      [0x0200, 0x9fff],
      [0xc000, 0xcfff],
    ],
  },
  { pins: 4, ranges: [[0x0200, 0xffff]] },
  {
    pins: 5,
    ranges: [
      [0x0200, 0xcfff],
      [0xe000, 0xffff],
    ],
  },
  { pins: 6, ranges: [[0x0200, 0xcfff]] },
  {
    pins: 7,
    ranges: [
      [0x0200, 0x9fff],
      [0xc000, 0xcfff],
    ],
  },
])("should admit exactly the ordinary-RAM byte windows under pins $pins", ({ pins, ranges }) => {
  let mismatch: number | undefined;
  for (let byte = 0; byte <= 0xffff; byte++) {
    // Independent stock-map windows; low RAM starts above the processor port
    // and high RAM starts above the entire hardware-stack page.
    const expected =
      (byte >= 2 && byte <= 0xff) || ranges.some(([start, end]) => byte >= start! && byte <= end!);
    if (plainRamSource(byte, pins) !== expected) {
      mismatch = byte;
      break;
    }
  }
  expect(mismatch).toBeUndefined();
});

it.each([undefined, -1, 8, Number.NaN])(
  "should not admit even unbanked input RAM without valid proved pins %s",
  (pins) => expect(plainRamSource(0xc110, pins)).toBe(false),
);

it("should revoke a provisional RAM input when a later writer changes the startup pins", () => {
  const { program, operation } = fixture("poke($0001,$37); poke(peekw($C110),42);");
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(closedExecutionContext(program)?.mapping).toBeUndefined();
});

it("should revoke RAM input proof for a machine-bounded indirect processor-port writer", () => {
  const { program, operation } = fixture(
    "let port:word=$0001; poke(port,$37); poke(peekw($C110),42);",
  );
  const stores = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .filter((i) => i.opcode === "sta" && i.mode === "indirect-indexed-y");
  expect(
    stores.some((i) => {
      const address = cycleWriteAddress(program, i);
      return (
        address.kind === "bounded" &&
        address.ranges.some((range) => range.start <= 1 && range.end >= 1)
      );
    }),
  ).toBe(true);
  expect(cycleRawWriteAddress(program, operation).kind).not.toBe("unbounded");
  expect(closedExecutionContext(program)?.mapping).toBeUndefined();
});

it.each(["$C110", "$C10F"])(
  "should retain source-write exclusions at %s with independently proved startup pins",
  (address) => {
    const { program, operation } = fixture(
      `let destination:word=${address}; pokew(destination,$0100); poke(peekw($C110),42);`,
    );
    // Keep actual startup and callable identities while isolating the source
    // writer footprints from machine body stores. This is not execution evidence.
    const sourceOnly = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({ ...block, instructions: [] })),
      })),
    };
    expect(loopMemoryMapping(sourceOnly, new Set(), () => true)).toBe(6);
    expect(cycleRawWriteAddress(sourceOnly, operation).kind).not.toBe("unbounded");
  },
);

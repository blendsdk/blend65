import { expect, it } from "vitest";
import type { MemoryWriteOperation } from "../semantic/operations.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { shareFrameClearZero } from "./frame-prefix.js";
import { machineInstruction } from "./lower-control.js";

/** Lower a fixed raw write using its original per-byte setup and store records. */
function rawZero(address: number, width: 1 | 2) {
  const source = { sourceId: "src/clear.blend", start: address, end: address + 1 };
  const operation: MemoryWriteOperation = {
    kind: "memory-write",
    address: `address-${address}`,
    value: "zero",
    width,
    byteOrder: "low-first",
    volatile: true,
    span: source,
  };
  return Array.from({ length: width }, (_, byte) => {
    const origin = { kind: "raw", recipe: "raw-fixed", operation, length: width * 2 } as const;
    return [
      {
        ...machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 0 }),
        observerOrigins: [{ ...origin, position: 2 * byte, byte: null }],
      },
      {
        ...machineInstruction(NMOS_6510, "sta", "absolute", {
          kind: "absolute",
          value: address + byte,
        }),
        observerOrigins: [{ ...origin, position: 2 * byte + 1, byte }],
      },
    ];
  }).flat();
}

it("shares single-byte raw producers without merging the two slots of a word template", () => {
  const word = rawZero(0xc100, 2);
  const first = rawZero(0xc102, 1);
  const second = rawZero(0xc103, 1);
  const result = shareFrameClearZero([...word, ...first, ...second]);
  expect(result.endsWithZero).toBe(true);
  expect(result.instructions).toEqual([
    ...word,
    { ...first[0], observerOrigins: [...first[0]!.observerOrigins, ...second[0]!.observerOrigins] },
    first[1],
    second[1],
  ]);
});

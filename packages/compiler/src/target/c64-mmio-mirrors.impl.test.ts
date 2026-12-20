import { describe, expect, it } from "vitest";
import { c64MmioRangeOverlaps } from "./c64-mmio-mirrors.js";

describe("C64 physical MMIO premise overlap", () => {
  it.each([
    ["CIA1", 0xdc0d, 16, 16],
    ["CIA2", 0xdd0d, 16, 16],
    ["VIC-II", 0xd018, 64, 16],
    ["SID", 0xd418, 32, 32],
  ] as const)(
    "should match every %s register mirror in either direction",
    (_name, first, period, count) => {
      for (let index = 0; index < count; index++) {
        const alias = first + index * period;
        expect(c64MmioRangeOverlaps(alias, 1, first, first)).toBe(true);
        expect(c64MmioRangeOverlaps(first, 1, alias, alias)).toBe(true);
        expect(c64MmioRangeOverlaps(alias - 1, 1, first, first)).toBe(false);
      }
    },
  );

  it.each([
    [0xdd1c, 2, 0xdd0d, 0xdd0d, true],
    [0xdd0e, 16, 0xdd0d, 0xdd0d, true],
    [0xdcfd, 16, 0xdd0d, 0xdd0d, false],
    [0xdcfe, 16, 0xdd0d, 0xdd0d, true],
    [0xdc1d, 1, 0xdd0d, 0xdd0d, false],
    [0xde0d, 1, 0xdd0d, 0xdd0d, false],
    [0xd3ff, 1, 0xd03f, 0xd03f, true],
    [0xd3ff, 1, 0xd41f, 0xd41f, false],
    [0xd7ff, 1, 0xd41f, 0xd41f, true],
    [0xd800, 1, 0xd400, 0xd400, false],
    [0xd000, 1, 0xd03e, 0xd041, true],
    [0x8004, 1, 0x8004, 0x8008, true],
    [0x8003, 1, 0x8004, 0x8008, false],
    [0xdd1d, 0, 0xdd0d, 0xdd0d, false],
  ] as const)(
    "should compare [%i,+%i) with [%i,%i] without crossing device identities",
    (start, length, first, last, expected) => {
      expect(c64MmioRangeOverlaps(start, length, first, last)).toBe(expected);
    },
  );

  it.each([
    [-1, 1, 0xdd0d, 0xdd0d],
    [0xdd1d, -1, 0xdd0d, 0xdd0d],
    [0xffff, 2, 0xdd0d, 0xdd0d],
    [0xdd1d, 1, 0xdd0e, 0xdd0d],
    [0xdd1d, 1, 0xdd0d, 65536],
    [0xdd1d, 0.5, 0xdd0d, 0xdd0d],
  ] as const)("should deny malformed interval disjointness", (start, length, first, last) => {
    expect(c64MmioRangeOverlaps(start, length, first, last)).toBe(true);
  });
});

import { expect, it } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";

/** A PRG that starts at `address`. */
const prg = (address: number, ...code: number[]) =>
  Uint8Array.of(address & 0xff, address >> 8, ...code);

it("counts the clocks from the instruction tables and shows each access in time", () => {
  const program = prg(
    0x0810,
    ...[0xa2, 0x01], //       ldx #1        2
    ...[0xbd, 0xff, 0x20], // lda $20ff,x   5, because $2100 is on the next page
    ...[0xbd, 0x00, 0x20], // lda $2000,x   4
    ...[0x9d, 0x00, 0x21], // sta $2100,x   5, always
    ...[0xfe, 0x00, 0x21], // inc $2100,x   7, always
    ...[0xd0, 0x00], //       bne           3, taken on the same page
    0x60, //                  rts           6
  );
  const writes: number[][] = [];
  const run = runPrg(program, 0x0810, {}, 100, {
    read: (address, clock) => (address === 0x2001 ? clock : undefined),
    write: (...write) => writes.push(write),
  });
  expect(run.clocks).toBe(32);
  // The second load delivers its own clock, 11. It is stored at clock 16 and counted up at 23.
  expect(writes).toEqual([
    [0x2101, 11, 16],
    [0x2101, 12, 23],
  ]);
});

it("adds a clock when a taken branch leaves the page of the next instruction", () => {
  // The branch at $08fd is followed by $08ff. Its target $0900 is on another page, $08ff is not.
  const run = (branch: number, offset: number) =>
    runPrg(prg(0x08fd, branch, offset, 0xea, 0x60), 0x08fd, {}, 100, {}).clocks;
  const [BNE, BEQ] = [0xd0, 0xf0];
  expect(run(BEQ, 1)).toBe(2 + 2 + 6);
  expect(run(BNE, 0)).toBe(3 + 2 + 6);
  expect(run(BNE, 1)).toBe(4 + 6);
});

it("stops a program that never returns at the given clock", () => {
  const endless = prg(0x0810, 0x4c, 0x10, 0x08);
  expect(runPrg(endless, 0x0810, {}, 100, { until: 30 }).clocks).toBe(30);
  expect(() => runPrg(endless, 0x0810, {}, 100)).toThrow("did not return");
});

it("counts nothing for a run without a watch", () => {
  expect(runPrg(prg(0x0810, 0x60), 0x0810)).not.toHaveProperty("clocks");
});

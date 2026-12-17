import { expect } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";

/**
 * Calibrated foreground clock for serial VICE timing oracles: CIA2's two
 * timers cascade into a 32-bit down-counter of processor clocks, interrupt
 * sources and video stalls are excluded, and a hand-counted routine proves the
 * counter before any compiler-generated code is measured.
 */

const CIA1_INTERRUPT_CONTROL = 0xdc0d;
const CIA2_INTERRUPT_CONTROL = 0xdd0d;
const CIA2_TIMER_A_LOW = 0xdd04;
const CIA2_TIMER_A_HIGH = 0xdd05;
const CIA2_TIMER_B_LOW = 0xdd06;
const CIA2_TIMER_B_HIGH = 0xdd07;
const CIA2_CONTROL_A = 0xdd0e;
const CIA2_CONTROL_B = 0xdd0f;
const VIC_CONTROL_1 = 0xd011;
const VIC_SPRITE_ENABLE = 0xd015;
const VIC_INTERRUPT_ENABLE = 0xd01a;

/** Clocks of the hand-counted calibration routine run by `calibrateClock`. */
export const CALIBRATION_CLOCKS = 329217;

/** Read the cascaded CIA2 down-counter without advancing the stopped CPU. */
export async function clock(monitor: ViceMonitor): Promise<number> {
  const a = await monitor.readIo(CIA2_TIMER_A_LOW, CIA2_TIMER_A_HIGH);
  const b = await monitor.readIo(CIA2_TIMER_B_LOW, CIA2_TIMER_B_HIGH);
  return a[0]! + a[1]! * 0x100 + b[0]! * 0x10000 + b[1]! * 0x1000000;
}

/** Exclude asynchronous work and count only nominal foreground processor clocks. */
export async function prepareClock(monitor: ViceMonitor): Promise<void> {
  // ICR bit 7 clear removes all five interrupt enables; VIC's zero mask
  // disables every raster/collision interrupt. No asynchronous handler is timed.
  await monitor.writeIo(CIA1_INTERRUPT_CONTROL, Uint8Array.of(0x7f));
  await monitor.writeIo(CIA2_INTERRUPT_CONTROL, Uint8Array.of(0x7f));
  await monitor.writeIo(VIC_INTERRUPT_ENABLE, Uint8Array.of(0));
  // DEN (bit 4) clear blanks the display; retain RSEL=1 and YSCROLL=3.
  // All sprite-enable bits clear excludes sprite DMA as well.
  await monitor.writeIo(VIC_CONTROL_1, Uint8Array.of(0x0b));
  await monitor.writeIo(VIC_SPRITE_ENABLE, Uint8Array.of(0));
  await monitor.writeIo(CIA2_CONTROL_A, Uint8Array.of(0));
  await monitor.writeIo(CIA2_CONTROL_B, Uint8Array.of(0));
  await monitor.writeIo(CIA2_TIMER_A_LOW, Uint8Array.of(0xff, 0xff));
  await monitor.writeIo(CIA2_TIMER_B_LOW, Uint8Array.of(0xff, 0xff));
  // $51: start (bit 0), force-load (bit 4), B counts A underflows
  // (bits 6:5 = 10). $11 starts/loads A on PHI2 (bit 5 clear).
  // Both are continuous (bit 3 clear). Start once, before settling, never
  // at a measured boundary: CIA load/start effects are pipelined.
  await monitor.writeIo(CIA2_CONTROL_B, Uint8Array.of(0x51));
  await monitor.writeIo(CIA2_CONTROL_A, Uint8Array.of(0x11));
}

/**
 * Clearing DEN does not cancel an already-latched badline. Read bit 7 of
 * VIC control 1, the raster high bit, and wait through high-to-low twice:
 * this crosses two true frame boundaries and a complete intervening blank
 * PAL frame. Unlike a raster-low-byte test, it cannot confuse line 256 with 0.
 * Preserve registers/status and restore the entry before timing begins.
 */
export async function settleVideo(
  monitor: ViceMonitor,
  stopAt: (address: number) => Promise<void>,
  entry: number,
): Promise<void> {
  const registers = await monitor.readCpuRegisters();
  const original = await monitor.readMemory(entry, entry + 2);
  const trampoline = Uint8Array.of(
    0x08,
    0x48,
    0x8a,
    0x48,
    0x98,
    0x48,
    0xad,
    VIC_CONTROL_1 & 0xff,
    VIC_CONTROL_1 >> 8,
    0x10,
    0xfb,
    0xad,
    VIC_CONTROL_1 & 0xff,
    VIC_CONTROL_1 >> 8,
    0x30,
    0xfb,
    0xad,
    VIC_CONTROL_1 & 0xff,
    VIC_CONTROL_1 >> 8,
    0x10,
    0xfb,
    0xad,
    VIC_CONTROL_1 & 0xff,
    VIC_CONTROL_1 >> 8,
    0x30,
    0xfb,
    0x68,
    0xa8,
    0x68,
    0xaa,
    0x68,
    0x28,
    0x4c,
    entry & 0xff,
    entry >> 8,
  );
  const scratch = await monitor.readMemory(0xc200, 0xc200 + trampoline.length - 1);
  try {
    await monitor.writeMemory(0xc200, trampoline);
    await monitor.writeMemory(entry, Uint8Array.of(0x4c, 0x00, 0xc2));
    await stopAt(0xc21a);
    await monitor.writeMemory(entry, original);
    await stopAt(entry);
    const restored = await monitor.readCpuRegisters();
    // Bits 4 and 5 describe pushed status, not persistent processor flags.
    expect({ ...restored, p: restored.p & 0xcf }).toEqual({
      ...registers,
      p: registers.p & 0xcf,
    });
  } finally {
    await monitor.writeMemory(entry, original);
    await monitor.writeMemory(0xc200, scratch);
  }
}

/**
 * Calibrate against the NMOS 6502 instruction timing table, without
 * compiler-generated code. LDX #0 costs 2. Each of 256 outer trips uses
 * LDY #0 (2), 256 DEY (512), 255 taken BNE (765), one final BNE (2),
 * and DEX (2). Outer BNE costs 255*3+2. No branch crosses a page:
 * 2 + 256*(2+512+765+2+2) + 255*3+2 = 329217 clocks, spanning more than five
 * timer-A periods. The register/status save and restore are outside the stops.
 */
export async function calibrateClock(
  monitor: ViceMonitor,
  stopAt: (address: number) => Promise<void>,
  entry: number,
): Promise<number> {
  const original = await monitor.readMemory(entry, entry + 2);
  const code = Uint8Array.of(
    0x08,
    0x48,
    0x8a,
    0x48,
    0x98,
    0x48,
    0xa2,
    0x00,
    0xa0,
    0x00,
    0x88,
    0xd0,
    0xfd,
    0xca,
    0xd0,
    0xf8,
    0x68,
    0xa8,
    0x68,
    0xaa,
    0x68,
    0x28,
    0x4c,
    entry & 0xff,
    entry >> 8,
  );
  const scratch = await monitor.readMemory(0xc400, 0xc400 + code.length - 1);
  try {
    await monitor.writeMemory(0xc400, code);
    await monitor.writeMemory(entry, Uint8Array.of(0x4c, 0x00, 0xc4));
    await stopAt(0xc406);
    const before = await clock(monitor);
    await stopAt(0xc410);
    const measured = (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
    await monitor.writeMemory(entry, original);
    await stopAt(entry);
    return measured;
  } finally {
    await monitor.writeMemory(entry, original);
    await monitor.writeMemory(0xc400, scratch);
  }
}

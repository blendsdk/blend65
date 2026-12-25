/**
 * The stock C64 I/O pages: VIC, SID, Color RAM, both CIAs and the two
 * expansion I/O pages. Reading an address here can change a device.
 * CBM-C64-PRG-1982, memory map.
 */
export const C64_IO_WINDOW = Object.freeze({ start: 0xd000, end: 0xdfff });

/**
 * Register-select decoding within each stock C64 I/O window. Color RAM and
 * expansion I/O are not register mirrors of these devices.
 * CBM-C64-PRG-1982, I/O assignments; MOS-6526-1981, register selection.
 */
const C64_MMIO_MIRRORS = Object.freeze([
  Object.freeze({ start: 0xd000, end: 0xd3ff, period: 64 }),
  Object.freeze({ start: 0xd400, end: 0xd7ff, period: 32 }),
  Object.freeze({ start: 0xdc00, end: 0xdcff, period: 16 }),
  Object.freeze({ start: 0xdd00, end: 0xddff, period: 16 }),
]);

/**
 * Test a byte interval against a physical firmware premise, including every
 * register mirror. This describes address decoding, not device preservation
 * or proof that I/O is visible under the current CPU banking state.
 *
 * Each device window is clipped before comparing register offsets. Intervals
 * shorter than one register period form circular offset ranges; they overlap
 * if either range's first offset lies inside the other. A complete period
 * covers every register. This also handles writes crossing a mirror boundary.
 *
 * @param start First potentially written byte.
 * @param length Number of consecutive potentially written bytes.
 * @param premiseStart First premise byte, inclusive.
 * @param premiseEnd Last premise byte, inclusive.
 * @returns Whether any byte can affect the premise; malformed intervals deny disjointness.
 * @example c64MmioRangeOverlaps(0xdd1c, 2, 0xdd0d, 0xdd0d) // true
 */
export function c64MmioRangeOverlaps(
  start: number,
  length: number,
  premiseStart: number,
  premiseEnd: number,
): boolean {
  if (
    ![start, length, premiseStart, premiseEnd].every(Number.isSafeInteger) ||
    start < 0 ||
    length < 0 ||
    start + length > 65536 ||
    premiseStart < 0 ||
    premiseEnd < premiseStart ||
    premiseEnd > 65535
  )
    return true;
  if (length === 0) return false;
  const end = start + length - 1;
  if (start <= premiseEnd && premiseStart <= end) return true;
  for (const mirror of C64_MMIO_MIRRORS) {
    const writtenFirst = Math.max(start, mirror.start);
    const writtenLast = Math.min(end, mirror.end);
    const premiseFirst = Math.max(premiseStart, mirror.start);
    const premiseLast = Math.min(premiseEnd, mirror.end);
    if (writtenFirst > writtenLast || premiseFirst > premiseLast) continue;
    const writtenOffset = (writtenFirst - mirror.start) % mirror.period;
    const premiseOffset = (premiseFirst - mirror.start) % mirror.period;
    const writtenLength = Math.min(writtenLast - writtenFirst + 1, mirror.period);
    const premiseLength = Math.min(premiseLast - premiseFirst + 1, mirror.period);
    if (
      (writtenOffset - premiseOffset + mirror.period) % mirror.period < premiseLength ||
      (premiseOffset - writtenOffset + mirror.period) % mirror.period < writtenLength
    )
      return true;
  }
  return false;
}

import type { MachineDataObject } from "../machine/machine-types.js";
import type { TargetProfile } from "../target/profile.js";
import { addInterval, compareIds, dataBytes } from "./c64-layout-objects.js";
import {
  nextVicFetchStart,
  overlaps,
  satisfiesSourcePlacement,
  satisfiesVicFetch,
  sourceDataStart,
} from "./c64-layout-placement.js";
import type { C64LayoutInterval, C64LayoutResult } from "./c64-layout.js";

type BssLayoutResult =
  | {
      readonly kind: "complete";
      readonly intervals: C64LayoutInterval[];
      readonly order?: "vic-first";
    }
  | Extract<C64LayoutResult, { kind: "error" }>;

const isFixed = (data: MachineDataObject): boolean => data.placement?.at != null;

/** Whether bank placement is constrained separately from the CPU's resident span. */
function requiresVicRam(data: MachineDataObject): boolean {
  return data.vicFetch !== undefined || data.placement?.region != null;
}

/**
 * Place a sequence of object groups against a private copy of the preceding
 * layout. Each group starts at the end of the load image so a later group can
 * reuse a gap before a previously placed object, but never inside the image.
 */
function placeBss(
  groups: readonly (readonly MachineDataObject[])[],
  occupied: readonly C64LayoutInterval[],
  firstBss: number,
  profile: TargetProfile,
): BssLayoutResult {
  const intervals = [...occupied];
  for (const group of groups) {
    let cursor = firstBss;
    for (const data of group) {
      const bytes = dataBytes(data);
      if (
        bytes === null ||
        bytes.length === 0 ||
        bytes.some((byte) => byte !== 0) ||
        !Number.isInteger(data.alignment) ||
        data.alignment <= 0 ||
        (data.alignment & (data.alignment - 1)) !== 0
      ) {
        return Object.freeze({ kind: "error", reason: "invalid-data", objectId: data.id });
      }
      let start = sourceDataStart(cursor, bytes.length, data.alignment, data.placement);
      while (start !== null && !isFixed(data)) {
        const end = start + bytes.length - 1;
        if (
          data.placement?.region === "c64.vic.bank0-ram" &&
          start <= profile.machine.characterRomEnd &&
          end >= profile.machine.characterRomStart
        ) {
          start = sourceDataStart(
            profile.machine.characterRomEnd + 1,
            bytes.length,
            data.alignment,
            data.placement,
          );
          continue;
        }
        // Only the fetched runs move the candidate. Unfetched bytes of an
        // otherwise unconstrained object may stay under character ROM.
        if (!satisfiesVicFetch(start, data.vicFetch, profile)) {
          const cleared = nextVicFetchStart(start, data.vicFetch, profile);
          if (cleared === null) break;
          start = sourceDataStart(cleared, bytes.length, data.alignment, data.placement);
          continue;
        }
        const crossing = intervals.find((interval) =>
          overlaps(start!, end, interval.start, interval.end),
        );
        if (crossing === undefined) break;
        start = sourceDataStart(crossing.end + 1, bytes.length, data.alignment, data.placement);
      }
      if (
        start === null ||
        !satisfiesSourcePlacement(start, bytes.length, data.placement, profile) ||
        !satisfiesVicFetch(start, data.vicFetch, profile)
      ) {
        // When the fixed address itself satisfies the fetch, the source
        // placement failed for another reason; report that reason instead.
        const fixedAt = data.placement?.at;
        const fixedSatisfies =
          fixedAt != null && satisfiesVicFetch(fixedAt, data.vicFetch, profile);
        return Object.freeze({
          kind: "error",
          reason:
            data.vicFetch === undefined || fixedSatisfies ? "source-placement" : "vic-visibility",
          objectId: data.id,
        });
      }
      if (
        !addInterval(intervals, {
          id: data.id,
          kind: "bss",
          start,
          end: start + bytes.length - 1,
          bytes: null,
          ...(data.vicVisible === true || data.placement?.region === "c64.vic.bank0-ram"
            ? { vicVisible: true }
            : {}),
          requiredAlignment: Math.max(data.alignment, data.placement?.align ?? 1),
        })
      ) {
        return Object.freeze({
          kind: "error",
          reason: data.placement ? "source-placement" : "data-conflict",
          objectId: data.id,
        });
      }
      if (!isFixed(data)) cursor = start + bytes.length;
    }
  }
  return { kind: "complete", intervals };
}

/**
 * Place non-emitted resident data in its usual order first. If earlier
 * unconstrained BSS prevents an automatic VIC fetch, retry once with the VIC
 * objects first. A final layout replays that order against the closed homes,
 * since those homes can change why the usual order fails.
 */
export function layoutC64Bss(
  data: readonly MachineDataObject[],
  occupied: readonly C64LayoutInterval[],
  firstBss: number,
  profile: TargetProfile,
  order?: "vic-first",
): BssLayoutResult {
  const ordered = data
    .filter(({ kind, zeropage }) => kind === "bss" && !zeropage)
    .sort(
      (left, right) => Number(isFixed(right)) - Number(isFixed(left)) || compareIds(left, right),
    );
  const ordinary = (object: MachineDataObject): boolean =>
    !isFixed(object) && !requiresVicRam(object);
  const usual = order === undefined ? placeBss([ordered], occupied, firstBss, profile) : undefined;
  if (usual !== undefined) {
    if (usual.kind === "complete" || usual.reason !== "vic-visibility") return usual;
    const failed = ordered.findIndex(({ id }) => id === usual.objectId);
    if (failed < 0 || isFixed(ordered[failed]!) || !ordered.slice(0, failed).some(ordinary))
      return usual;
  }
  const candidate = placeBss(
    [ordered.filter((object) => !ordinary(object)), ordered.filter(ordinary)],
    occupied,
    firstBss,
    profile,
  );
  if (candidate.kind === "error") return usual ?? candidate;
  if (
    candidate.intervals
      .slice(occupied.length)
      .some(({ start, end }) => start < firstBss || end > profile.packager.residentEnd)
  )
    return usual ?? Object.freeze({ kind: "error", reason: "resident-range", objectId: null });
  return { ...candidate, order: "vic-first" };
}

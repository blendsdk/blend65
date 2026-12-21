import {
  addCycleDifferences,
  repeatCycleDifference,
  worstCycleDifference,
} from "./entry-cycle-differences.js";
import type { CycleDifference } from "./entry-cycle-differences.js";
import type { Loop } from "./entry-counted-loops.js";

/** Inclusive nominal CPU clocks, or counts when multiplying a repeated path. */
export interface Range {
  /** Inclusive lower absolute bound or smallest repetition count. */
  readonly minimum: number;
  /** Inclusive upper absolute bound or greatest repetition count. */
  readonly maximum: number;
  /** Optional relative proof; ordinary published absolute bounds are unchanged. */
  readonly difference?: CycleDifference;
}

/** An absent outcome is unreachable. A null summary means the entire proof failed. */
export interface Paths {
  /** Outcome reaching the current loop's next iteration. */
  repeat?: Range;
  /** Outcome leaving the current loop without returning. */
  leave?: Range;
  /** Outcome returning through the function ABI. */
  returned?: Range;
}

/** An exact absolute bound, optionally carrying a relative witness. */
export const exact = (value: number, difference?: CycleDifference): Range =>
  difference === undefined
    ? { minimum: value, maximum: value }
    : { minimum: value, maximum: value, difference };
/** The empty absolute path. */
export const zero = exact(0);

/** Invalid intermediate results propagate through min/max rather than winning a join. */
export function checked(minimum: number, maximum: number): Range {
  return Number.isSafeInteger(minimum) &&
    Number.isSafeInteger(maximum) &&
    minimum >= 0 &&
    minimum <= maximum
    ? { minimum, maximum }
    : exact(NaN);
}

/** Compose consecutive absolute and optional relative costs. */
export function add(a: Range, b: Range): Range {
  const cost = checked(a.minimum + b.minimum, a.maximum + b.maximum);
  const difference = addCycleDifferences(a.difference, b.difference);
  return difference === undefined ? cost : { ...cost, difference };
}

/** Repeat a bounded absolute cost and maximize its signed relative contribution. */
export function times(cost: Range, minimum: number, maximum: number): Range {
  const result = checked(cost.minimum * minimum, cost.maximum * maximum);
  const difference = repeatCycleDifference(cost.difference, minimum, maximum);
  return difference === undefined ? result : { ...result, difference };
}

/** Append just the reachable outcomes. Never charge a break or return as a repeat. */
export function append(result: Paths, prefix: Range, rest: Paths): void {
  for (const kind of ["repeat", "leave", "returned"] as const) {
    const tail = rest[kind];
    if (!tail) continue;
    const cost = add(prefix, tail);
    const old = result[kind];
    const difference = worstCycleDifference(old?.difference, cost.difference);
    const joined = old
      ? {
          minimum: Math.min(old.minimum, cost.minimum),
          maximum: Math.max(old.maximum, cost.maximum),
        }
      : cost;
    result[kind] = difference === undefined ? joined : { ...joined, difference };
  }
}

/** Price a normally completed loop and any shorter path through its body. */
export function counted(loop: Loop, enter: Range, finish: Range, body: Paths): Paths | null {
  const { trips } = loop;
  if (!trips) return { leave: finish };
  if (!body.repeat) return null;
  const first = loop.bottom ? zero : enter;
  const iteration = add(body.repeat, enter);
  // A bottom test omits exactly the first successful comparison. The last
  // failed comparison is still executed once, also for a zero-trip pre-test.
  const normal = loop.bottom
    ? add(body.repeat, times(iteration, trips - 1, trips - 1))
    : times(iteration, trips, trips);
  const result: Paths = { leave: add(normal, finish) };
  const prefix = add(first, times(iteration, 0, trips - 1));
  if (body.leave) append(result, prefix, { leave: body.leave });
  if (body.returned) append(result, prefix, { returned: body.returned });
  return result;
}

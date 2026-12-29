import { expect } from "vitest";
import { profileRecord } from "./profile-fixture.js";

/** Known values used again, maybe with the functions in another order, and then a shorter shape. */
const IMPROVED = "(?::known-values(?::function-order)?)?(?::(?:placed-again|shared-ends))?";

/**
 * Match the whole id of a build made with one construction, whichever later steps improved it. Each
 * step can only follow in its own order: the last new order of the functions, then values in
 * registers, and after those the known values and the shape once more.
 *
 * @param construction Pattern of everything between the target and the later steps.
 * @example builtAs("closed:low-byte:full").test(selectedCandidateId)
 */
export function builtAs(construction: string): RegExp {
  const steps = `${IMPROVED}(?::function-order)?(?::register-values${IMPROVED})?`;
  return new RegExp(`^[0-9a-f]{64}:[a-z0-9-]+:(?:${construction})${steps}$`, "u");
}

/** The optimized modes whose frontier includes the unoptimized build. */
export type RankedMode = "size" | "speed";

/** One validated cycle bound. */
type Bound =
  | { readonly kind: "exact"; readonly value: number }
  | { readonly kind: "range"; readonly minimum: number; readonly maximum: number }
  | { readonly kind: "unknown" };

/**
 * The standard resources every cost vector starts with, in their required comparison
 * order: zero page, resident RAM, hardware stack, then compiler/helper scratch. Any
 * profile-owned resources follow them.
 */
const STANDARD_RESOURCES = ["zeroPage", "residentRam", "hardwareStack", "scratch"] as const;

/** One validated public cost vector. */
interface Vector {
  readonly bytes: number;
  readonly resources: readonly { readonly id: string; readonly value: number }[];
  readonly paths: ReadonlyMap<string, Bound>;
}

/** A nonnegative safe integer, or a thrown error naming the field. */
function count(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${label} must be a nonnegative safe integer`);
  return value;
}

/** A nonempty string, or a thrown error naming the field. */
function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${label} must be a nonempty string`);
  return value;
}

/**
 * Every element of a public evidence array as a record. Unlike the profile fixtures'
 * reader, this never drops a row, so evidence in another address space cannot vanish.
 */
function records(value: unknown, label: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value.map((row) => profileRecord(row));
}

/** Read one cycle bound; an unrecognised kind or a reversed range is malformed evidence. */
function bound(value: unknown, label: string): Bound {
  const cycles = profileRecord(value);
  if (cycles.kind === "exact") return { kind: "exact", value: count(cycles.value, label) };
  if (cycles.kind === "range") {
    const minimum = count(cycles.minimum, `${label} minimum`);
    const maximum = count(cycles.maximum, `${label} maximum`);
    if (minimum > maximum) throw new TypeError(`${label} range is reversed`);
    return { kind: "range", minimum, maximum };
  }
  if (cycles.kind === "unknown") return { kind: "unknown" };
  throw new TypeError(`${label} has an unrecognised kind`);
}

/**
 * Read one resource row: the standard resources first, each once and in the required
 * order, then any profile-owned resources.
 */
function resource(row: Record<string, unknown>, index: number, label: string) {
  const standard = STANDARD_RESOURCES[index];
  if (standard !== undefined && (row.kind !== "standard" || row.id !== standard))
    throw new TypeError(`${label} resource ${index} must be the standard ${standard}`);
  if (standard === undefined && row.kind !== "profile")
    throw new TypeError(`${label} resource ${index} must be profile-owned`);
  const id = text(row.id, `${label} resource ${index}`);
  return { id, value: count(row.value, `${label} resource ${id}`) };
}

/** Read one public cost vector with the required resources and unique path identities. */
function vector(value: unknown, label: string): Vector {
  const source = profileRecord(value);
  const rows = records(source.resources, `${label} resources`);
  if (rows.length < STANDARD_RESOURCES.length)
    throw new TypeError(`${label} lacks a standard resource`);
  const resources = rows.map((row, index) => resource(row, index, label));
  if (new Set(resources.map(({ id }) => id)).size !== resources.length)
    throw new TypeError(`${label} repeats a resource`);
  const paths = new Map<string, Bound>();
  for (const [index, row] of records(source.pathCycles, `${label} paths`).entries()) {
    const id = text(row.pathId, `${label} path ${index}`);
    if (paths.has(id)) throw new TypeError(`${label} repeats path ${id}`);
    paths.set(id, bound(row.cycles, `${label} path ${id}`));
  }
  if (paths.size === 0) throw new TypeError(`${label} has no path`);
  return { bytes: count(source.programBytes, `${label} program bytes`), resources, paths };
}

/** Whether two bounds are the same value. */
function sameBound(left: Bound, right: Bound): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Whether two vectors are completely identical: bytes, ordered resources and every path. */
function identical(left: Vector, right: Vector): boolean {
  return (
    left.bytes === right.bytes &&
    JSON.stringify(left.resources) === JSON.stringify(right.resources) &&
    left.paths.size === right.paths.size &&
    [...left.paths].every(([id, cycles]) => {
      const other = right.paths.get(id);
      return other !== undefined && sameBound(cycles, other);
    })
  );
}

/** Two candidates of one decision must describe the same paths and ordered resources. */
function expectSameShape(left: Vector, right: Vector, label: string): void {
  const ids = (vector: Vector) => vector.resources.map(({ id }) => id);
  if (JSON.stringify(ids(left)) !== JSON.stringify(ids(right)))
    throw new TypeError(`${label} orders different resources`);
  if (
    left.paths.size !== right.paths.size ||
    [...left.paths.keys()].some((id) => !right.paths.has(id))
  )
    throw new TypeError(`${label} describes different paths`);
}

/** Lexicographic order of two equal-length vectors: negative, zero or positive. */
function order(left: readonly number[], right: readonly number[]): number {
  const index = left.findIndex((value, at) => value !== right[at]);
  return index < 0 ? 0 : left[index]! - right[index]!;
}

/** Worst-first maxima of the named paths. */
function worst(vector: Vector, ids: readonly string[]): number[] {
  return ids
    .map((id) => {
      const cycles = vector.paths.get(id)!;
      return cycles.kind === "exact"
        ? cycles.value
        : cycles.kind === "range"
          ? cycles.maximum
          : NaN;
    })
    .sort((a, b) => b - a);
}

/**
 * Rank `left` against `right` by one mode's rule: negative when `left` is ahead,
 * zero on a tie, undefined when the rule cannot compare them. Size: bytes, then
 * the ordered resources, then cycles, which need every path known on both
 * sides. Speed: cycles on the paths known on both sides (a path unknown on
 * both is left out; one unknown on one side only, or no path left, means no
 * comparison), then the ordered resources, then bytes.
 */
function rank(mode: RankedMode, left: Vector, right: Vector): number | undefined {
  const values = (vector: Vector) => vector.resources.map(({ value }) => value);
  const ids = [...left.paths.keys()];
  const known = (vector: Vector, id: string) => vector.paths.get(id)!.kind !== "unknown";
  if (mode === "size") {
    const decided = left.bytes - right.bytes || order(values(left), values(right));
    if (decided !== 0) return decided;
    if (ids.some((id) => !known(left, id) || !known(right, id))) return undefined;
    return order(worst(left, ids), worst(right, ids));
  }
  const compared = ids.filter((id) => known(left, id) || known(right, id));
  if (compared.length === 0 || compared.some((id) => !known(left, id) || !known(right, id)))
    return undefined;
  return (
    order(worst(left, compared), worst(right, compared)) ||
    order(values(left), values(right)) ||
    left.bytes - right.bytes
  );
}

/**
 * Read one candidate row. Only the two published feasibility variants are accepted:
 * a feasible candidate carries its cost vector, and a rejected one carries at least
 * one hard reason with its kind, detail and source sites.
 */
function candidate(row: Record<string, unknown>, index: number) {
  const id = text(row.id, `candidate ${index}`);
  const feasibility = profileRecord(row.feasibility);
  if (feasibility.kind === "feasible") return { id, vector: vector(feasibility.vector, id) };
  if (feasibility.kind !== "rejected")
    throw new TypeError(`${id} has an unrecognised feasibility kind`);
  const reasons = records(feasibility.reasons, `${id} rejection reasons`);
  if (reasons.length === 0) throw new TypeError(`${id} is rejected without a reason`);
  for (const [at, reason] of reasons.entries()) {
    text(reason.kind, `${id} rejection ${at} kind`);
    text(reason.detail, `${id} rejection ${at} detail`);
    records(reason.sourceSites, `${id} rejection ${at} source sites`);
  }
  return { id, vector: undefined };
}

/**
 * Whether size or speed published the unoptimized build, after validating the
 * mode's one whole-program decision. The selected candidate must be feasible and
 * its vector must equal the published totals. The unoptimized build may win only
 * where the mode's own rule ranks it ahead of every other feasible candidate; a
 * stable-identity tie counts only between completely identical vectors.
 *
 * @param costs The published costs evidence.
 * @param mode The optimized mode that was built.
 * @returns False when an optimized candidate was published.
 */
export function unoptimizedPublished(costs: Record<string, unknown>, mode: RankedMode): boolean {
  const decisions = records(costs.decisions, "decisions").filter(
    ({ id }) => id === `${mode}.whole-program`,
  );
  if (decisions.length !== 1) throw new TypeError(`Expected one ${mode} whole-program decision`);
  const decision = decisions[0]!;
  if (decision.mode !== mode) throw new TypeError(`The ${mode} decision names another mode`);
  const candidates = records(decision.candidates, "candidates").map((row, index) =>
    candidate(row, index),
  );
  if (new Set(candidates.map(({ id }) => id)).size !== candidates.length)
    throw new TypeError("Candidate identities repeat");
  const selectedId = text(decision.selectedCandidateId, "selected candidate");
  const published = candidates.find(({ id }) => id === selectedId)?.vector;
  if (published === undefined)
    throw new TypeError("The selected candidate is not a feasible candidate");
  if (!identical(published, vector(costs.totals, "published totals")))
    throw new TypeError("The selected candidate's vector does not match the published totals");
  for (const { id, vector: other } of candidates)
    if (other !== undefined) expectSameShape(published, other, id);
  if (!selectedId.endsWith(":none")) return false;
  for (const { id, vector: other } of candidates) {
    if (id === selectedId || other === undefined) continue;
    const ranked = rank(mode, published, other);
    if (ranked !== undefined && ranked < 0) continue;
    const exactTie = ranked === 0 && identical(published, other) && selectedId < id;
    expect(exactTie, `${mode} rule: the unoptimized build is not ahead of ${id}`).toBe(true);
  }
  return true;
}

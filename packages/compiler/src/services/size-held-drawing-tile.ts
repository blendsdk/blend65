import { isDeepStrictEqual } from "node:util";
import { tryC64FunctionOrder } from "../layout/c64-function-order.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { bodySpriteReservation } from "./shared-storage.js";
import type { SpriteReservation } from "./shared-storage.js";
import { closeSizeCandidate, tryBodySpriteCandidate } from "./size-selection.js";
import type { TargetProfile } from "../target/profile.js";
import type {
  ClosedSizeCandidate,
  SizeCandidateInput,
  SizeCandidateResult,
} from "./size-selection.js";

/** Match the actual split, since first-fit may put an offered body on the other side. */
function realizedSplit(
  ordinary: ClosedSizeCandidate["shared"]["layout"],
  placed: ClosedSizeCandidate["shared"]["layout"],
  reservation: SpriteReservation,
  fill: number,
): boolean {
  const sheet = placed.intervals.find(({ id }) => id === reservation.id);
  const padding = placed.intervals.find(
    ({ kind, end }) => kind === "fill" && end === reservation.start - 1,
  );
  const actualFill = padding === undefined ? 0 : padding.end - padding.start + 1;
  const main = ordinary.program.c64Startup?.mainLabel;
  if (main === undefined || sheet?.start !== reservation.start || actualFill !== fill) return false;
  const chosen = [main, ...(reservation.before ?? [])];
  const others = ordinary.program.functions.map(({ id }) => id);
  const order = [...chosen, ...others.filter((id) => !chosen.includes(id))];
  const bodies: { id: string; origin: number }[] = [];
  for (const { id, origin } of placed.program.functions) {
    if (origin === undefined) return false;
    bodies.push({ id, origin });
  }
  bodies.sort((left, right) => left.origin - right.origin);
  // The sheet address and the fill are exact, so this order also fixes who is on which side.
  return isDeepStrictEqual(
    bodies.map(({ id }) => id),
    order,
  );
}

/**
 * The chosen variant has no taken relative branch that crosses a page.
 * The NMOS comparison uses the PC after both branch bytes, even if the opcode
 * itself is still on the same page as the target.
 */
function branchesStayOnPage(program: MachineProgram): boolean {
  for (const fn of [program.startup, ...program.functions]) {
    const addresses = new Map(fn.blocks.map(({ label, origin }) => [label, origin]));
    for (const block of fn.blocks) {
      const branch = block.terminator;
      if (branch.kind === "long-branch") return false;
      if (branch.kind !== "branch") continue;
      const target = addresses.get(branch.target);
      if (block.origin === undefined || target === undefined || branch.cost.bytes !== 2)
        return false;
      const afterOperand = block.instructions.reduce(
        (pc, instruction) => pc + instruction.cost.bytes,
        block.origin + branch.cost.bytes,
      );
      if (afterOperand >>> 8 !== target >>> 8) return false;
    }
  }
  return true;
}

/**
 * Let the function-order step move bodies on their own side of the sheet until every branch
 * stays on its page. The result is only an order: it is placed and checked again from the start.
 */
function orderOnPage(
  placed: ClosedSizeCandidate["shared"]["layout"],
  reservation: SpriteReservation,
  profile: TargetProfile,
): SpriteReservation | undefined {
  const moved = tryC64FunctionOrder(placed, profile, reservation.id);
  if (moved === undefined || !branchesStayOnPage(moved.layout.program)) return undefined;
  const { functions, c64Startup } = moved.layout.program;
  const before = [...functions]
    .sort((left, right) => left.origin! - right.origin!)
    .flatMap(({ id }) => (id === c64Startup?.mainLabel ? [] : [id]));
  return Object.freeze({ ...reservation, before: Object.freeze(before) });
}

/** What one step of the drawing recipe offers, and what the next step may extend. */
export interface DrawingTileTrials {
  /** Placed, page-checked entrants and their classified refusals. */
  readonly trials: readonly SizeCandidateResult[];
  /**
   * The accepted build, or else one that was refused only because a branch crosses a page.
   * The next step moves the code again, so that says nothing about its own placement. Only the
   * code of a refused build may be used: it is never published and never sets a price to beat.
   */
  readonly basis: ClosedSizeCandidate | undefined;
}

/**
 * Qualify a successor of the guarded drawing recipe with the existing
 * body closer. Ordinary placement only supplies layout facts. Only the
 * original held drawing trial may offer the later equal-fill split.
 * @param early Recipe identity for the ordinary and earliest split.
 * @param later Same lowering with a distinct identity, if a later split is allowed.
 * @param incumbent The last accepted build, whose size an entrant has to beat.
 * @param validate Existing startup and final frame proof for a closed tuple.
 * @returns The entrants to record and the build a further step extends. A split with a branch
 * across a page may come back once in another function order; the page check stays the same.
 */
export function closeHeldDrawingTileCandidates(
  early: SizeCandidateInput,
  later: SizeCandidateInput | undefined,
  incumbent: ClosedSizeCandidate,
  validate: (trial: SizeCandidateResult) => SizeCandidateResult,
): DrawingTileTrials {
  const ordinary = validate(closeSizeCandidate(early));
  if (ordinary.kind !== "complete") return { trials: [ordinary], basis: undefined };
  const layout = ordinary.value.shared.layout;
  const split = bodySpriteReservation(layout, early.checked.profile, later !== undefined);
  if (split === undefined) return { trials: [], basis: undefined };
  const bytes = ordinary.value.cost.programBytes - split.currentFill + split.fill;
  if (bytes >= incumbent.cost.programBytes) return { trials: [], basis: undefined };
  let crossing: ClosedSizeCandidate | undefined;

  const close = (
    input: SizeCandidateInput,
    reservation: SpriteReservation,
    reordered = false,
  ): SizeCandidateResult => {
    const trial = validate(tryBodySpriteCandidate(input, ordinary.value, reservation));
    if (trial.kind !== "complete") return trial;
    const placed = trial.value.shared.layout;
    const realized =
      trial.value.cost.programBytes === bytes &&
      realizedSplit(layout, placed, reservation, split.fill);
    const stays = branchesStayOnPage(placed.program);
    if (realized && !stays) {
      crossing ??= trial.value;
      // One new order is all a split gets; if that one still crosses a page, it is refused.
      const ordered = reordered
        ? undefined
        : orderOnPage(placed, reservation, input.checked.profile);
      if (ordered !== undefined) return close(input, ordered, true);
    }
    const reason = !realized
      ? "Held tile placement changes the requested split or complete price"
      : stays
        ? null
        : early.plan.sourceFacts.privateFloorCarry === undefined
          ? "Held tile placement leaves a taken branch page penalty"
          : "Private floor carry placement leaves a taken branch page penalty";
    return reason === null
      ? trial
      : {
          kind: "rejected",
          plan: trial.value.plan,
          rejectionKind: "layout",
          reason,
          source: input.checked.program.semantic.main.span,
          objectId: reservation.id,
        };
  };
  const first = close(early, split.reservation);
  const trials =
    first.kind === "rejected" && later !== undefined && split.laterReservation !== undefined
      ? [first, close(later, split.laterReservation)]
      : [first];
  const accepted = trials.find((trial) => trial.kind === "complete");
  return { trials, basis: accepted?.kind === "complete" ? accepted.value : crossing };
}

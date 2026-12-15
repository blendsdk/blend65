# Requirements: Slither expert-cost recovery (DEF-7)

> **Governing RD**: RD-08 (optimization and expert output) — thin delta form.

## Scope of this plan (delta view)

### In this plan

- The ten Slither defect classes (`02-current-state.md` §Gaps), classes 1–2 already done and
  class 3/4 partly done (AR-1, AR-2).
- Carried findings in `00-ambiguity-register.md` §Carried findings: MC-001 known-Y reuse; optimized
  builds keeping whole-function lifetimes; the `peekw(a) + peekw(b)` copy chain.
- Replacing the hard-coded constant-multiply cases with a general method (user, 2026-12-14).
- Amending the frozen Slither cost test for optimized modes, table and helper charging, and shared
  homes (AR-3, AR-4, AR-14), with exact per-value user approval.

### Deferred / out of this plan

- Slither source changes; licensing; DEF-5 integration; any push (user-owned).
- The final Slither compiler pin and the exact `W10172` warning sites (user-owned, end of Phase 7).

## Plan-local decisions

All in `00-ambiguity-register.md`: AR-1..AR-16. None is restated here.

## Acceptance Criteria

1. The frozen Slither expert-cost gate, amended per AR-3/AR-4/AR-14 with approved values, passes
   in `balanced`, `speed` and `size`; `none` passes its behavior checks (AR-3).
2. Every ST-case in `07-testing-strategy.md` passes, including the two value-cost oracles that are
   RED today (`test/rd04/temporary-storage-values.spec.test.ts`,
   `test/rd05/borrowed-field-values.spec.test.ts`).
3. No previously passing output gets larger in any mode; any frozen expectation change is shown to
   the user with exact path and old/new values and approved before commit.
4. Each phase rechecks Ledge Room or Boing Ball (AR-6) and replays Slither in VICE with values,
   bitmap and inputs matching the expert reference.
5. `yarn test:full` passes once at the end (AR-16); compile time and peak memory are recorded
   (AR-15).

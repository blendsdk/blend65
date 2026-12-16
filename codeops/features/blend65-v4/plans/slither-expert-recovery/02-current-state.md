# Current State: Slither expert-cost recovery (DEF-7)

> Measured 2026-12-14/15 on the unchanged Slither witness, after T-337, T-338 and T-339.

## Existing Implementation

### What Exists

| Mode | Code bytes | PRG bytes | Private function storage |
|---|---:|---:|---:|
| `none` / `balanced` | 2,571 | 3,262 | 74 B (ZP 8) |
| `size` / `speed` | 2,311 | 3,022 | 118 B (ZP 10) |
| Expert reference | 790 (+73 tables) | 910 | 16 + 2 frame |

`balanced` equals `none` for games, because the only cycle path is entry-to-return and a game never
returns (`services/evidence.ts:528–536`, `services/entry-path-cycles.ts:485–535`).

Per-routine `size` code bytes against the expert limits (frozen test, routine plus its tables):

| Routine | Now | Limit | Routine | Now | Limit |
|---|---:|---:|---|---:|---:|
| `main` | 951 | 268 | `initialState` (initialize) | 85 | 28 |
| `resetBoard` | 348 | 156 | `startRound` (start) | 58 | 30 |
| `nextPosition` (move) | 266 | 71 | `chooseDirection` (choose) | 49 | 37 |
| `markPixel` (+`pixelByteOffset` 137, `pixelBit` 35) | 115 | 84 | `canStartRound` (permission) | 33 | 23 |
| `isOccupied` | 109 | 89 | `beginCollision` / `finishCollision` | 17 / 17 | 20 / 18 |
| `incrementScore` | 85 | 47 | | | |

The frozen measurement counts only a routine's own code and exact-owner homes; AR-14 changes that.

### Relevant Files

| Area | Files |
|---|---|
| Candidate selection | `services/services.ts` (~640–1450), `services/size-selection.ts`, `machine/optimization-cost.ts` |
| Cycle evidence | `services/evidence.ts`, `services/entry-path-cycles.ts` |
| Size observers | `services/size-observer*.ts`, `services/size-observers.ts` |
| Storage | `storage/selection.ts`, `storage/interference.ts`, `storage/lifetime-narrowing.ts`, `storage/closure.ts`, `machine/bind.ts`, `services/shared-storage.ts` |
| Cleanup | `machine/optimization-cleanup.ts`, `machine/call-register-retention.ts` |
| Loops | `machine/lower-induction.ts`, `machine/borrowed-fill-loop.ts`, `machine/block-layout.ts` |
| Aggregates | `semantic/returned-local-destination.ts`, `machine/lower-aggregate*.ts` |
| Arithmetic | `machine/lower-arithmetic.ts`, `machine/lower-variable-shift.ts`, `machine/lower-scalar.ts` |

## Gaps Identified

| # | Defect class | State | Evidence |
|---|---|---|---|
| 1 | Fixed element addresses | Done | `bd1a6580` |
| 2 | Borrowed field offsets | Done; MC-001 open (20 B) | `420b220f`; register §Carried findings |
| 3 | Temporaries whole-function-lived | Done for published canonical builds; open for optimized candidates and the proof reference | `storage/selection.ts` canonical branch (`narrowLifetimes`) |
| 4 | Named locals overlay only in the closed size bundle | Same as 3 | `storage/interference.ts` `coveredBindingRequests` |
| 5 | Store/reload and temporary-to-temporary copies; self-copies after overlay | Open | oracles above; `sink(peekw(a)+peekw(b))` 58 vs 22 B |
| 6 | Loop bodies laid out after the tail (`bcs; jmp`) | Open | Slither `main`, `resetBoard` |
| 7 | Pointer induction only for one loop shape; borrowed fill only in `none` and blocked whole-program | Open | `lower-induction.ts:139–420`, `borrowed-fill-loop.ts:160–537` |
| 8 | Nested literals and returns built in temporaries before copy | Open | `initialState` 85 vs 28 |
| 9 | Arithmetic special cases (constant multiply list, `%`-bounded shift, `b ? 1 : 0`, `adc #1` vs `inc`) | Open | `incrementScore`, `pixelByteOffset` |
| 10 | Whole-program variant selection; one refusal discards the variant; `balanced` == `none` | Open | `size-selection.ts:898–960,1724–1746` |

## Dependencies

- Internal: Phase 2 builds on Phase 1's qualified candidate time-sharing (AR-10, ST-6); Phase 3's allocation-aware
  cleanup needs Phase 2's homes; Phase 7 needs all others.
- External: ACME 0.97, VICE 3.10 `x64sc` (serial).

## Risks and Concerns

| Risk | Mitigation |
|---|---|
| Choice groups become whole-program-sized on a 6502 (zero page and layout couple everything) | Prove independence; widen scope conservatively (AR-7) |
| Larger search costs compile time | Finite measure, recorded timings and memory (AR-15) |
| Overfitting to Slither | Non-Slither witness per fix; Ledge Room/Boing Ball rechecks (AR-6) |
| Frozen pins move as outputs shrink | Exact per-value approval before commit |

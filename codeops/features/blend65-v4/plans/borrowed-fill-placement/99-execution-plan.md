# T-334: Price borrowed fills at their final addresses

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-334
> **Progress**: 3/3 tasks (100%)
> **Baseline**: `a1729c1c`

## Contract

Continue [#255](https://github.com/blendsdk/blend65/issues/255). A fixed
8,000-byte fill at `$09E3` takes 96,452 nominal cycles even though a
40-byte equivalent takes 88,593 there. The same 38-byte loop is best at
the default address. On the NMOS 6510, a taken branch crosses when
its destination and its PC after the operand are on different pages.
The extra cycle applies on every taken iteration, not once per loop.

As with an ordinary fixed array in C or Rust, these are equivalent
implementations of the same writes. Honor explicit code placement, preserve
the borrowed argument, store order, flags and caller state, and retain the
existing compiler proof for ordinary RAM and raw observers in both layouts.
The scope is the existing direct `none` C64 cooperative PRG path.

## Design and verification

Use the existing lowering, storage closure, binding and final layout for
each eligible ordering. Charge the exact generated fill prefix from entry
to the source continuation: instruction costs, exact trip counts, and each
actual branch edge. A short tail may repay its setup at one placement even
when it loses at another. Keep the existing size bound against ordinary
lowering and compare full loaded byte counts, including gaps and padding.
Between the two complete candidates, choose the form no slower on every
proved fill and faster on at least one. Resolve equal times by loaded size.
If individual fills disagree or both costs tie, keep the previous
admissible ordering rather than guess which call is hotter. When none of
the fills was previously eligible for tail-first, the extra trial may
use tail-first for short tails. This retains the previous mix when
long and short tails occur together and avoids an extra set of trials.
This task does not add a placement search or claim cycles for arbitrary
continuation code. A known layout/resource refusal leaves the other
feasible form available. Unexpected compiler invariants still surface
through the existing pipeline.

- [x] Author independent linked-cost and serial VICE witnesses. Record the baseline failure for the fixed crossing and baseline behavior.
- [x] Compare the final layouts and verify the selection and fallback controls.
- [x] Complete specialist reviews and the affected gate; replay the unchanged combined Slither artifact and commit locally.

**Task verify:** `yarn typecheck` and `yarn test:changed --include test/rd04/borrowed-fill-placement.spec.test.ts --include test/rd04/borrowed-fill-placement-vice.spec.test.ts --include test/rd04/borrowed-fill-loop.spec.test.ts --include test/rd04/borrowed-fill-loop-vice.spec.test.ts --include test/rd04/borrowed-fill-loop-fallback-vice.spec.test.ts --include test/rd04/borrowed-word-index.spec.test.ts --include test/rd04/borrowed-word-index-vice.spec.test.ts --include test/rd04/array-fill.spec.test.ts`.

The linked baseline fails at `$09E3` (96,452 versus 88,593) and
`$09E9` (6,227 versus 5,730), on both caller choices. The `$09E1` control
passes and the two-buffer VICE behavior test passes before the repair.
Independent ACME assembly confirms the 40-byte alternative at `$09E3`:
the inner branch reads its next opcode at `$09FA`, and the outer edge
crosses from `$0A01` to `$09F5` 30 times.

| Linked fixture | Baseline code bytes / cycles | Selected code bytes / cycles | Selected PRG bytes |
|---|---:|---:|---:|
| 8,000 at `$09E3` | 38 / 96,452 | 40 / 88,593 | 810 |
| 8,000 at `$09E1` | 38 / 88,484 | 38 / 88,484 | 806 |
| 514 at `$09E9` | 40 / 6,227 | 38 / 5,730 | 814 |

All three linked cost tests pass after selection. The new VICE test ran
both caller choices in separate serial boots at `$09E3` before and after the
repair. It verifies the ordered writes, both guards, the untouched buffer,
processor state on return and the caller's saved values. The 15 compiler
admission tests pass, including the same-page short-tail and loaded-size
tie, conflicting fill costs, and the RAM-window fallback for both
long and short tails. The classified-refusal control gives only the
tail-first trial an occupied fixed address and lets the real layout
reject it. Selection returns the already proved page-first build.

An extra VICE probe links the 514-byte fill at `$09E9`, then fills
`$48FF` with `$A5`. The low-byte adjustment `$FF + 2` carries. VICE sees
all 514 ascending stores, both guards and the expected return state.

The combined Slither project builds to the same 4,103-byte PRG:
`2c78404724be68daf2fc632fb16ef4a47181586b560029f920ee6089d13f2105`.
The disposable replay verifies the five source hashes, the exact wrapper,
and all four frozen test hashes. The approved pin remains `becf49e2`.

The machine-code, platform, and storage/ABI reviews found no production
defect. The correctness review requested the classified-refusal control;
it passed in isolation and is included in the affected checkpoint.

The final build and typecheck passed. The affected gate passed 2,880
compiler tests, six linked integration tests and 12 serial VICE tests
(2,898 passed, two skipped). This includes the unrelocated borrowed fill,
the checked boundaries and ordered fallback, and the existing word-index
and array-fill cases. The result is VICE-verified / hardware-unverified.

Use serial VICE 3.10, ACME 0.97, PAL/8580 KERNAL PRG, and independently
derive nominal CPU costs from `MOS-PGM-1976`. Bus behavior uses
`MOS-HW-1976`. Expert authority is 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, especially _Loops and
induction_ and _Relative Branches and Repair Ownership_. Whole-program
Slither qualification and its pin are separate.

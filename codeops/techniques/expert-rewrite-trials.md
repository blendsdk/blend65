# Expert rewrite trials

The record for the directive "learn from hand-written code" in `AGENTS.md`. One row per trial, then the
ranked list of rules that came out of the trials. A rule counts as confirmed only after someone other than
the author has verified the rewrite.

## Method

1. Save the listing our compiler made and its source. Record the compiler commit, the mode, code and table
   bytes, zero page, other RAM and cycles.
2. An agent that does not work on the compiler rewrites it step by step, inside the C64 contract of the
   directive, and explains every step.
3. Someone else assembles both versions and runs them on random and edge inputs. They compare results, lasting
   memory, hardware accesses, stack depth, bytes, zero page and worst-case cycles. A simulator run is enough for
   a step; the final version also runs in VICE.
4. For each saving, count the real programs in which the same code shape occurs. Fewer than two: record it, do
   not build it.
5. A rule enters the compiler through a plan task, with a specification test that is not the trial program.
6. Rebuild the trial program and record the part of the gap that is closed.

## Trials

| # | Program | Compiler and mode | Before | Rewrite | Verified by someone else | Status |
|---|---|---|---|---|---|---|
| 1 | Slither rules | uncommitted fill build on `ab04589b`, `size` | 1,419 B code, 40 B homes | 597 B, 10 B homes, 2 of them zero page (all functions kept, same store order); 400 B + 14 B table, 5 B homes (functions merged, same store order) | yes: second simulator, 100 other inputs; the 597 B version also in VICE by the author | [explained step by step](trials/slither-size.md) |
| 1b | Slither rules, Oscar64 1.32.273 `-Os` as second example | same | 1,419 B code | 715 B code + 57 B tables | 68 inputs in a simulator: same results | results in `08-gap-attribution.md` of the plan `slither-expert-recovery` |
| 2 | Boing Ball (sprites, frame timing) | `ab04589b`, `size` | 1,100 B code | in progress | not yet | running |
| 3 | Ledge Room (game logic, joystick, sprites, tables) | `ab04589b`, `size` | 914 B code | in progress | not yet | running |

Trial 1b is not a like-for-like target: Oscar64 skips and reorders volatile reads, reorders ordinary stores and
uses more zero page than the Slither limit allows.

## Ranked rules

Provisional, from trial 1 only. "Programs" is filled in after trials 2 and 3; a rule with fewer than two stays
out. The numbers are the bytes saved in trial 1, in the order the steps were taken, so they depend on each other.

| Rule | Steps | Bytes | Programs | Plan |
|---|---|---|---|---|
| Compute a result straight into its final home; do not reload what a register still holds; build an address in the pointer itself, with the base folded in | 2, 7, 8 | 276 | open | 3.2, 3.3, 5.2 |
| Turn repeated code into one function or a loop, also when it differs by one constant or a fixed distance (`size` only) | 9, 10, 18 to 22 | 262 | open | 6.1, 6.1b |
| Choose the loop form per loop: test at the bottom, the pointer as loop variable, `abs,x` for a fixed base | 12, 13, 14 | 97 | open | 3.4, 4.3 |
| Keep a Boolean as a condition until somebody needs 0 or 1 | 3, 4 | 79 | open | 3.4 (MC-4504) |
| Know what A, X, Y and the flags hold, also across calls | 5, 11, 37 | 47 | open | 3.3 (MC-4505) |
| Merge a function with one call into its caller | 25 | 27 | open | 4.2 |
| Let the addressing mode do part of the sum; memory as second operand | 15, 16 | 25 | open | 5.2 |
| A record with only known values needs no memory | 26 | 16 | open | 4.2 (MC-4502) |
| Use value ranges, such as `x & 7 < 8` | 6 | 16 | open | 5.3 |
| Share memory between values that are not alive together | 23 | 0 (13 B RAM) | open | 2.2 |

Not to be built: end tests that work for one address only, a register value that happens to be left by the
previous loop, the decimal carry without a proof of valid digits, and removing a store that is cleared later.

## Program kept back

Not chosen yet. It must be a program that no rule was derived from, so Slither, Ledge Room, Boing Ball and the
programs in the 116-build comparison do not qualify.

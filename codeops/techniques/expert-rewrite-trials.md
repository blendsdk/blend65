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
| 1 | Slither rules | uncommitted fill build on `ab04589b`, `size` | 1,419 B code | in progress | not yet | running |
| 1b | Slither rules, Oscar64 1.32.273 `-Os` as second example | same | 1,419 B code | 715 B code + 57 B tables | 68 inputs in a simulator: same results | results in `08-gap-attribution.md` of the plan `slither-expert-recovery` |
| 2 | Boing Ball (sprites, frame timing) | `ab04589b`, `size` | 1,100 B code | in progress | not yet | running |
| 3 | Ledge Room (game logic, joystick, sprites, tables) | `ab04589b`, `size` | 914 B code | in progress | not yet | running |

Trial 1b is not a like-for-like target: Oscar64 skips and reorders volatile reads, reorders ordinary stores and
uses more zero page than the Slither limit allows.

## Ranked rules

None yet. The first list follows from trial 1.

## Program kept back

Not chosen yet. It must be a program that no rule was derived from, so Slither, Ledge Room, Boing Ball and the
programs in the 116-build comparison do not qualify.

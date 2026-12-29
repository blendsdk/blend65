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
| 2 | Boing Ball (sprites, frame timing) | `ab04589b`, `size` | 774 B application code (1,100 B with start-up), 473 cycles in the worst frame, 7,167 B loaded | `size`: 177 B + 5 B table, 1,601 B file; `speed`: 115 cycles with 2,340 B of tables, or 199 without | yes: separate harness, 18,900 frames; not in VICE | [explained step by step](trials/boing-ball.md) |
| 3 | Ledge Room (game logic, joystick, sprites, tables) | `ab04589b`, `size` | 508 B application code (914 B with start-up), 414 cycles in the worst frame | `size`: 330 B + 28 B tables; `speed`: 198 cycles with 454 B + 123 B tables | yes: separate harness, 48 sequences of 600 frames; not in VICE | [explained step by step](trials/ledge-room.md) |
| 4 | Lunar lander (bitmap, sprite, joystick, sound; written by an outside author, #282) | `683c53e4`, `speed` | 4,923 B application code, 14,756 cycles in the worst flight step | `size`: 1,260 B + 8 B tables, 2,558 cycles | yes: another simulator, 1,781,937 comparisons, an interrupt before each instruction, and VICE: equal at all 2,180 stops except 12 pictures that differ for one frame ([check](trials/lunar-lander-verification.md)) | [explained step by step](trials/lunar-lander.md) |
| 5 | Fourteen small units (the permanent yardstick) | `683c53e4`, `size` and `speed` | whole loops: `size` 2,270 B, 5,183 typical cycles; `speed` 2,191 B, 4,925 | `size` 568 B, 1,101 cycles; `speed` 821 B, 895 | yes: another simulator, about 3.6 million passes; two `size` functions are equal only for an index inside the array; shorter loops found (557 B); not in VICE | [units, hand versions and causes](trials/small-units/README.md) |

Trial 1b is not a like-for-like target: Oscar64 skips and reorders volatile reads, reorders ordinary stores and
uses more zero page than the Slither limit allows.

## Ranked rules

After three trials. "Programs" names the trials that show the rule; a rule with fewer than two stays out.
The bytes are those saved in trial 1, in the order the steps were taken, so they depend on each other.

| Rule | Steps | Bytes | Programs | Plan |
|---|---|---|---|---|
| Compute a result straight into its final home; do not reload what a register still holds; build an address in the pointer itself, with the base folded in | 2, 7, 8 | 276 | 1 (276 B), 2 (steps 03, 11: 82 B) | 3.2, 3.3, 5.2 |
| Turn repeated code into one function or a loop, also when it differs by one constant or a fixed distance (`size` only) | 9, 10, 18 to 22 | 262 | 1 (262 B), 2 (steps 07, 13, 16: 65 B), 3 (step 23: 9 B) | 6.1, 6.1b |
| Choose the loop form per loop: test at the bottom, the pointer as loop variable, `abs,x` for a fixed base | 12, 13, 14 | 97 | 1; 2 has no counted loops | 3.4, 4.3 |
| Keep a Boolean as a condition until somebody needs 0 or 1 | 3, 4 | 79 | 1 only so far | 3.4 (MC-4504) |
| Know what A, X, Y and the flags hold, also across calls | 5, 11, 37 | 47 | 1 (47 B), 2 (steps 04, 18, 20: 124 B), 3 (steps 01, 19, 20, 24, 27, 30: 21 B) | 3.3 (MC-4505) |
| Merge a function with one call into its caller | 25 | 27 | 1 (27 B), 3 (step 03: 11 B) | 4.2 |
| Let the addressing mode do part of the sum; memory as second operand | 15, 16 | 25 | open | 5.2 |
| A record with only known values needs no memory | 26 | 16 | 1 (16 B), 2 as plain variables (step 02: 115 B) | 4.2 (MC-4502) |
| Use value ranges, such as `x & 7 < 8` | 6 | 16 | 1 (16 B), 3 (step 05: 7 B) | 5.3 |
| Share memory between values that are not alive together | 23 | 0 (13 B RAM) | 1; 2 uses zero page for variables (step 06: 47 B) | 2.2 |

From trial 2, not seen in trial 1: straighter branches and joined ends (71 B), and placing aligned data after the code
size is known (5,568 loaded bytes; only possible once the code is 685 B or less).

Ledge Room was already the best of the three (508 B against 330 B + 28 B of tables), because earlier plans worked on
it. Its savings are many small ones, and most need whole-program ranges.

**Seen in two programs, outside the application code:** start-up saves 49 bytes of machine state in Boing Ball and 58 in
Ledge Room that nothing reads back, because `main` never returns and the restoration is already left out. An earlier
plan measured 316 B of code for this in Boing Ball. It stopped there, because an interrupt handler left behind by an
earlier program could read the saved bytes (`boing-ball-parity/00-preflight-report-startup-captures.md`). That
decision belongs to the user, and frozen tests pin the present behaviour.

## Rules that are in the compiler

Step 6 of the method: measured again after each rule. Units are the 28 builds in `size` and `speed` (own code; 1,389 B by
hand). The lander is own code in `size` / `speed` (1,268 B by hand).

| Date | Rule | Slither | Units | Lander | Learned from / also helps |
|---|---|---:|---:|---:|---|
| | Start (`683c53e4`) | 1,416 | 4,427 | 5,583 / 4,923 | |
| 2026-12-27 | Do not load or test again what A, X or Y still holds | 1,335 | 4,381 | 5,583 / 4,923 | Slither / Boing Ball (371 to 335 cycles), 8 of the 14 units |
| 2026-12-27 | Simplify the program before code generation: finish constants, work out equal values once, move constant index parts into the address; leave out code behind an endless loop | 1,288 | 3,759 | 4,814 / 4,202 | Lander, units / Slither, 444 of 532 loop programs, about 24% fewer cycles over all of them |
| 2026-12-28 | Work out an array address once before the loop; inside, use the counter, a scaled counter or a zero-page pointer | 1,288 | 3,658 | 4,814 / 4,033 | Lander (1,846 to 1,656 cycles per frame in `speed`) / `m1` (`size` 2,303 to 2,110 B, `speed` 1,937 to 1,730 B, about 10% fewer cycles per frame) and the unit `move-enemies` |
| 2026-12-29 | In `size`, count the bytes that are really used before zero page; put code that is only jumped to directly behind its branch; share equal ends of branches; keep every accepted saving when another one is refused; in `speed`, take a build that is proved slower nowhere and faster somewhere | 1,239 | 3,628 | 3,969 / 3,969 | Boing Ball (`size` 1,100 to 603 B of code) and the lander / `m1` (2,940 to 2,555 B of code, about 9% fewer cycles per frame in `size`), Slither, 5 of the 14 units |
| 2026-12-29 | Keep a value in A, X or Y from its store to its last read inside one block, so that its place in memory and the copies through it go | 1,170 | 3,081 | 3,811 / 3,813 | Units (all 14 smaller) / lander (31 fewer cycles per frame), `m1` (1,665 to 1,558 B, 267 fewer cycles per frame), Slither `size` |

## What trial 2 showed about the compiler

1. **Boing Ball gets the unoptimized build in `size` and `speed`.** Two optimized candidates are refused by three separate
   checks: raw access in a loop without a proof, the sprite pointers at `$07F8`, and the address of the sprite data.
2. **Admission alone would not change the result.** With the checks switched off in a scratch copy, the same build
   still wins: all candidates load 7,167 bytes, and the others need more RAM. Because of point 4 this does not show
   how large their code is.
3. **The basic rules are missing in ordinary code too.** In a small program that is accepted and optimized, the
   compiler still emits `lda y / sta $d001 / lda y / sta $d003`, and stores constants in RAM only to load them again.
4. **`size` cannot see smaller code in front of aligned data.** It compares loaded bytes, and the filler before the
   sprite data takes up whatever the code gives back. Smaller code therefore looks like no gain until the data can
   move, and the step-by-step search never gets there.

Not to be built: end tests that work for one address only, a register value that happens to be left by the
previous loop, the decimal carry without a proof of valid digits, and removing a store that is cleared later.

## Program kept back

A sealed game of 694 lines (sprites, collisions, its own raster interrupt, sound), written by two outside models on
2026-12-26 (#284 the game, #285 the same game by hand in 6502). Its folder `blend65-sealed/` beside the checkout is closed
to everyone who works on the compiler or reviews it; only the numbers that its `check.sh` prints may be used. Start at
`683c53e4`: `size` 7,012 B of code against 1,081 B by hand, 13 against 4 zero-page bytes.

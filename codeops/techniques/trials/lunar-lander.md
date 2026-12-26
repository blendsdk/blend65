# Lunar Lander: where the 4,923 bytes come from

Listing: `res/base/lunar-lander-c64-pal-prg-kernal-6581-speed.asm`. Goal of the rewrite: `size`.
Only 26% of the listing is work a hand-written version also does. The complete rewrite is 1,260 B of code plus 8 B of new tables.

## 1. Causes

Every byte of the listing is in exactly one row; `attribution.py` holds the division per line and checks the sum.
"LR" = also seen in Ledge Room (`yes`, `part`, `no`).

| # | Cause | Bytes | Share | Places | LR |
|---:|---|---:|---:|---:|---|
| 1 | Constant index not worked out: the whole address is built again for each `a[v + const]` | 641 | 13.0% | 17 | no |
| 2 | Address calculated again, or in too many steps | 534 | 10.8% | 22 | part |
| 3 | Call and argument traffic | 466 | 9.5% | 53 | part |
| 4 | Multiplication, division and shifts by constants | 425 | 8.6% | 14 | no |
| 5 | The same work written out more than once | 326 | 6.6% | 23 | yes |
| 6 | Constant worked out at run time | 202 | 4.1% | 7 | no |
| 7 | 16-bit work where 8 bits suffice | 190 | 3.9% | 15 | yes |
| 8 | Value stored and reloaded, or copied between temporaries | 165 | 3.4% | 49 | yes |
| 9 | Signed comparisons | 128 | 2.6% | 15 | no |
| 10 | Loop form: test at the top plus `jmp`, limit worked out on every pass | 110 | 2.2% | 19 | yes |
| 11 | Variable in absolute memory, not zero page (1 B per access in needed code only) | 107 | 2.2% | 107 | yes |
| 12 | Booleans and other comparisons | 97 | 2.0% | 18 | part |
| 13 | Plus or minus one as load, add, store | 82 | 1.7% | 16 | no |
| 14 | Branch around a jump, jumps to jumps | 81 | 1.6% | 26 | no |
| 15 | Known register or flag loaded again | 73 | 1.5% | 38 | yes |
| 16 | Path back to the restore code (`main_12`, never reached) | 3 | 0.1% | 1 | yes |
| | Needed work | 1,293 | 26.3% | | |
| | **Total** | **4,923** | | | |

The division is a judgement where causes overlap: a byte goes to the cause whose removal takes away the largest whole block.
So the rows add up, but one rule alone will not always give its full row. For example, 4 and 7 make each other's rest smaller.
One pattern runs through most rows: 725 of the 2,029 instructions (2,175 B) work on temporaries at `$8217-$8272`.
204 of those are shifts of a word in RAM (612 B). The rewrite needs no such temporaries.

**Outside the 4,923 B:** start-up 431 B and restore 386 B. The game never ends, so the restore code is never reached.
About 378 B of the start-up only save machine state for it. The rewrite keeps start-up as it is and leaves the restore code out.
Dropping the saves is the user's decision (an old interrupt handler could read them; see the Boing Ball note in the trials file).

## 2. Two examples per cause

Numbers are line numbers in the listing, with the bytes of that range.

| # | Listing | Hand-written | Why it is safe |
|---:|---|---|---|
| 1 | 1768-1791, 62 B: `pixels[cell*8+3]` after `pixels[cell*8+1]` | `iny / iny / sta (p),y` | same `cell`; the offset is below 8 and `cell*8` ends in three zero bits |
| 1 | 2161-2174, 31 B: `pixels[lastSpeed+2]` | `sta pixels+2,x` | a byte index fits in X, and `abs,x` adds it with 16 bits |
| 2 | 1127-1145, 49 B: `tile` copies `cell` twice and shifts it in RAM | `locate`: shift in A and in the pointer itself, base added to the high byte | both arrays start on a page boundary |
| 2 | 1749-1764, 43 B: pointer to the cell that `tile` just filled | nothing: `p` still points there | `tile` leaves `p` alone and nothing changes `cell` in between |
| 3 | 532-543, 31 B: `launch` stores 4 arguments (6 B of values) for `gauges` | nothing: `gauges` reads `fuel` and `fall` itself; 80 is a constant | every call passes the same variables and the same constant |
| 3 | 2558-2563, 15 B: `tally` saves the digit to set the cell for `glyph` | `ldx #GOLD / jsr glyph`; `glyph` steps the cell itself | all calls draw cells from left to right |
| 4 | 1258-1289, 88 B: `level * 40 + column` | step the cell by 40 per row (`sbc #40`) | the loop walks down the same column |
| 4 | 928-942, 45 B: `x >> 7` with seven double shifts | `asl` of the low byte, `rol` of the high byte: the result is there | `(x >> 7)` is `(x << 1) >> 8`; the carry is bit 8 |
| 5 | 720-726, 17 B and 705-711, 19 B: `fall += 1`, then `fall -= 3` | one add of -2 or +1 | nothing reads `fall` in between |
| 5 | 731-802: clamp and move for `y`, a copy of 610-700 for `x` | one routine `axis` with X = 0 or 2 | same steps, only addresses and limits differ |
| 6 | 258-285, 74 B: sprite block number from the address of `CAPSULE` | `lda #0` | the address is pinned at `$8000` |
| 6 | 628-635, 17 B: -128 worked out as `$7f + 1` | `#$80` | both sides are constants |
| 7 | 1681-1695, 44 B: `noise >> 5` as a word | `lsr` five times on A | a byte shifted right stays a byte |
| 7 | 1527-1540, 41 B: `pad * 8` as a word, stored twice | `asl` three times on A | `pad` is one of 4 table values, at most 24 |
| 8 | 1019-1021, 8 B: store the ground height, load `feet`, compare | `cmp (p),y` | the value is used once |
| 8 | 822-823, 5 B: the constant `$80` goes through RAM for one `sbc` | `sbc #$80` | constant |
| 9 | 822-828, 18 B: `fall >= 0` | `lda fall+1 / bmi` | the sign is bit 7 |
| 9 | 611-616, 15 B: `drift > 128` with both signs flipped | shared low byte, sign from the high byte | `drift` stays within -131..131 before the clamp |
| 10 | 1545-1556, 32 B: `pad * 8 + 64` on every pass | count 64 down to 0 | `pad` does not change in the loop |
| 10 | 1182, 3 B: `jmp` to the test at the top of `tile` | `cpy #8 / bne` at the bottom | the first pass always runs |
| 11 | 519, 3 B: `sta drift+1` | 2 B in zero page | 17 B of variables fit in the 22 B the build may use |
| 11 | 655, 3 B: `lda x` in `steer` | same | same |
| 12 | 1922-1934: `onPad` returns 0 or 1, the caller tests it | the carry of the compare goes straight to the branch | only used by one `if` |
| 12 | 1229-1241: `up` built as 0 or 1 in several steps | the carry, kept in bit 7 of `up` | only ever tested |
| 13 | 1178-1181, 7 B: `row += 1` | `iny` | flags and A are not needed afterwards |
| 13 | 868-870: `lives - 1` through A | `dec lives` | same |
| 14 | 321-322, 6 B: `jsr silence / jmp` to an `rts` | `bne silence` | a call right before a return |
| 14 | 396, 3 B: `bne` around a `jmp` | `beq` to the target | the target is within 127 B |
| 15 | 518, 2 B: `lda #$00` while A is 0 | nothing | `sta` leaves A alone |
| 15 | 675, 2 B: the same in `steer` | nothing | same |

## 3. Rewrite

`lander-size.asm` covers **all** own code, so the total is measured, not estimated.

| Source routine | `speed` | Hand | Note |
|---|---:|---:|---|
| drawMoon | 919 | 186 | |
| gauges | 598 | 108 | 85 + 23 for the reset |
| ridge | 477 | 155 | includes 44 for `column`, shared with the pad in `drawMoon` |
| fuelBar | 397 | 59 | 21 + 38 for the reset |
| flight, with ground and onPad | 459 | 42 | 8 + 17 + 17 |
| steer and descend | 385 | 115 | 13 + 24, and 78 for the shared `axis` |
| glyph | 237 | 30 | |
| tally | 213 | 56 | |
| explode | 204 | 48 | |
| touchdown, with chime | 213 | 67 | |
| launch and reveal | 224 | 49 | |
| tile | 118 | 42 | |
| intermission | 99 | 53 | |
| fly | 93 | 79 | |
| prepare | 74 | 68 | |
| showGameOver | 68 | 25 | |
| main, start, waitFrame | 98 | 45 | |
| nextNoise, silence, releaseContact, hide | 47 | 33 | |
| **Total** | **4,923** | **1,260** | and 8 B of new tables: factor 3.9 |

Zero page: `$02-$17`, the same 22 B. Other RAM: 13 variable bytes and 92 B of temporaries go; `surface` (320 B) moves to `$8208`.
Stack: 12 B at most instead of 10. The sprites at `$8000` keep the PRG file at 30 KB, so the saving is free memory, not a smaller file.

**Differences allowed, both marked in the file:** the soil of a column is drawn from the bottom up while the screen is off, and a red
speed arrow is stored red at once instead of cyan first. Register accesses keep their order and values.
x, y, drift and fall are work space while a landscape is drawn; `launch` always sets them before they are read.

**Speed, as a side effect (worst case, no interrupts or bad lines):** flight step 14,756 -> 2,558 cycles; new landscape about
1,100,000 -> 291,000 cycles, so 56 -> 15 frames with the screen off.

**Checks (`compare.sh`, own simulator):** single routines, single frames and whole games against the compiler's PRG. Compared: variables,
`surface`, colours, pixels and every `$D000-$DFFF` and `$8BF8` access in order. Long run: 376,570 checks, 0 differences; all
11 rows of `replay.md` as written (`results-long.txt`). All 14 planted errors are caught (`mutants.sh`, `results-mutants.txt`).
Not covered: no emulator, no KERNAL interrupts, and `$D011` is scripted. Someone else still has to verify it.

## 4. Ranking for the compiler

Causes grouped by the rule that removes them. Bytes are the rows of section 1, so an upper limit for this program.

| Rank | Rule | Bytes | What the compiler must know, in every program | Earliest layer | LR |
|---:|---|---:|---|---|---|
| 1 | **Split an array address into base + variable + constant.** Share the variable part; put the constant in the operand or in Y. Build the pointer in place. (1, 2) | 1,175 | which address parts are equal and unchanged between two uses, also across a call; the index range, so the sum does not wrap; that base and page are fixed | IL; operand form in code generation | part |
| 2 | **Pass arguments in registers, or not at all** when every call passes the same variable or constant. (3) | 466 | all call sites; what each callee reads, changes and leaves behind; interrupt code that shares it | analysis and IL; registers in code generation | part |
| 3 | **Choose shifts by width and count.** Seven or eight shifts become a byte move; a multiply in a loop becomes an add. (4) | 425 | which result bits are used; that the loop steps evenly | IL; byte moves in code generation | no |
| 4 | **Join equal work** (`size` only): one routine for near copies, one add for two. (5) | 326 | same steps except for addresses or constants; no read or interrupt in between | optimizer | yes |
| 5 | **Ranges decide width and sign.** (7, 9) | 318 | the smallest and largest value of each variable, also through tables, clamps and calls | analysis | part |
| 6 | **Work constants out while compiling**, also those made from pinned addresses. (6) | 202 | that both sides are fixed; data pinned in the source has its address before layout | analysis (pinned addresses and literals) | no |
| 7 | **Keep values in registers; know A, X, Y and flags; `inc`/`dec`.** (8, 13, 15) | 320 | what is live, and what each instruction and call changes | code generation | yes |
| 8 | **Loops tested at the bottom; short branches.** (10, 14) | 191 | that the first pass runs; final distances | IL; branch length after layout | part |
| 9 | **Most used variables in zero page.** (11) | 107 | use counts over the program; the free bytes of the profile | allocation | yes |
| 10 | **Conditions stay in flags until a 0 or 1 is needed.** (12) | 97 | all uses of the Boolean | IL and code generation | part |

Rank 5 stands above 6 and 7 although 7 has two bytes more, because ranks 1, 3 and 9 also need the ranges.
Rank 6 looks the cheapest to build: all 202 B come from literals and from sprites the source pins at `$8000`, so nothing has to wait for layout.
This is one program. Each rule still has to be measured in a program it was not learned from; "no" under LR marks where that evidence is missing.

# Check of the fourteen ladder units

Own simulator and a model of each source (`verify.c`), run by `verify.py [runs] [seed] [uniform]`; planted errors: `mutate.py`; shorter forms: `better.asm`.
Every version is compared with the source model, so an error shared by ours and the hand version would show. About 3.6 million passes.
319 single changes in the hand and better forms: 317 reported. The other two (`cpy #$a0` to `#$a1` in `clamp-signed`) give the same result at -96 and 160.

| Unit | Loop forms | Function forms |
|---|---|---|
| copy-text, fill-tile | correct | speed correct; **size only correct for an index inside the array** |
| the other twelve | correct | correct |

**Recount:** bytes and worst cycles agree with `table.md` in all 84 comparisons (our `size` build and every hand form). 11 typical means differ because my inputs differ.
Stack: hand forms add nothing, except 2 bytes in `range-test` function size; ours use 2, `two-digits` 4.
Not checked: our `speed` builds, our work-byte column, the division over causes.

**Assumptions**
1. Reversed stores in the size functions of `copy-text` and `fill-tile`. An index past the array may reach registers (F014 AR-8), and the order is visible there. Allowed only with a proof that the index is in range. The loops have it (at most 773 and 4,087).
2. Pointer built once in both forms of those functions: also needs the range, or a store could hit `$02/$03`. By reasoning, not tested.
3. Start values: `let` without a value is unpredictable (VAR-2). All hand forms are right for any start value. A compiler may not assume 0.
4. Registers for arguments, carry as Boolean, joined functions: allowed when all callers are known.

**Better versions** (all compared in the same way)

| Loop | Bytes | Typical / worst cycles | How |
|---|---|---|---|
| hit-test | 36 -> 34 (function 26 -> 22) | 36.0 / 43 -> 34.9 / 41 | `bcs + / adc #11 / + cmp #12`: no negation needed |
| range-test, size | 36 -> 34 | 41.4 / 48 -> 44.0 / 47 | carry is the answer on every path; one more work byte |
| cell-address, size | 37 -> 36 | 61 -> 57 | row*8 + column in Y, only row*32 in the pointer |
| move-enemies, size | 55 -> 54 | 180.7 / 217 -> 180.9 / 220 | Y counts, X keeps the record |
| two-digits, size | 29 | 56.2 / 79 -> 54.1 / 77 | `sec` once before the loop |
| fill-tile, speed | 54 -> 55 | 112 -> 108 | low address byte in Y, pointer low byte stays 0 |
| move-fraction | 40 -> 35 | 54.5 / 55 -> 48.0 / 49 | `drift` not stored; nobody reads it later |
| timer-state * | 42 -> 40 | 35.3 / 52 -> 35.4 / 48 | table for the next state; branch instead of `jmp` |
| joystick *, clamp-signed * | 46 -> 45, 50 -> 49 | unchanged | branch instead of `jmp` |

\* Only with `= 0` in the source; with unpredictable start values these three fail.

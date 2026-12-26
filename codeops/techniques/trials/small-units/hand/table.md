# Hand-written yardstick for the fourteen ladder units

Every hand form was compared with our `none`, `size` and `speed` builds (PAL, PRG, KERNAL, SID 6581): 3,137,244 runs, 0 differences.
Rebuild: `python3 compare.py`, `python3 compare.py --errors`, `python3 table.py`.

## How to read it

- **Bytes** include the tables a form needs. The loop row is `main` plus the function; the hand loop has the function joined in.
- **Cycles** of the function: first instruction through `rts`, without the call and without setting up arguments. Of the loop: one full pass.
- **Typical** is the mean over 5,999 ordinary inputs, **worst** the maximum seen in all runs, page crossings included, without bad lines, sprites or interrupts.
- **(=)** means that the hand version has no separate speed form; the size form is used for both goals.
- **x** is ours divided by the hand version. Work bytes are scratch storage, without the variables of the program itself.
- The size forms of `copy-text` and `fill-tile` store the same bytes to the same addresses **in descending order**. That is only the same for ordinary memory. Their speed forms keep the source order.
- Hand functions take arguments in registers and return a Boolean in the carry, so their callers differ from ours.

## Our output and the hand version

### Whole loop

| Unit | Goal | Our bytes | Our cycles typical / worst | Hand bytes | Hand cycles typical / worst | Bytes x | Typical x | Worst x | Work bytes ours zp+RAM | hand |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| cell-address | size | 189 | 275 / 275 | 37 | 61 / 61 | 5.1 | 4.5 | 4.5 | 2+14 | 2+0 |
| cell-address | speed | 162 | 247 / 247 | 62 | 43 / 43 | 2.6 | 5.7 | 5.7 | 8+6 | 2+0 |
| clamp-signed | size | 158 | 186.6 / 196 | 50 | 63 / 65 | 3.2 | 3.0 | 3.0 | 2+6 | 0+0 |
| clamp-signed | speed (=) | 158 | 186.6 / 196 | 50 | 63 / 65 | 3.2 | 3.0 | 3.0 | 2+6 | 0+0 |
| copy-text | size | 191 | 1041 / 1041 | 48 | 175 / 177 | 4.0 | 5.9 | 5.9 | 2+12 | 2+0 |
| copy-text | speed | 172 | 918 / 918 | 75 | 129 / 131 | 2.3 | 7.1 | 7.0 | 4+9 | 2+0 |
| fill-tile | size | 173 | 855 / 855 | 36 | 137 / 137 | 4.8 | 6.2 | 6.2 | 2+14 | 2+0 |
| fill-tile | speed | 151 | 742 / 742 | 54 | 112 / 112 | 2.8 | 6.6 | 6.6 | 7+8 | 2+0 |
| fixed-offsets | size | 216 | 337 / 337 | 32 | 46 / 46 | 6.8 | 7.3 | 7.3 | 4+4 | 0+0 |
| fixed-offsets | speed (=) | 216 | 337 / 337 | 32 | 46 / 46 | 6.8 | 7.3 | 7.3 | 4+4 | 0+0 |
| hit-test | size | 165 | 172.6 / 205 | 36 | 36 / 43 | 4.6 | 4.8 | 4.8 | 0+10 | 0+0 |
| hit-test | speed (=) | 165 | 172.6 / 205 | 36 | 36 / 43 | 4.6 | 4.8 | 4.8 | 0+10 | 0+0 |
| joystick | size | 90 | 96.8 / 123 | 46 | 59 / 65 | 2.0 | 1.6 | 1.9 | 2+0 | 0+0 |
| joystick | speed (=) | 90 | 96.8 / 123 | 46 | 59 / 65 | 2.0 | 1.6 | 1.9 | 2+0 | 0+0 |
| move-enemies | size | 301 | 733.8 / 772 | 55 | 192.9 / 217 | 5.5 | 3.8 | 3.6 | 8+6 | 1+0 |
| move-enemies | speed | 301 | 733.8 / 772 | 109 | 127.9 / 150 | 2.8 | 5.7 | 5.1 | 8+6 | 1+0 |
| move-fraction | size | 116 | 189 / 189 | 40 | 54.5 / 55 | 2.9 | 3.5 | 3.4 | 2+2 | 0+0 |
| move-fraction | speed (=) | 116 | 189 / 189 | 40 | 54.5 / 55 | 2.9 | 3.5 | 3.4 | 2+2 | 0+0 |
| range-test | size | 158 | 184.7 / 220 | 36 | 41.4 / 48 | 4.4 | 4.5 | 4.6 | 4+6 | 1+0 |
| range-test | speed (=) | 158 | 184.7 / 220 | 36 | 41.4 / 48 | 4.4 | 4.5 | 4.6 | 4+6 | 1+0 |
| sound | size | 125 | 181 / 181 | 48 | 69 / 69 | 2.6 | 2.6 | 2.6 | 0+8 | 0+0 |
| sound | speed (=) | 108 | 165 / 165 | 48 | 69 / 69 | 2.2 | 2.4 | 2.4 | 3+4 | 0+0 |
| table-lookup | size | 150 | 226 / 226 | 33 | 74.8 / 99 | 4.5 | 3.0 | 2.3 | 4+7 | 0+0 |
| table-lookup | speed | 172 | 249 / 249 | 37 | 44 / 44 | 4.6 | 5.7 | 5.7 | 2+9 | 0+0 |
| timer-state | size | 101 | 81.3 / 91 | 42 | 35.6 / 52 | 2.4 | 2.3 | 1.8 | 2+1 | 0+0 |
| timer-state | speed (=) | 101 | 81.3 / 91 | 42 | 35.6 / 52 | 2.4 | 2.3 | 1.8 | 2+1 | 0+0 |
| two-digits | size | 137 | 623.4 / 647 | 29 | 56.1 / 79 | 4.7 | 11.1 | 8.2 | 3+5 | 0+0 |
| two-digits | speed | 121 | 622.4 / 646 | 154 | 35 / 35 | 0.8 | 17.8 | 18.5 | 5+2 | 0+0 |
| **all** | size | 2270 | 5183.1 / 5358 | 568 | 1101 / 1213 | 4.0 | 4.7 | 4.4 | | |
| **all** | speed | 2191 | 4925.1 / 5100 | 821 | 895.2 / 958 | 2.7 | 5.5 | 5.3 | | |

### Function alone

| Unit | Goal | Our bytes | Our cycles typical / worst | Hand bytes | Hand cycles typical / worst | Bytes x | Typical x | Worst x | Work bytes ours zp+RAM | hand |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| cell-address | size | 128 | 198 / 198 | 39 | 77 / 77 | 3.3 | 2.6 | 2.6 | 2+9 | 3+0 |
| cell-address | speed | 125 | 195 / 195 | 111 | 38 / 82 | 1.1 | 5.1 | 2.4 | 5+6 | 3+0 |
| clamp-signed | size | 98 | 101.7 / 115 | 25 | 36.5 / 38 | 3.9 | 2.8 | 3.0 | 0+4 | 0+0 |
| clamp-signed | speed (=) | 98 | 101.7 / 115 | 25 | 36.5 / 38 | 3.9 | 2.8 | 3.0 | 0+4 | 0+0 |
| copy-text | size | 87 | 902 / 902 | 28 | 154 / 154 | 3.1 | 5.9 | 5.9 | 2+7 | 2+0 |
| copy-text | speed | 75 | 783 / 783 | 55 | 108 / 108 | 1.4 | 7.2 | 7.2 | 3+5 | 2+0 |
| fill-tile | size | 111 | 776 / 776 | 26 | 130 / 130 | 4.3 | 6.0 | 6.0 | 2+9 | 2+0 |
| fill-tile | speed | 99 | 670 / 670 | 44 | 105 / 105 | 2.2 | 6.4 | 6.4 | 4+6 | 2+0 |
| fixed-offsets | size | 189 | 299 / 299 | 33 | 65 / 65 | 5.7 | 4.6 | 4.6 | 3+4 | 2+0 |
| fixed-offsets | speed (=) | 189 | 299 / 299 | 33 | 65 / 65 | 5.7 | 4.6 | 4.6 | 3+4 | 2+0 |
| hit-test | size | 100 | 104.4 / 133 | 26 | 21.5 / 36 | 3.8 | 4.8 | 3.7 | 0+7 | 2+0 |
| hit-test | speed (=) | 100 | 104.4 / 133 | 26 | 21.5 / 36 | 3.8 | 4.8 | 3.7 | 0+7 | 2+0 |
| joystick | size | 53 | 48.9 / 71 | 28 | 38.9 / 48 | 1.9 | 1.3 | 1.5 | 1+0 | 0+0 |
| joystick | speed (=) | 53 | 48.9 / 71 | 28 | 38.9 / 48 | 1.9 | 1.3 | 1.5 | 1+0 | 0+0 |
| move-enemies | size | 59 | 379.3 / 436 | 21 | 139.2 / 175 | 2.8 | 2.7 | 2.5 | 4+0 | 0+0 |
| move-enemies | speed | 59 | 379.3 / 436 | 79 | 81.2 / 114 | 0.7 | 4.7 | 3.8 | 4+0 | 0+0 |
| move-fraction | size | 77 | 136 / 136 | 18 | 32 / 32 | 4.3 | 4.2 | 4.2 | 0+2 | 0+0 |
| move-fraction | speed (=) | 77 | 136 / 136 | 18 | 32 / 32 | 4.3 | 4.2 | 4.2 | 0+2 | 0+0 |
| range-test | size | 93 | 119.2 / 147 | 35 | 86.3 / 103 | 2.7 | 1.4 | 1.4 | 1+6 | 5+0 |
| range-test | speed | 93 | 119.2 / 147 | 46 | 64.8 / 76 | 2.0 | 1.8 | 1.9 | 1+6 | 6+0 |
| sound | size | 37 | 52 / 52 | 26 | 38 / 38 | 1.4 | 1.4 | 1.4 | 0+3 | 0+0 |
| sound | speed (=) | 35 | 50 / 50 | 26 | 38 / 38 | 1.3 | 1.3 | 1.3 | 1+2 | 0+0 |
| table-lookup | size | 125 | 190 / 190 | 23 | 65.5 / 90 | 5.4 | 2.9 | 2.1 | 3+7 | 0+0 |
| table-lookup | speed | 139 | 208 / 208 | 27 | 35 / 35 | 5.1 | 5.9 | 5.9 | 2+8 | 0+0 |
| timer-state | size | 65 | 30.1 / 40 | 25 | 17.3 / 34 | 2.6 | 1.7 | 1.2 | 0+0 | 0+0 |
| timer-state | speed (=) | 65 | 30.1 / 40 | 25 | 17.3 / 34 | 2.6 | 1.7 | 1.2 | 0+0 | 0+0 |
| two-digits | size | 96 | 580.7 / 656 | 17 | 57.2 / 201 | 5.6 | 10.1 | 3.3 | 3+3 | 0+0 |
| two-digits | speed | 94 | 592.7 / 668 | 93 | 43.9 / 46 | 1.0 | 13.5 | 14.5 | 4+2 | 0+0 |
| **all** | size | 1318 | 3917.4 / 4151 | 370 | 958.5 / 1221 | 3.6 | 4.1 | 3.4 | | |
| **all** | speed | 1301 | 3717.4 / 3951 | 636 | 725.1 / 857 | 2.0 | 5.1 | 4.6 | | |

## Causes, over all units

Whole loop, `size` build against the hand size form: 1702 bytes. Every instruction got one cause by hand; per unit the causes add up exactly to its difference (`causes.py` checks this). The split between neighbours such as "multiply/shift", "16 bits" and "stored and reloaded" is a judgement.

| # | Cause | Units | Bytes | Example |
| ---: | --- | ---: | ---: | --- |
| 1 | stored and reloaded | 14 | 401 | hit-test: `sta dx` / `lda dx` directly after each other |
| 2 | call of a function used once (new) | 14 | 58 | all: `jsr` and `rts` around the only call |
| 3 | argument traffic | 12 | 184 | hit-test: a, b, c and the constant 90 are copied to four parameter bytes |
| 4 | jumps | 10 | 29 | timer-state: three `jmp`s to one shared `rts` |
| 5 | value nobody uses (new) | 9 | 39 | joystick: b and c are read and then stored, never used |
| 6 | not in zero page | 9 | 36 | joystick: shipX and shots at absolute addresses |
| 7 | 16 bits where 8 suffice | 8 | 119 | range-test: `word(edge) * 8` in 16 bits, although edge is at most 31 |
| 8 | multiply/shift by constant | 7 | 174 | move-fraction: `x >> 7` as seven word shifts; one `rol` does it |
| 9 | code after an endless loop (new) | 7 | 21 | two-digits: `jmp` to the exit after `while (true)` |
| 10 | pointer where an index would do (new) | 6 | 113 | table-lookup: pointer built in zero page for a 40-byte array; `line,x` does it |
| 11 | equal work twice | 6 | 90 | two-digits: `/ 10` and `% 10` divide twice |
| 12 | constant at run time | 6 | 60 | clamp-signed: `-96` is calculated as `$9f + 1` with `adc`, twice |
| 13 | known register or flag | 6 | 9 | move-enemies: `ldy #0` while Y is already 0 |
| 14 | address calculated again | 5 | 240 | move-enemies: `enemies[a & 3]` worked out twice in full, 95 bytes the second time |
| 15 | Boolean and comparison | 5 | 22 | range-test: 0 or 1 is made in A, returned and tested again |
| 16 | plus/minus one | 4 | 10 | joystick: `shots += 1` as `lda clc adc sta` |
| 17 | loop form | 3 | 15 | copy-text: test at the top and a `jmp` at the bottom |
| 18 | constant index not worked out | 1 | 51 | fixed-offsets: `+ 1`, `+ 3`, `+ 4` are added at run time in 16 bits |
| 19 | signed comparison | 1 | 27 | clamp-signed: two signed word comparisons with `eor #$80` |
| 20 | table where code is shorter (new) | 1 | 4 | table-lookup: 3 + 8 bytes with BIT; 7 bytes of rotating make the same bit |

### Bytes per unit

| Cause | cell-address | clamp-signed | copy-text | fill-tile | fixed-offsets | hit-test | joystick | move-enemies | move-fraction | range-test | sound | table-lookup | timer-state | two-digits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stored and reloaded | 43 | 14 | 41 | 57 | 13 | 42 | 23 | 35 | 8 | 14 | 35 | 29 | 13 | 34 |
| call of a function used once (new) | 4 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 |
| argument traffic | 24 | 15 | 12 | 29 | 4 | 31 | 4 | 4 |  | 21 | 27 | 5 |  | 8 |
| jumps | 1 |  | 1 | 1 | 1 | 7 |  |  |  | 6 | 1 | 1 | 9 | 1 |
| value nobody uses (new) |  | 4 | 6 |  | 4 |  | 4 |  | 4 |  | 3 | 4 | 4 | 6 |
| not in zero page | 4 | 5 | 2 | 4 |  |  | 4 | 3 | 6 | 3 |  |  | 5 |  |
| 16 bits where 8 suffice | 23 | 1 | 11 | 3 | 14 |  |  | 17 | 0 | 36 |  | 14 |  |  |
| multiply/shift by constant | 29 |  | 28 |  |  |  |  | 29 | 54 | 2 | 4 |  |  | 28 |
| code after an endless loop (new) | 3 |  | 3 | 3 |  | 3 |  |  |  | 3 | 3 |  |  | 3 |
| pointer where an index would do (new) | 19 |  | 2 | 2 | 37 |  |  | 40 |  |  |  | 13 |  |  |
| equal work twice |  | 18 |  |  |  | 9 |  | 7 |  | 24 |  |  | 20 | 12 |
| constant at run time | 1 | 20 | 1 | 1 |  | 25 |  |  |  |  |  |  |  | 12 |
| known register or flag | 1 |  | 1 |  |  | 1 |  | 3 |  | 1 |  | 2 |  |  |
| address calculated again |  |  | 24 | 26 | 56 |  |  | 93 |  |  |  | 41 |  |  |
| Boolean and comparison |  |  |  |  |  | 6 | 1 | 6 |  | 7 |  |  | 2 |  |
| plus/minus one |  |  | 2 | 2 |  |  | 4 |  |  |  |  |  | 2 |  |
| loop form |  |  | 5 | 5 |  |  |  | 5 |  |  |  |  |  |  |
| constant index not worked out |  |  |  |  | 51 |  |  |  |  |  |  |  |  |  |
| signed comparison |  | 27 |  |  |  |  |  |  |  |  |  |  |  |  |
| table where code is shorter (new) |  |  |  |  |  |  |  |  |  |  |  | 4 |  |  |
| **sum** | 152 | 108 | 143 | 137 | 184 | 129 | 44 | 246 | 76 | 122 | 77 | 117 | 59 | 108 |

## Top five by number of units

1. **Stored and reloaded** (14 units, 401 bytes).
   Safe when: the value is a local or a temporary whose address is never taken, and nothing between the store and the
   last use changes it or needs its register. A program variable must still be stored once; only the reload goes.
   In the source: `let dx: byte = ax - bx;` is only read by name, never through an address. Where each value is used is
   visible in the statements. Which register is free is not; that belongs to instruction choice.
2. **Call of a function used once** (14 units, 58 bytes, and it opens the way to 3).
   Safe when: there is exactly one call, the function is not recursive, its address is not taken, and no interrupt
   routine uses it. In the source: one call expression names it, for example `control(a);` in `joystick`.
3. **Argument traffic** (12 units, 184 bytes).
   Safe when: neither the argument nor the parameter is changed while the parameter is still needed; then both names are
   one value. In the source: `touches(a, b, c, 90)`: no parameter is ever assigned, a, b and c are not assigned after
   their declaration, and 90 is a constant, so it can go into the comparison itself.
4. **Jumps** (10 units, 29 bytes). Two different facts.
   21 bytes, in three units: an arm of an `if` is the last thing in the function, or both arms store to the same address.
   This is visible in the source: `timer-state` (function ends after each arm), `hit-test` (both arms `poke($D020, ..)`).
   8 bytes, one in each of eight units: a branch instead of `jmp`, because a flag is known. Only sometimes visible in the
   source (`line[..] | BIT[..]` is never 0); the distance is only known after layout.
5. **Value nobody uses** (9 units, 39 bytes; "not in zero page" also has 9 units, with 36 bytes).
   Safe when: the variable is never read after the assignment. The `peek` itself must stay, because it is a hardware
   access; only the store goes. In the source: `let b: byte = peek($C001);` and no other mention of `b`.

### What the ranking hides

- The order by units favours what the ladder has by design. Every unit is one function called once, and every `main`
  reads three inputs whether it needs them or not. Causes 2 and 5 are therefore probably over-represented here.
- By bytes the order is: stored and reloaded 401, address calculated again 240, argument traffic 184,
  multiply/shift by constant 174, 16 bits where 8 suffice 119, pointer where an index would do 113.
- The largest cause outside the top five, "address calculated again", is visible in the source as the same index
  expression twice (`enemies[a & 3]`, `line[x >> 3]`) or as a loop counter in an index (`screen[at + i]`). It is safe when
  nothing in between assigns the variables in that expression.
- "16 bits where 8 suffice" follows from ranges in the source: `c & 31` is at most 31, so times 8 it fits in a byte.

# Next unit: shifts by a constant that keep only the bytes needed (paper, nothing built)

**The gap, counted by hand from the final listings.** A word shifted by a constant is copied to a home and shifted there, both bytes, one bit at a time. The lander has 20 such places, the same in `size` and `speed`; `m1` has 1, ten of the 14 units have 13. Slither, Boing Ball and Ledge Room have none.

| Shape | Lander places | Bytes now → then | Example |
| --- | --- | --- | --- |
| a whole byte moves, or one step the other way is enough | 3 | 195 → 37 | `word(b) << 8` 70 B, 125 cycles → 10 B, 13; `byte(y >> 7)` 57 B, 104 → 8 B, 12 |
| byte in, shifted right | 2 | 70 → 14 | `BIT[noise >> 5]`: the high byte is always 0 |
| byte in, shifted left by 3 | 6 | 163 → 115 | `word(pad) * 8`: each half on its own in A |
| word in, shifted left by 3 | 5 | 150 → 109 | `cell << 3`: one byte in A, one in its home |
| 1 or 2 steps on a value already in its home | 4 | the same | stays as it is |

Together about 300 of the lander's 3,811 bytes; `m1` about 10. `shifts.md` said about 150: it counted the shift instructions only, without the loads and stores around them.

**The rule, in the earliest layer that knows the fact**
1. The analysis notes two facts per shift, `* 2^n`, unsigned `/ 2^n` and scaled index: which result bytes are read (a conversion to `byte` reads one), and whether the input is a widened byte (high byte 0). Without a fact, both bytes count.
2. One shared routine replaces the loop in `lowerFixedShift` (shifts, `* 2^n`, `/ 2^n`) and the copy of it in `lowerAggregateIndex`. It writes the cheapest form for the bytes that are read: move a byte (`n >= 8`); one or two steps the other way (`n` = 7, 6; `n` = 5 only for one byte); byte input in two halves in A (`n >= 3`); otherwise one byte in A.
3. A form is taken only when neither bytes nor cycles get worse than today's, with the home counted as zero page. So it needs no extra candidate and hardly any build time. `none` stays byte for byte the same.

**What has to be proved:** the input is read as often and in the same order when it is volatile; signed right shifts fill with the sign; a half-shifted home stays private; A and the carry are free; counts 0 and 16 or more keep their meaning. No X or Y, so the NMI domain changes nothing.

**Patches, each measured and reviewed on its own**
1. `12-shifts`: facts, routine, tests. At most 300 new source lines net; above that I stop and report.
2. `13-later-blocks`: the 26 lines. A home that another block sets before it reads it no longer counts as needed there. Known: 33 of 946 recorded builds differ, 19 shorter by 209 B, none longer; Boing Ball `size` 4 B and 5 cycles per pass. Measured again on top of 12, because 12 frees homes.
3. MC-4826 (loop values kept across block borders, 6 to 15 B per program): on top of 13 I first count what is left. Only a rule that gains in two games gets built; otherwise it goes to the loop counter in X or Y (A-62), which needs the same proof.

**Tests:** every count 0 to 16, left, unsigned and signed right, one or both bytes read, all 65,536 words against the definition on the 6502 model; one volatile input, one handler. Planted faults: 0 instead of the sign, one step too many, high byte first, carry not cleared, a byte left out that is read.

**Done when** no recorded build, unit or game is worse by the rule of its mode, the lander loses at least 250 B, `m1` and the units also gain, and the replays equal `none`. The program kept back is measured by someone else.
**Not in it:** shift tables, counts only known at run time, an index whose range keeps the high byte 0 (`m1`, `enemies[i]`; A-61).
**Risk:** the second game gains only 10 B, so the general value rests on the units and test programs. Of 1,007 recorded test sources 101 write such a shift, mostly on one byte, where today's code is good already; scaled indexes come on top. If patch 12 gains nothing outside the lander, `m1` and the units, I say so before `13` starts.
**Time:** the runs decide, not the writing: host part about 2 hours, emulator part about 2 (108 files, 67 seconds each on average last time), for the final version once.

# Shifts: preparation on paper (nothing built)

**What we do now.** A constant shift of a word copies both bytes to a temporary home and shifts there, one bit at a time: 6 bytes and 12 cycles per bit in ordinary RAM. `lowerFixedShift`, the constant multiply and the scaling of an index each write that loop out themselves.

| Where | Runs of shifts | Lengths | Bytes now | With the rule, about |
| --- | --- | --- | --- | --- |
| lander `speed` / `size` | 20 / 21 | mostly 3; also 2, 5, 7, 8 | 418 / 450 | 275 / 301 |
| 14 units, `size` | 13 | 3 (6 times), 1 (4 times), 2, 4, 7 | 208 | 159 |
| `m1` `speed` | 1 | 2 | 12 | 11 |

Shapes: `cell << 3` and `i * 8`, `i * 40`; `byte(y >> 7)` for a fixed-point position (lander, `move-fraction`: 57 B, by hand 8: `lda y / asl / lda y+1 / rol`); `word(remaining) << 8` for a SID frequency (lander: 68 B, by hand 10).

**One rule, in one shared routine for those three places.** For a word and a constant count `n`, take the cheapest by the mode, counting only result bytes that are read:
1. `n >= 8`: move a whole byte, fill the other with 0 (or the sign), and shift the one that is left `n - 8` times in A.
2. `n` = 5, 6 or 7: shift the other way `8 - n` times, then take the bytes one place further.
3. Otherwise: keep one byte in A and the other in its home: `asl` + `rol home` to the left, `lsr` or `ror` in A for the byte a right shift ends with. Three bits cost 12 B and 24 cycles instead of 18 and 36.
4. A table only in `speed`, inside a loop and with a byte as input: two tables are 512 B. I would leave it out at first; no run above needs it.
**What has to be proved**
- The count is constant, and which result bytes are read. `byte(x >> 7)` needs one; the analysis knows that, the machine code has to guess.
- Signed to the right: every step starts from the sign (`cmp #$80`, then `ror`), and a moved byte is filled with the sign, not with 0.
- The input is read once per byte and in the same order when it is volatile. Shifting the other way may not swap low and high there.
- The byte in the home is private while it holds a half-shifted value: no handler and no call in between.
- A and the carry are free, or are saved at a counted cost. The register choice gives the answer for A, so this step comes after it.
- `n = 0` and `n >= 16` stay as they are now. Decimal mode does not touch shifts.
- Test: every count 0 to 16, left, unsigned and signed right, all 65,536 words, against the definition. Faults to plant: zero instead of sign, one step too many, high byte first, carry not cleared.

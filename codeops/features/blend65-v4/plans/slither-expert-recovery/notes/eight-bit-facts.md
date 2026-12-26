# What the IL needs to know before it can compute in 8 bits

Measured on the program that code generation receives after patch 2 (`narrow.mjs`), 16-bit operations only.

| Program | 16-bit operations | only low byte read | operands and result below 256 | byte operands, larger result | one byte operand, one full word | two full words |
|---|---:|---:|---:|---:|---:|---:|
| Lunar lander | 102 | 1 | 5 | 23 | 60 | 13 |
| Slither | 23 | 0 | 0 | 0 | 11 | 12 |
| M1 | 22 | 0 | 0 | 0 | 18 | 4 |
| Ledge Room | 23 | 0 | 0 | 2 | 16 | 5 |
| Boing Ball | 6 | 0 | 0 | 0 | 5 | 1 |

"Byte operand" counts constants below 256 too. The columns use types, constants and masks only; no range of a variable is known yet.

So narrowing by type alone reaches 6 of the 102 operations in the lander. The rest needs these facts, most useful first:

1. **The highest value a word variable can hold.** This decides the largest group (110 of 176). It comes from every store to the variable: a widened byte, a mask, a shift such as `x >> 9`, a loop bound. For a variable of the function itself, only stores in that function count, unless its address is taken; rule 2 uses the same limit in `repeatedValues`. For a module variable a call, an interrupt or a raw write can change it too, and nothing in the simplification follows that today.
2. **The highest value at one place**, after a comparison such as `if (i < 40)`. `guardedOrdinalBounds`, `fixedLoopValueBounds` and `ordinalBoundResolver` know parts of this today, each for its own user and mostly for indexes. One table per function (value, place, lowest, highest) would serve all of them.
3. **That a result needs exactly nine bits.** A sum of two bytes is a byte plus the carry; a difference is a byte plus a borrow. 25 operations have byte operands and a larger result. The sums can then stay `ADC` with the carry as high byte. The products need the range of the operand (`row * 40` with `row < 25`).
4. **Which bits anyone reads.** If only the low byte is read, `+ - * & | ^ <<` need only the low bytes of their operands; `>>`, `/`, `%` and comparisons do not qualify. This is one backward pass over the readers. It is rare here (1 case), but it is the only fact that also helps when the operands are full words.
5. **Zero or sign extension, as part of the value.** A widened `sbyte` has a high byte of `$00` or `$FF`. A comparison of two such values may be done in 8 bits only when both were widened the same way. `ordering` on the comparison and `conversion` on the operand hold this already.

Two limits to keep. An index is a 16-bit sum by language rule (`list[i + 10]` with `i = 255` is element 265), so narrowing an index needs fact 1 or 2, never the type of `i`. And with run-time checks on, the check must see the full index.

Where it belongs: a separate step after the simplification of patch 2, because equal values and split indexes leave fewer sums to look at. It replaces `word` operations by `byte` operations plus one widening, so code generation needs no new form.

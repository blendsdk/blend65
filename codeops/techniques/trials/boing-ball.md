# Hand optimization of a frame-loop program: every step explained

> **Verified by someone else, 2026-12-24.** The lead reran the original and steps 02, 05, 06, 07, 11, 22, 30 and 32
> in a separate harness with its own raster model: 18,900 frames from one random start and 600 from a second. Every
> write to `$D000-$DFFF` and the sprite pointers matched in order and value, frame by frame; pointers were compared by
> the sprite data they select. Worst-case cycles per frame matched the author's numbers. No version has run in VICE.
> "How often" is the author's estimate.

Start: `original.asm`, 774 bytes of application code (`$0953`–`$0C58`), worst frame 473 cycles.
The steps build on each other, so every number is "with all earlier steps already done". Steps 01–22 are the
size line. Steps 30–32 are the speed line; they start from what steps 01–21 taught.

How to read the numbers:

- **Bytes** = code + tables, from `main` to the end of the last function. Tables are named separately.
- **Cycles** = worst case over all states, from the poll that sees raster line 251 to the next poll. No interrupts,
  no VIC stalls (line 251 has no bad line, and no sprite of this program is fetched there).
- **Zero page** = `$57`–`$60`, inside the compiler's allowed range `$02`–`$8F`. These are BASIC scratch bytes.

---

## 01 – readable copy (0 bytes)

Same bytes as the original, with short labels. Every later step is compared with this one.

## 02 – compute start-up values at compile time

- **General problem**: straight-line code before a loop calculates with variables whose values are all known.
- **Before / after**

  ```
  lda x / clc / adc #$18 / sta xr      |  lda #124
  lda x+1 / adc #0 / sta xr+1          |  sta $d002
  lda xr / sta $d002                   |
  lda xr+1 / beq skip / ora #$0a ...   |  lda #0 / sta $d010
  lda base / clc / adc msb             |  lda #$80 / clc / adc msb
  ```
- **Bytes, cycles, memory**: 774 → 659 (−115). Worst frame 473 → 471. RAM −1 (`base` never changes, so it is a constant).
- **Aims at**: both; mostly size.
- **Why correct**: nothing can change these variables between their initial value and their use. All hardware writes stay, in order, with the same value.
- **Compiler must know**: constant propagation through words, `lo`, `hi`, branches and link-time constants (`&data / 64`). A `let` that is never written again is a constant. Wrong if an interrupt handler or a `poke` to a computed address can write the variable.
- **How often**: often. Every game sets up its first frame this way.
- **Kind**: whole function. **Depends on**: nothing. Step 07 later replaces most of this start-up code by calls.

## 03 – use the value you already have

- **General problem**: a result is stored in a temporary and loaded again at once, or the same sum is calculated twice.
- **Before / after**

  ```
  sta temp / lda temp / sta msb        |  (nothing: A already has it)
  lda y / sta $d001 / lda y / sta $d003|  lda y / sta $d001 / sta $d003
  lda y / clc / adc #21 / sta $d005    |  clc / adc #21 / sta $d005
  lda y / clc / adc #21 / sta $d007    |  sta $d007
  ```
- **Bytes, cycles, memory**: 659 → 590 (−69). Worst 471 → 388. RAM −1.
- **Aims at**: both.
- **Why correct**: `sta` does not change A. A `poke` to a fixed VIC address does not change `y`.
- **Compiler must know**: which value each register holds after every instruction, and that a store to `$D001` or `$07F8` cannot overlap an ordinary variable. Wrong after a call, a label that is reached from elsewhere with other contents, or a store through an unknown address.
- **How often**: often, in every routine.
- **Kind**: local peephole plus common subexpressions. **Depends on**: nothing.

## 04 – keep constants and small values in X and Y

- **General problem**: the same immediate is loaded again and again, everything goes through A, and consecutive values are calculated with `adc #1`.
- **Before / after**

  ```
  lda #0 / sta $d017 / lda #0 / sta $d01d |  lda #0 / sta $d017 / sta $d01d
  lda #1 / sta $d025 / lda #2 / sta $d027 |  ldx #1 / stx $d025 / inx / stx $d027
  lda p / clc / adc #1 / sta $07f9        |  inx / stx $07f9
  lda tick / clc / adc #1 / sta tick      |  inc tick
  clc / adc #$80                          |  ora #$80
  ```
- **Bytes, cycles, memory**: 590 → 483 (−107). Worst 388 → 337.
- **Aims at**: both.
- **Why correct**: X and Y were free. `ora` equals `add` when the bits do not overlap (0–12 and `$80`).
- **Compiler must know**: register contents across several stores, that a new constant is the old one ±1, and which bits of a value can be set. `inc` may replace load/add/store only for ordinary memory, never for hardware registers (it writes twice).
- **How often**: often. Hardware set-up is a list of constants.
- **Kind**: register allocation. **Depends on**: 03.

## 05 – straighten the branches and join equal ends

- **General problem**: `if/else` arms are placed far away, so short branches become "branch over a jump", and two arms end with the same code.
- **Before / after**

  ```
  lda right / beq L / jmp far          |  lda right / beq goleft
  L: ... else part ...                 |  ... then part ... / bne xdone
  far: ... then part ... / jmp back    |  goleft: ... else part ...

  lda y / clc / adc #2 / sta y / jmp   |  lda y / ldx down / beq up / clc / adc #4
  lda y / sec / sbc #2 / sta y         |  up: sec / sbc #2 / sta y
  ```
- **Bytes, cycles, memory**: 483 → 412 (−71). Worst 337 → 320.
- **Aims at**: size, a little speed.
- **Why correct**: only the order of blocks changes. `bne xdone` is always taken because the high byte was just raised to 1.
- **Compiler must know**: block placement that minimizes jumps, known flags after an instruction (branch instead of `jmp`), and merging of identical block ends. An "always taken" branch needs a proof.
- **How often**: often.
- **Kind**: whole function (block layout). **Depends on**: helps after 03 and 04, because short blocks fit in branch range.

## 06 – variables in zero page

- **General problem**: small variables used every frame live in ordinary RAM.
- **Before / after**: `lda $2437` (3 bytes, 4 cycles) | `lda $5b` (2 bytes, 3 cycles)
- **Bytes, cycles, memory**: 412 → 365 (−47). Worst 320 → 287. Zero page +10, RAM −11.
- **Aims at**: both.
- **Why correct**: nothing else uses these bytes: the BASIC ROM is switched off and the KERNAL does not touch `$57`–`$60`.
- **Compiler must know**: use counts, weighted by loops, and the free zero-page range. This build used none, although the profile offers 142 bytes. See the warning about `$73`–`$8A` at the end.
- **How often**: often.
- **Kind**: register/storage allocation. **Depends on**: do it after 02 and 03, or bytes are spent on temporaries that disappear.

## 07 – one copy of a repeated block

- **General problem**: set-up and loop contain the same block, but in a different order, so the loop cannot simply be entered in the middle.
- **Before / after**

  ```
  set-up: colours, position, pointers  |  jsr colours / jsr position / jsr pointers
  loop:   colours, pointers, position  |  jsr colours / jsr pointers / jsr position
  ```
- **Bytes, cycles, memory**: 365 → 322 (−43). Worst 287 → **323 (+36)**. Stack +2.
- **Aims at**: size. It costs speed.
- **Why correct**: the blocks read only variables, and the variables hold the start values at that point.
- **Compiler must know**: that two blocks are equal *before* step 02 makes one of them constant. This is the important lesson: folding (−115) and sharing (−158 for the same code) compete. Compare both, do not fold first and look later.
- **How often**: often (initial draw against update).
- **Kind**: whole program (outlining). **Depends on**: competes with 02.

## 08 – one counter instead of counter plus flag

- **General problem**: a counter wraps at a power of two and flips a boolean when it wraps.
- **Before / after**

  ```
  inx / cpx #4 / bcc ok / ldx #0       |  ldx phase / lda right / beq l
  lda swapped / eor #1 / sta swapped   |  inx / inx
  dex / bpl ok / ldx #3 / ...          |  l: dex / stx phase
  use: lda swapped / beq               |  use: lda phase / and #4
  ```
- **Bytes, cycles, memory**: 322 → 301 (−21). Worst 323 → 312. Zero page −1.
- **Aims at**: both.
- **Why correct**: `frame + 4 * swapped` counts modulo 8 in both directions. The unused upper bits do no harm, because 256 is a multiple of 8.
- **Compiler must know**: that `swapped` changes exactly when `frame` wraps, in every branch, and nowhere else. Wrong if either variable is written anywhere else.
- **How often**: sometimes (animation frame plus mirror flag, blink counters).
- **Kind**: data layout. **Depends on**: 05.

The step also turns the test `tick >= 2` into `eor #1` (two states), and the two colours into `eor #3` (1 ↔ 2).

## 09 – store a variable in units of its step

- **General problem**: a 16-bit variable only takes few values, because it always moves by a fixed step between fixed limits.
- **Before / after**

  ```
  lda x / clc / adc #2 / sta x         |  ldx h / inx / stx h     (h = x / 2)
  bcc ok / inc x+1                     |
  lda x / cmp #<296 / lda x+1 / sbc #1 |  cpx #148
  high byte: lda x+1 / beq             |  lda h / asl / bcc       (carry = high byte)
  ```
- **Bytes, cycles, memory**: 301 → 272 (−29). Worst 312 → 295. Zero page −1.
- **Aims at**: both.
- **Why correct**: x starts at 100, moves by 2, stays in 24–296. So x is always even and x/2 is 12–148.
- **Compiler must know**: the exact range *and* the common step (stride) of a loop variable. The range needs the reasoning "the limit test turns the direction before the next move". Wrong if any other code writes x, or if the variable's address is taken.
- **How often**: often. Sprite x is the most common 16-bit variable in C64 games, and it often moves by a fixed speed.
- **Kind**: data layout. **Depends on**: nothing, but carry use needs 11 and 17.

## 10 – direction as a signed step

- **General problem**: a boolean chooses between adding and subtracting the same amount.
- **Before / after**

  ```
  lda down / beq up / +2 ... else -2   |  lda y / clc / adc dy / sta y
  lda #0 / sta right ... lda #1 / sta  |  lda dy / eor #$fc / sta dy
  ```
- **Bytes, cycles, memory**: 272 → 251 (−21). Worst 295 → 276.
- **Aims at**: both.
- **Why correct**: `right` is only used to choose +1 or −1. Both walls are reached exactly, so `>=` and `=` mean the same, and "set to false" and "flip" mean the same.
- **Compiler must know**: all uses of the boolean are such choices; the reachable values hit the limits exactly; at a wall the old direction is always the one towards that wall. Changing `>=` to `=` is wrong when the step can jump past the limit.
- **How often**: often (bouncing, patrols, fades).
- **Kind**: data layout. **Depends on**: 09 (one step size for x and phase).

## 11 – hold the calculated values in registers until all writes are done

- **General problem**: two or three results are each written several times in alternating order.
- **Before / after**

  ```
  lda xl / sta $d000                   |  sta $d000
  lda xr / sta $d002                   |  stx $d002
  lda xl / sta $d004                   |  sta $d004
  lda xr / sta $d006                   |  stx $d006
  ```
- **Bytes, cycles, memory**: 251 → 238 (−13). Worst 276 → 257. Zero page −2.
- **Aims at**: both.
- **Why correct**: A, X and Y are free here. Also: x ≥ 256 implies x + 24 ≥ 256, so the bit mask is only 0, 10 or 15 and can be loaded instead of combined.
- **Compiler must know**: allocation of three values to three registers over a block, moving calculations before the writes (allowed: they touch no hardware), and the implication between two comparisons of the same variable.
- **How often**: often. Paired sprites are everywhere.
- **Kind**: register allocation. **Depends on**: 09.

## 12 – two limits, one comparison

- **General problem**: a value is tested against a lower and an upper limit, with the same action for both.
- **Before / after**

  ```
  cmp #148 / beq turn                  |  cmp #135 / bcc inside
  cmp #12 / bne inside                 |     (variable stored minus 13)
  ```
- **Bytes, cycles, memory**: 238 → 236 (−2). Worst 257 → 259. The gain comes in 13.
- **Aims at**: size.
- **Why correct**: stored as `value − (lower + 1)`, the allowed values are 0–134. One step below becomes 255, one step above 135: both are ≥ 135.
- **Compiler must know**: the range, and that the offset can be added back for free or cheaply where the value is used (here it joins an existing `adc`). Without that, `sec / sbc #low / cmp #size` is the general form.
- **How often**: often for the comparison (bounds, "is it a digit"); sometimes for storing the variable shifted.
- **Kind**: data layout / local. **Depends on**: 10.

## 13 – the same action on two variables becomes a loop

- **General problem**: x and y get identical treatment with different numbers.
- **Before / after**

  ```
  17 bytes for x + 17 bytes for y      |  ldx #1
                                       |  axis: lda u,x / clc / adc dx,x / sta u,x
                                       |  cmp #135 / bcc in / lda #0 / sbc dx,x / sta dx,x
                                       |  in: dex / bpl axis
  ```
- **Bytes, cycles, memory**: 236 → 224 (−12). Worst 259 → **280 (+21)**.
- **Aims at**: size.
- **Why correct**: after step 12 both variables have the same limit, 135 (for y the values are even, so 135 separates 134 from 136). Negating works for ±1 and ±2. The two updates do not depend on each other.
- **Compiler must know**: that two instruction groups are equal apart from addresses, that both address pairs have the same distance, and that a differing constant can be replaced by one common value. Then compare loop cost with two copies.
- **How often**: often (x/y, two players, three SID voices).
- **Kind**: loop. **Depends on**: 10, 12.

## 14 – parity of the position replaces a divider

- **General problem**: a counter says "every second pass", but another variable already changes by exactly one per pass.
- **Before / after**: `lda tick / eor #1 / sta tick / bne skip` | `lda u / lsr / bcc skip`
- **Bytes, cycles, memory**: 224 → 219 (−5). Worst 280 → 277. Zero page −1.
- **Aims at**: both.
- **Why correct**: u changes by +1 or −1 in every frame, so its lowest bit alternates. The start values match.
- **Compiler must know**: an invariant between two variables (`tick = (u + 1) mod 2`). Wrong as soon as the object can stand still.
- **How often**: rare in this exact form.
- **Kind**: whole program. **Depends on**: 09, 10.

## 15 – calculate the animation phase from the position

- **General problem**: a second counter runs in lockstep with the first one.
- **Before / after**: `lda phase / clc / adc dx / sta phase` | (A = u/2 from step 14) `adc dx / sta phase`
- **Bytes, cycles, memory**: 219 → 220 (+1). Worst 277 → 274. It pays in 18, where `phase` needs no memory at all.
- **Aims at**: both.
- **Why correct**: turning points always fall on frames in which the phase changes, so phase = u/2 + dx + 1 (mod 8), with bit 2 inverted. Checked for every state of the full cycle.
- **Compiler must know**: a relation that comes from the start values, the limits and the step together. Change one limit by 2 and it is wrong.
- **How often**: rare. "Walk frame follows position" is the general idea, but then the programmer writes it.
- **Kind**: whole program. **Depends on**: 14.

## 16 – short loops for equal stores

- **General problem**: four stores to consecutive addresses, with the same value or a value that rises by one.
- **Before / after**

  ```
  sta $d027 / sta $d028                |  ldx #$fc
  sta $d029 / sta $d02a                |  l: sta $d027-$fc,x / inx / bne l
  ```
- **Bytes, cycles, memory**: 220 → 210 (−10; 12 → 8 and 16 → 10 bytes). Worst 274 → **324 (+50)**.
- **Aims at**: size. Bad for speed.
- **Why correct**: same addresses, rising order, same values. Counting from `$FC` to 0 needs no `cpx`.
- **Compiler must know**: that the NMOS 6502 does an extra read for `sta abs,x`. With the base `$CF2B` that read lands in RAM at `$CF27`, not in the VIC. A plain `$D027,x` would read VIC registers. That is harmless there, but not at registers that change when read, such as `$D01E`, `$D01F`, `$DC0D`, `$DD0D`.
- **How often**: often (sprite colours, pointers, SID registers). It pays from 4 stores on (3 stores are 9 bytes, the loop is 8 plus a register).
- **Kind**: loop. **Depends on**: a free X.

## 17 – let one carry chain deliver all high bits

- **General problem**: `a` and `a + constant` are both needed with their ninth bit.
- **Before / after**

  ```
  lda u / clc / adc #25 / asl / tax    |  lda u / clc / adc #13 / asl / tay
  bcc s / ldy #10                      |  bcc l / ldx #15 / clc
  s: lda u / clc / adc #13 / asl       |  l: adc #24
  bcc l / ldy #15                      |  bcc r / ldx #10
  ```
- **Bytes, cycles, memory**: 210 → 207 (−3). Worst 324 → 318.
- **Aims at**: both.
- **Why correct**: if x is already ≥ 256 the mask is 15 and adding 24 to the low byte cannot carry again (x ≤ 296). Otherwise the carry of `adc #24` is exactly "x + 24 crosses 256".
- **Compiler must know**: carry as a value, plus the range of x.
- **How often**: sometimes (wide objects made of several sprites).
- **Kind**: local. **Depends on**: 09, 11.

## 18 – use what the flags and registers are known to hold

- **General problem**: code sets a flag or register that already has that value on every way in.
- **Before / after**

  ```
  clc / adc dx,x                       |  adc dx-1,x      (carry known clear)
  ldx #0 (before position)             |  (X is 0 after both loops and after the axis loop)
  sta phase ... lda phase              |  tay ... tya
  jmp wait                             |  bcc wait
  ldx #1 / ... dex / bpl               |  ldx #2 / ... dex / bne  (ends with X = 0)
  lda #$0f / ... ldx #$0e              |  ldx #$0f / ... dex
  ```
- **Bytes, cycles, memory**: 207 → 192 (−15). Worst 318 → 305. Zero page −1.
- **Aims at**: both.
- **Why correct**: each way in was checked. Example: after `bcc inside` carry is clear; on the other path `0 − dx` borrows, because dx is never 0, and also leaves carry clear.
- **Compiler must know**: flags and registers at every block entry (the common facts of all predecessors), also through `jsr`/`rts`; "loop ends with X = 0"; value never 0. One of the facts is a coincidence: at start-up Y is 100 and its low two bits are the wanted frame 0. Do not look for that kind.
- **How often**: often for `clc`/`sec`, zero registers and always-taken branches.
- **Kind**: calling convention / whole function. **Depends on**: 13, 16, 17.

## 19 – start values from a table

- **General problem**: several consecutive variables get constant start values.
- **Before / after**: four load/store pairs and a transfer (15 bytes) | `ldx #3 / l: lda start,x / sta u,x / dex / bpl l` (10 bytes + 4 table bytes)
- **Bytes, cycles, memory**: 192 → 191 (−1): code 187, table 4.
- **Aims at**: size.
- **Why correct**: same values, before first use.
- **Compiler must know**: only a cost comparison: 10 + n against about 4n bytes. It pays from 4 bytes on, and clearly from 6.
- **How often**: often in larger games (more variables, better gain).
- **Kind**: data layout. **Depends on**: neighbouring variables (13).

## 20 – use what start-up leaves behind

- **General problem**: the first instruction of `main` loads a value that the start-up code already left in a register.
- **Before / after**: `lda #0 / sta $d017` | `sta $d017`
- **Bytes, cycles, memory**: 191 → 189 (−2).
- **Aims at**: size.
- **Why correct**: start-up ends with `lda #0` and stores only, then falls into `main`.
- **Compiler must know**: it writes both parts itself, so it can carry the facts across. Wrong if `main` can also be called.
- **How often**: once per program.
- **Kind**: whole program. **Depends on**: 18.

## 21 – one copy of the code without calls

- **General problem**: after 07, six `jsr` and three `rts` exist only because the first pass has a different order.
- **Before / after**

  ```
  jsr colours / jsr position / ...     |  colours: ... / lsr stage / bne position
  six jsr, three rts, two branches     |  pointers: ... / lsr stage / beq position / lda #15 / sta $d015
                                       |  position: ... / lsr stage / bne pointers / beq wait
  ```
- **Bytes, cycles, memory**: 189 → 182 (−7): code 177, table 5. Worst 305 → 295. Zero page +1, stack −2.
- **Aims at**: size (also faster than the calls).
- **Why correct**: `stage` starts at 8 and is shifted to 4, 2, 1 during the first pass, then stays 0. While it is not zero, the blocks follow the start-up order.
- **Compiler must know**: this is control flow turned into data. The search space is large.
- **How often**: rare.
- **Kind**: whole program. **Depends on**: 07, 18, 19.

## 22 – move aligned data into the hole that smaller code leaves

- **General problem**: data with an alignment and a visibility rule is placed behind the code, with thousands of filler bytes in between.
- **Before / after**: filler `$0C59`–`$1FFF`, data at `$2000` | filler `$0A09`–`$0A3F`, data at `$0A40`
- **Bytes, cycles, memory**: code 182 → 182. **Program file 7,169 → 1,601 bytes (−5,568)**. Same cycles.
- **Aims at**: size of the load file.
- **Why correct**: the VIC sees `$0801`–`$0FFF`, and the source asks the linker for the block number. The pointer values change from `$80`… to `$29`…, always pointing at the same picture. `ora #$80` becomes `adc #block` with carry clear.
- **Compiler must know**: code size before it places data, then repeat: code at most `$0C00 − $0953` = 685 bytes lets this data fit. The original is 774 bytes and misses it by 89. Wrong if the source uses a fixed block number.
- **How often**: often. Small games with a few sprites or one character set.
- **Kind**: whole program (memory layout). **Depends on**: code size only; step 02 alone is enough (659 bytes). Tested as `steps/23-check-gap-after-02.asm`: 7,169 → 2,049 bytes, data at `$0C00`.

---

# Speed line

## 30 – everything in line

- **General problem**: the loop uses calls and short loops that save bytes and cost cycles.
- **Before / after**: steps 07, 13 and 16 are undone; the results of 08–12, 14, 15, 17 and 18 stay. `jsr colours … ldx #$fc / l: sta $cf2b,x / inx / bne l` | `sta $d027 / sta $d028 / sta $d029 / sta $d02a`
- **Bytes, cycles, memory**: 272 bytes, no tables. Worst frame **199** (original 473). Zero page 4.
- **Aims at**: speed. **Why correct**: same calculations as step 18.
- **Compiler must know**: which loops run every frame, and use the opposite choice there from `size` mode.
- **How often**: often. **Kind**: loop / calling convention. **Depends on**: 08–12, 14, 15, 17, 18.

## 31 – read the whole motion from tables, one copy of the loop per phase

- **General problem**: the motion does not depend on input and repeats.
- **Before / after**: `lda u / adc dx / … / asl / tay / …` | `lda xo,x / sta $d000`
- **Bytes, cycles, memory**: 271 code, 1,362 table bytes (2,342 with page alignment, inside the old filler, so the file stays 7,169). Worst frame **134**. Zero page 1.
- **Aims at**: speed.
- **Why correct**: horizontal motion repeats after 272 frames, vertical after 138. Odd and even frames get their own code, so 136 and 69 entries are enough and the index fits a byte. Tables start so that no read crosses a page.
- **Compiler must know**: that the state is a pure cycle with a small period. Wrong with any joystick input.
- **How often**: often as a programmer's choice (sine tables, attack paths), rare as something a compiler finds.
- **Kind**: data layout. **Depends on**: understanding 09–15.

## 32 – prepare the heavy frame during the light one

- **General problem**: work is uneven: every second frame is much heavier.
- **Before / after**: even frame: `lda pe,x / sta $07f8` | odd frame: `lda pe,x / sta pn`, even frame: `lda pn / sta $07f8`; pairs use `lda xe,x / ldy re,x / sta / sty / sta / sty`
- **Bytes, cycles, memory**: 273 code, 1,362 table bytes (2,340 with alignment). Worst frame **115**, best 110. Zero page 4.
- **Aims at**: worst case. The pairing in A and Y also lowers the total.
- **Why correct**: the prepared values depend on nothing that can change until the next frame.
- **Compiler must know**: that no input is read in between, and what a frame is. Wrong if an interrupt or input changes the state.
- **How often**: sometimes (preparing the next screen row while scrolling).
- **Kind**: whole program. **Depends on**: 31.

---

# All steps sorted by bytes saved

| Step | Saves (bytes) | Worst-frame cycles | Kind | For a compiler |
| --- | ---: | ---: | --- | --- |
| 02 start-up values at compile time | 115 | −2 | whole function | yes |
| 04 constants in X and Y | 107 | −51 | register allocation | yes |
| 05 straight branches | 71 | −17 | block layout | yes |
| 03 use the value in A | 69 | −83 | peephole | yes |
| 06 zero page | 47 | −33 | storage allocation | yes |
| 07 one copy of a block | 43 | +36 | outlining | yes, `size` |
| 09 units of the step | 29 | −17 | data layout | yes |
| 08 counter plus flag | 21 | −11 | data layout | maybe |
| 10 signed step | 21 | −19 | data layout | yes |
| 18 known flags and registers | 15 | −13 | calling convention | yes |
| 11 values in registers | 13 | −19 | register allocation | yes |
| 13 loop over x and y | 12 | +21 | loop | yes, `size` |
| 16 loops for stores | 10 | +50 | loop | yes, `size` |
| 21 no calls, stage byte | 7 | −10 | whole program | no |
| 14 parity | 5 | −3 | whole program | no |
| 17 one carry chain | 3 | −6 | local | maybe |
| 12 one comparison | 2 | +2 | data layout | yes |
| 20 entry state | 2 | 0 | whole program | yes, cheap |
| 19 start table | 1 | 0 | data layout | yes, cheap |
| 15 phase from position | −1 | −3 | whole program | no |
| 22 close the gap | 0 code, **5,568 in the file** | 0 | memory layout | **yes, first** |

# Final numbers

| Version | Code | Tables | Total | Worst frame | Best frame | Last write at (worst) | Zero page | Other RAM | File |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | 774 | 0 | 774 | 473 | 259 | 466 | 0 | 13 | 7,169 |
| Size, step 21/22 | 177 | 5 | **182** | 295 | 137 | 280 | 5 | 0 | 7,169 / **1,601** |
| Speed without tables, step 30 | 272 | 0 | 272 | 199 | 109 | 192 | 4 | 0 | 7,169 |
| Speed, step 32 | 273 | 1,362 (+978 alignment) | 2,613 | **115** | 110 | 108 | 4 | 0 | 7,169 |

**Lower limit of the frame time.** The program waits for "line = 251" and then works. If the work took less than
63 cycles, the next poll would still see line 251 and the ball would move twice. The shortest frames here take 93
cycles (step 31), so all versions are safe. A compiler that makes such a loop very fast can break the program.

# The ten things a compiler should learn first

1. **Decide the memory layout after the code size is known, and repeat (22).** One decision is worth 5,568 loaded bytes, seven times the whole application code. Step 02 alone makes the code small enough (tested: 2,049 bytes).
2. **Know what A, X, Y and the flags hold (03, 04, 18).** Together 191 bytes and 147 cycles. All three are safe, local and useful in every program.
3. **Constant propagation through start-up code (02).** 115 bytes, no cost.
4. **Compare "fold" with "share" (07).** Look for equal blocks before folding hides them.
5. **Block layout (05).** 71 bytes; no "branch over jump" when the block could stand there.
6. **Use zero page in `size` mode too (06).** 47 bytes and 33 cycles for 10 of 142 free bytes. The build listed a candidate with zero page and chose the one without.
7. **Ranges and strides of loop variables (09, 12, 17).** The entry to 8-bit positions, the largest gain that needs real analysis.
8. **Keep results in registers over a group of writes (11).** Hardware writes stay in order; calculations may move ahead of them.
9. **Booleans that only choose a sign (10), and counter plus flag (08).** Common in game logic.
10. **Loops against copies by mode (13, 16, 30).** The same decision saves 22 bytes in `size` and 71 cycles in `speed`.

# What not to build in

- **14 and 15** (parity and phase from the position): true only for these start values and limits. A change of one limit breaks them.
- **21** (stage byte): 7 bytes for a large search; hard to debug.
- **The start-up coincidence in 18** (Y = 100 happens to mean frame 0).
- **31 and 32** as automatic steps: they need a program without input. Offer compile-time tables to the programmer instead.
- **Counting the table bytes as free.** Step 19 lowers "code" by 5 and the total by only 1. Compare totals.

# Ideas about start-up (not done; calculated, not tested)

- `main` never returns here, so nothing ever restores the saved machine state. Without the saving, about 270 of the
  326 start-up bytes and all 49 bytes of saved state could go.
- Several start-up writes are repeated by `main` (`$D017`, `$D01C`, `$D01D`, `$D020`, `$D021`). The `poke`s of the source must stay;
  the start-up writes could go if nothing depends on them in between.
- Zero page `$73`–`$8A` holds BASIC's CHRGET routine, which is copied there only at power-on. The profile allows `$02`–`$8F`.
  From general C64 knowledge, not tested here: a program that uses `$73`–`$8A` leaves BASIC broken after RUN/STOP-RESTORE.
  I used `$57`–`$60` for that reason.

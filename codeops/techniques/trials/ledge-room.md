# Techniques found by hand-optimising one complete C64 program

> **Verified by someone else, 2026-12-24.** The lead reran the original, steps 03, 05 and 19 and both final versions
> in a separate harness with its own raster and joystick model: 48 random input sequences of 600 frames. All writes
> and reads in `$D000-$DFFF`, the sprite data the pointers select and all screen writes matched in order, frame by
> frame. In one of the 48 runs step 03 was shifted by one frame, because set-up ended exactly at raster line 251; 40
> other start positions of the beam gave no difference. The worst frames in these runs were 376, 343 and 191 cycles;
> the author's exhaustive search found 414, 346 and 198. No version has run in VICE. "How often" is the author's
> estimate.

**Result:** the application code went from 508 to 330 bytes, plus 28 bytes of tables. The worst frame of a separate speed
version went from 414 to 198 cycles. Both behave like the original in every test described in `HOWTO.md`.

**About the size of the original.** The 914 bytes in the task (691 + 223) include 406 bytes of start-up code before `main`.
From the start of `main` to the end of the last function the listing has 285 + 223 = **508 bytes**. All numbers here use 508.

**How to read the numbers.** Each step is a complete program in `steps/`. "Worst frame" is the exact maximum over every
reachable state with every combination of left, right and fire. It runs from the last raster poll of the wait to the first
poll after the work, without interrupts and bad lines. The mean counts every reachable pair of states once. From step 16 on
the history byte makes more pairs, so means before and after that step are weighted differently (the original's own mean is then
325.2, not 322.3). No step changes the order of screen or hardware stores. The one
variant that did is described at the end; it was not worth it.

**One thing the simulator does not show.** A real 6510 makes an extra read for every indexed store (`sta $d000,x`), just before
the write. Steps 23, 25 and 26 use such stores on VIC and SID registers. None of these registers reacts to a read, so the
machine does the same. A compiler must still check this per register.

## Steps

### 01. Keep the compared constant in the register

- **General problem:** A polling loop loads a device byte and compares it with a constant. The constant can sit in A, and the device byte becomes the operand.
- **Before / after:**

```text
before                      after
w: lda $d012                   lda #$fb      ; once
   cmp #$fb                 w: cmp $d012
   bne w                       bne w
```

- **Measured:** code −2 bytes (508 → 506); worst frame 0 cycles (414 → 414), mean frame +0.0. None. A must be free during the wait.
- **Aims at:** size; the loop also reacts 2 cycles sooner
- **Why it is correct:** `CMP abs` reads the address exactly once and sets the same Z flag. Only equality is tested, so swapping the operands is harmless.
- **What a compiler must know:** The loaded value is used only for this comparison, and A holds nothing live. For `<` and `>=` the branch must change, because C now means the opposite relation.
- **How often:** often: raster waits, waiting for a CIA or SID bit pattern
- **Kind:** local peephole + register allocation
- **Depends on:** nothing

### 02. A call that never returns becomes fall-through

- **General problem:** A function that ends in an endless loop is called with JSR, and its loop uses JMP although a flag is known.
- **Before / after:**

```text
before                      after
   jsr finish               finish: nop
...                            bcs finish   ; C is known to be 1
finish: nop
   jmp finish
```

- **Measured:** code −4 bytes (506 → 502); worst frame 0 cycles (414 → 414), mean frame +0.0. None. Two bytes of stack less at that point.
- **Aims at:** size
- **Why it is correct:** Nothing after the call can run, so the return address is useless. C is 1 because the code just fell through a BCC, and NOP, LDA and STA keep it.
- **What a compiler must know:** The callee has no path to its return, and there is only one caller. For the branch: a flag with a known value at the loop head that the body does not change.
- **How often:** sometimes: game-over, halt and "wait for reset" screens
- **Kind:** whole program (no-return) + local peephole
- **Depends on:** nothing

### 03. Inline functions that have one caller

- **General problem:** A function called from one place costs JSR and RTS and blocks knowledge about registers and flags at its border.
- **Before / after:**

```text
before                      after
   jsr move                    ...          ; the body itself
   ...
move: ...
   rts
```

- **Measured:** code −11 bytes (502 → 491); worst frame −20 cycles (414 → 394), mean frame −22.5. 2 bytes of stack less.
- **Aims at:** both
- **Why it is correct:** The same instructions run in the same order. An RTS in the middle of the body becomes a branch to its end.
- **What a compiler must know:** Exactly one call site, no recursion, not used as an address or from an interrupt. Branches may go out of range (+3 bytes each). An early RTS costs a branch, which is why the three inlined functions saved 11 bytes and not 12.
- **How often:** often
- **Kind:** whole program
- **Depends on:** nothing; it opens the way for 5, 8, 15, 19 and 20

### 04. Enter the loop body half-way for the first pass

- **General problem:** Set-up runs the last part of the loop body once before the loop starts. Normally that part is a separate function with two callers.
- **Before / after:**

```text
before                      after
   jsr publish                 jsr publish   ; label inside frame
l: jsr frame                l: jsr frame
   bcc l                       bcc l
frame: ...                  frame: ...
   jsr publish              publish: ...
   ...win test...              ...win test...
   rts                         rts
```

- **Measured:** code −4 bytes (491 → 487); worst frame −11 cycles (394 → 383), mean frame −11.2. None.
- **Aims at:** both
- **Why it is correct:** After the shared part comes only code that has no effect in the first pass: the win test reads variables, and its answer is ignored.
- **What a compiler must know:** The part is a tail of the loop body, and what follows it is free of effects or dead for the other caller. That caller must not rely on registers the extra code changes.
- **How often:** often: "draw once, then loop: input, update, draw"
- **Kind:** calling convention / whole program
- **Depends on:** 3

### 05. Value ranges settle carries and ninth bits

- **General problem:** Arithmetic on small values gets CLC, or code for a ninth bit, although the range of the value rules a carry out.
- **Before / after:**

```text
before                      after
   lda row                     lda row      ; at most 20
   asl                         asl
   asl                         asl
   asl                         asl          ; C = 0
   clc                         adc #29
   adc #29                  ...
...                            and #$fd     ; sprite x is at most 208
   and #$fd                    sta $d010
   bcc s
   adc #1
s: sta $d010
```

- **Measured:** code −7 bytes (487 → 480); worst frame −9 cycles (383 → 374), mean frame −9.0. None.
- **Aims at:** both
- **Why it is correct:** `row` is 13..20, so `row*8` is at most 160. The second column is 18..23, so its x is at most 208. No carry can come out.
- **What a compiler must know:** An interval for each global over the whole program, which needs widening and narrowing over `==` tests on counters, not only over `<`. Wrong as soon as another writer, such as an interrupt or a raw poke, can leave the interval.
- **How often:** often: every tile-to-sprite conversion
- **Kind:** whole program (ranges) + local peephole
- **Depends on:** nothing

### 06. Drop a store of a value that is already there

- **General problem:** A reset sets a variable that must already have that value whenever the code is reached.
- **Before / after:**

```text
before                      after
   ldx #4                      ldx #4
   stx column                  stx column
   sta jump      ; A = 0
```

- **Measured:** code −2 bytes (480 → 478); worst frame 0 cycles (374 → 374), mean frame −0.1. None.
- **Aims at:** both
- **Why it is correct:** The reset runs only when the player is on the floor. A jump takes the player off the floor in the same frame it starts, so the countdown is 0 there.
- **What a compiler must know:** A relation between two variables ("row == 20 implies jump == 0"), not just two separate ranges. Exploring the small state space finds it. It breaks if a later edit starts a jump without moving up in the same frame.
- **How often:** sometimes: defensive resets in respawn code
- **Kind:** whole program
- **Depends on:** nothing

### 07. A variable in lockstep with another one is removed

- **General problem:** One variable toggles 0/1 each frame while another changes by exactly one each frame. The first always equals the low bit of the second.
- **Before / after:**

```text
before                      after
   lda anim                    lda enemy
   eor #1                      lsr
   sta anim                    lda #block
...                            adc #0
   lda #block
   adc anim
```

- **Measured:** code −6 bytes (478 → 472); worst frame −7 cycles (374 → 367), mean frame −7.0. 1 byte of RAM less. The start-up code still clears the old byte.
- **Aims at:** both
- **Why it is correct:** Start values are 18 and 0. Each frame the column changes by +1 or -1 and the toggle flips. Both happen exactly once per frame, on every path.
- **What a compiler must know:** Both updates run equally often, and the invariant `anim == enemy & 1` holds at the start and after each step. Wrong if anything pauses or moves one of the two alone.
- **How often:** sometimes: animation phases tied to a walking position or frame counter
- **Kind:** whole program
- **Depends on:** 3

### 08. Test an event on the only path that can cause it

- **General problem:** A condition compares old and new state after an update ("was above, is now on it"), although only one branch of the update can make that true.
- **Before / after:**

```text
before                                 after
   sta oldrow    ; before the update      inc row       ; the falling path only
...                                       ...
   lda oldrow                             lda row
   cmp #17                                eor #17
   bcs no                                 bne no
   lda row
   eor #17
   bne no
```

- **Measured:** code −10 bytes (472 → 462); worst frame −14 cycles (367 → 353), mean frame −13.5. 1 byte of zero page less (the old value).
- **Aims at:** both
- **Why it is correct:** The row changes by at most one per frame, so "was < 17, is 17" can only happen right after the INC. Code that used to run in between does not touch the row in that case. The sound-off code moved forward; it never runs in the same frame as sound-on.
- **What a compiler must know:** The change on each path, and that the moved test and its effects commute with the code in between. Device writes may only move if no other device access is crossed on any path that can run.
- **How often:** often: landing, collecting, crossing a line, reaching zero
- **Kind:** whole program / control flow
- **Depends on:** 3

### 09. Two flags become one state byte

- **General problem:** Two flags cannot take all four combinations. They form a sequence: nothing, just happened, happened before.
- **Before / after:**

```text
before                      after
   lda note                    lda has       ; 0, $ff, $10
   beq s                       bpl s
   lda #$10                    lda #$10
   sta $d404                   sta $d404
   dec note                    sta has       ; positive, not 0
...                         ...
   stx has                     dec has       ; 0 -> $ff
   stx note
```

- **Measured:** code −3 bytes (462 → 459); worst frame −4 cycles (353 → 349), mean frame +0.0. 1 byte of RAM less (its cell is still cleared by the start-up code).
- **Aims at:** both
- **Why it is correct:** "Note on" implies "has it", and it lasts one frame. The value stored in the last state is the constant already in A, chosen so that it is not zero and not negative.
- **What a compiler must know:** Which combinations are reachable, and all uses of both flags. The numbers can then be chosen freely to fit the flags N and Z and constants already in registers. Wrong if the flags are visible outside, for example to raw memory access.
- **How often:** often: state plus "first frame of state"
- **Kind:** data layout / whole program
- **Depends on:** 8

### 10. An AND of "is at its maximum" becomes one sum

- **General problem:** `a == maxA && b == maxB && c == maxC`: the sum equals maxA+maxB+maxC only if all three hold.
- **Before / after:**

```text
before                      after
   lda has                     lda column    ; C = 0
   cmp #1                      adc has       ; 0 or 16 here
   bcc no                      adc row
   lda column                  cmp #29+16+20
   cmp #29                     rts
   bcc no
   lda row
   cmp #20
no: rts
```

- **Measured:** code −8 bytes (459 → 451); worst frame −4 cycles (349 → 345), mean frame −0.6. None.
- **Aims at:** both here: 11 against up to 20 cycles, and no branches. With an often-false first test the branches can be faster.
- **Why it is correct:** No variable can exceed its maximum, so the sum reaches 65 in one case only. The one state with `has` = $ff occurs in one position and gives 30.
- **What a compiler must know:** A proven maximum (or, mirrored, minimum) for each operand, no harmful wrap, no side effects in the skipped tests, known C.
- **How often:** sometimes: goal reached, all collected, counters at their limit
- **Kind:** local peephole that needs whole-program ranges
- **Depends on:** 5, 9

### 11. Freed zero page goes to the most used variable

- **General problem:** Once a temporary is gone, its zero-page byte is free, while a variable with several uses is still in ordinary RAM.
- **Before / after:**

```text
before                      after
   lda $0ca1                   lda $0a
```

- **Measured:** code −5 bytes (451 → 446); worst frame −4 cycles (345 → 341), mean frame −2.5. 1 byte moves from RAM to zero page; the total stays within the 10 bytes of the listing.
- **Aims at:** both
- **Why it is correct:** Only the address changes. The start-up code stores through the same label.
- **What a compiler must know:** Repeat the zero-page assignment after every step that removes a variable, weighted by the number of uses (size) or their frequency (speed). The byte must not overlap in time with another user.
- **How often:** often
- **Kind:** register allocation / data layout
- **Depends on:** 8

### 12. A direction flag becomes a signed step

- **General problem:** "If the flag is set, add one, else subtract one" with a turn test in each branch.
- **Before / after:**

```text
before                      after
   lda right                   lda x
   bne r                       clc
   dec x                       adc step      ; 1 or $ff
   ...turn test A...           sta x
r: inc x                       cmp #18
   ...turn test B...           beq t
                               cmp #23
                               bne s
                            t: lda step
                               eor #$fe      ; 1 <-> $ff
                               sta step
                            s:
```

- **Measured:** code −5 bytes (446 → 441); worst frame +3 cycles (341 → 344), mean frame +1.9. None.
- **Aims at:** size; the worst frame gets 3 cycles slower
- **Why it is correct:** The start value 1 already means +1. Moving away from an end never meets that same end again, so testing both ends each time is harmless.
- **What a compiler must know:** All readers of the flag are known, so its false value can change from 0 to $ff. The start point and the ends do not meet from the wrong side.
- **How often:** often: patrols, bouncing objects, pulsing colours
- **Kind:** data layout
- **Depends on:** nothing

### 13. A searched sequence gives the test and the new value at once

- **General problem:** "If x is at one end the result is 1, at the other end it is -1, otherwise nothing changes" over a small range.
- **Before / after:**

```text
before                      after
   cmp #18                     lsr
   beq t                       adc #$f4
   cmp #23                     ror
   bne s                       eor #$7f
t: lda step                    beq s         ; 19..22 give 0
   eor #$fe                    sta step      ; 18 -> $01, 23 -> $ff
   sta step                 s:
s:
```

- **Measured:** code −5 bytes (441 → 436); worst frame −4 cycles (344 → 340), mean frame +1.1. None.
- **Aims at:** both (little)
- **Why it is correct:** Checked for all six values: 18 gives $01, 23 gives $ff and 19..22 give 0. The LSR replaces C, so the incoming carry does not matter. Found by trying every sequence of up to 6 bytes; there is no shorter one with these instructions.
- **What a compiler must know:** The exact set of possible inputs, and a small search tool (I used 9 instructions). Wrong if a value outside the range can appear.
- **How often:** sometimes: small trajectories, clamps, sign-like functions
- **Kind:** local peephole by search
- **Depends on:** 12

### 14. Two range tests share one compare

- **General problem:** A function returns the result of one of two different range tests, each with its own compare and return.
- **Before / after:**

```text
before                      after
   lda row                     lda row
   cmp #17                     cmp #17
   bne f                       bne f
   lda column                  lda column
   sbc #11                     adc #9        ; C = 1: +10
   cmp #5                   f: sbc #20       ; C differs per path
   rts                         cmp #5
f: lda #19                     rts
   cmp row
   rts
```

- **Measured:** code −3 bytes (436 → 433); worst frame −2 cycles (340 → 338), mean frame −0.4. None.
- **Aims at:** size
- **Why it is correct:** The first path lands on column-11 and the second on row-20 (or -21 when C is 0, which is negative anyway). "Below 5" is true for columns 11..15 and for row 20 only.
- **What a compiler must know:** Carry on each incoming path and the ranges of both values, so that the slack in the second test (0..4 where only 0 occurs) is safe.
- **How often:** sometimes: "is it solid" functions, input decoding
- **Kind:** local peephole / control flow (tail merging after an offset)
- **Depends on:** nothing

### 15. Shift input bits out; clamp by not storing

- **General problem:** A sample is masked again for every button, and limits are checked before each move.
- **Before / after:**

```text
before                      after
   lda sample                  eor $dc00     ; A was $fb
   and #$0c                    ldx column
   cmp #$08                    lsr
   bne n                       lsr
   lda column                  lsr
   cmp #3                      bcs a
   bcc d                       dex
   dec column               a: lsr
...the same for right...       bcc b
                               inx
                            b: ...
                               cpx #2
                               bcc w
                               cpx #30
                               bcs w
                               stx column
                            w:
```

- **Measured:** code −14 bytes (433 → 419); worst frame −4 cycles (338 → 334), mean frame +4.9. 1 byte of zero page less (the sample).
- **Aims at:** size and the worst case; the mean gets about 5 cycles worse, because both limits are now checked in every frame
- **Why it is correct:** Left and right together cancel out. Moves are one step, so an illegal result means the old value was the limit, and not storing it keeps that. A still holds $fb from the raster wait, so EOR both reads the port and flips the bits to "pressed = 1".
- **What a compiler must know:** The step size equals the distance the clamp must undo, and "both pressed" gives no net move. EOR abs reads the device once. Constants left in registers must be tracked across the wait loop.
- **How often:** often: every joystick game
- **Kind:** register allocation + control flow
- **Depends on:** 1, 3

### 16. Edge detection with a history byte

- **General problem:** "Pressed now and not in the previous frame" with a stored flag.
- **Before / after:**

```text
before                      after
   and #1                      lsr           ; C = pressed
   tay                         ror old
   beq no                   ...
   lda old                     bit old
   bne no                      bpl no        ; now
...                            bvs no        ; before
   sty old
```

- **Measured:** code −3 bytes (419 → 416); worst frame −2 cycles (334 → 332), mean frame +2.7. None. The byte holds the last eight samples.
- **Aims at:** both (little)
- **Why it is correct:** ROR puts the new sample in bit 7 and the previous one in bit 6, and BIT shows both as N and V. A start value of 0 means "not pressed", as in the source.
- **What a compiler must know:** All uses of the flag are the current and the previous value, and the update runs exactly once per frame on every path.
- **How often:** often: fire buttons, keys, any debounce
- **Kind:** data layout
- **Depends on:** 15

### 17. Keep last frame's answer as a history bit

- **General problem:** A test is computed at the start of a frame on values that have not changed since the end of the previous one.
- **Before / after:**

```text
before                          after
   bit old                         ; end of frame
   bpl no                          jsr supported
   bvs no                          ror old
   jsr supported ; old column      ; next frame, after ROR with fire
   bcs no                          lda old
                                   sec
                                   sbc #$20
                                   bvc no        ; top bits not 1,0,0
```

- **Measured:** code +2 bytes (416 → 418); worst frame +9 cycles (332 → 341), mean frame +29.0. None: the bit lives in the history byte.
- **Aims at:** size, but only together with 18 and 19; alone it costs 2 bytes and time
- **Why it is correct:** Nothing changes row or column between the two moments except the respawn, which happens on the floor and stays there. A subtraction of $20 overflows exactly for $80..$9f, that is for the bit pattern 1,0,0.
- **What a compiler must know:** The inputs of the test do not change between the two points. The start value of the byte must encode the right answer for the first frame.
- **How often:** rare as a whole; the 3-bit test by overflow is sometimes useful
- **Kind:** whole program + local peephole
- **Depends on:** 16

### 18. The start value joins the countdown

- **General problem:** A counter is set to N and then immediately tested and decreased by the code that also continues a running count.
- **Before / after:**

```text
before                      after
   lda #4                      ldx n
   sta n                       bne go
...                            ...may start?...
   lda n                       ldx #4
   beq fall                 go: dex
   dec n                       stx n
   dec row                     dec row
```

- **Measured:** code −6 bytes (418 → 412); worst frame −10 cycles (341 → 331), mean frame −6.2. None.
- **Aims at:** both
- **Why it is correct:** The code between the two tests does not change the counter. Setting 4 and counting down gives 3 in both versions.
- **What a compiler must know:** The two tests of the counter see the same value or the constant just stored (jump threading). I also dropped the SEC: with C = 0 the pattern $a0 would be accepted too, but that needs fire held right after a jump that did not leave the ground, which cannot happen. Keeping the SEC costs 1 byte and is the safe general form.
- **How often:** often: jumps, timers, invulnerability, note lengths
- **Kind:** control flow
- **Depends on:** 17

### 19. A value stays in one register for the whole frame

- **General problem:** A variable is loaded again in each part of the update, once per use.
- **Before / after:**

```text
before                           after
   lda column    ; in the test      ldy column    ; once
...                              ...
   lda column                       tya
   eor #13                       ...
...                                 cpy #13
   lda column                    ...
   eor enemy                        cpy enemy
```

- **Measured:** code −9 bytes (412 → 403); worst frame −4 cycles (331 → 327), mean frame −5.8. None.
- **Aims at:** both
- **Why it is correct:** Y is not used for anything else after the wait. At a wall Y is one outside the limits, and every later test gives the same answer for that value as for the limit itself. The contact test also reuses "is supported": the enemy never walks in the ledge columns, so supported plus same column means "on the floor".
- **What a compiler must know:** Whole-loop register allocation over inlined code, and a call summary: the ground test changes only A and flags. The out-of-limit value needs a proof per use, else add a reload (2 bytes).
- **How often:** often
- **Kind:** register allocation
- **Depends on:** 3, 14, 15, 18

### 20. Use what the callee leaves in A; fold tests for zero

- **General problem:** The caller reloads a value that the callee has just had in A. Several "must be zero" tests each have a branch.
- **Before / after:**

```text
before                      after
   lda has                     eor #$fb      ; A = row-21 from the call
   bne no                      ora has
   cpy #13                     bne no
   bne no                      cpy #13
   lda row                     bne no
   eor #17
   bne no
```

- **Measured:** code −4 bytes (403 → 399); worst frame −5 cycles (327 → 322), mean frame −5.2. None.
- **Aims at:** both
- **Why it is correct:** When the test says "not supported", A is row-21, which is $fb exactly for row 16. The one other way to get $fb needs column 6, and the column test excludes that. x|y is 0 only if both are 0.
- **What a compiler must know:** A summary of the callee's result as a function of its inputs, per outcome. The general half (`eor`/`ora` instead of two branches) needs only that the tests have no side effects.
- **How often:** the ORA fold: often. The leftover in A: sometimes
- **Kind:** calling convention + local peephole
- **Depends on:** 8, 14, 19

### 21. Two pointers at a fixed distance share one

- **General problem:** A loop walks through two areas with two pointers that always differ by the same amount.
- **Before / after:**

```text
before                      after
   lda #$20                    stx p+1       ; X = page
   sta (scr),y                 lda #$20
   lda #1                      sta (p),y
   sta (col),y                 txa
   ...both advance...          adc #$d4
                               sta p+1
                               lda #1
                               sta (p),y
```

- **Measured:** code −3 bytes (399 → 396); worst frame 0 cycles (322 → 322), mean frame +0.0. 2 bytes of zero page less.
- **Aims at:** size only: 6 cycles more per cell, once during set-up
- **Why it is correct:** Screen and colour RAM are $d400 apart. The pointer starts 24 bytes early with Y = 24, so the last page ends when Y wraps, and exactly 1000 cells are written in the same order. ADC sees C = 0: from CLC, and then from CPX with X below 7.
- **What a compiler must know:** A constant distance between the pointers and a trip count known at compile time. Do not use it in a loop that runs per frame.
- **How often:** sometimes: set-up fills of screen and colour
- **Kind:** loop + register allocation
- **Depends on:** nothing

### 22. All live variables in zero page

- **General problem:** After earlier steps the remaining globals fit in the zero page the program already owned.
- **Before / after:**

```text
before                      after
   lda $0c9f                   lda $04
```

- **Measured:** code −5 bytes (396 → 391); worst frame −5 cycles (322 → 317), mean frame −4.8. 2 bytes move from RAM to zero page. In use: 9 of the 10 bytes of the listing.
- **Aims at:** both
- **Why it is correct:** Only addresses change. $04 and $05 were used by the second pointer that is gone.
- **What a compiler must know:** As step 11. The pointer pair $02/$03 stays free after set-up, because the globals already have their start values before the fill runs.
- **How often:** often
- **Kind:** register allocation / data layout
- **Depends on:** 11, 21

### 23. Two near copies become a two-pass loop

- **General problem:** The same calculation is written out for object 0 and object 1, with other addresses and constants.
- **Before / after:**

```text
before                           after
   lda c0                        n: lda c0,x      ; c1 = c0+2
   ...*8...                         ...*8...
   sta $d000                        sta $d000,x
   sty $d001                        tya
   lda $d010                        sta $d001,x
   and #$fe                         lda $d010
   adc #0                           and mask,x
   sta $d010                        adc #0
   ...the same for object 1...      sta $d010
                                    ldy #$bd
                                    cpx #2
                                    ldx #2
                                    bcc n
```

- **Measured:** code −12 bytes (391 → 379), tables +3; worst frame +31 cycles (317 → 348), mean frame +31.0. 3 bytes of table (one unused). The two columns must be 2 apart in zero page.
- **Aims at:** size; costs 30 cycles in the worst frame, so not for speed
- **Why it is correct:** Same accesses in the same order. `cpx #2 / ldx #2 / bcc` runs exactly twice, and C is 0 on the way back, as the addition needs. C is 1 at the end, which the next addition uses.
- **What a compiler must know:** Align two instruction sequences, turn differences into index or table, and place the variables at the stride of the hardware registers. Indexed stores make an extra bus read on the real CPU: fine for these registers, forbidden for ones that react to reads.
- **How often:** often: two or more sprites, voices, score digits
- **Kind:** loop (rerolling) + data layout
- **Depends on:** 5, 22

### 24. Count up to the wrap

- **General problem:** A loop from 0 to N ends with a compare.
- **Before / after:**

```text
before                      after
   ldx #0                      ldx #256-40
l: sta $0720,x              l: sta $0720-216,x
   inx                         inx
   cpx #40                     bne l
   bne l
```

- **Measured:** code −2 bytes (379 → 377); worst frame 0 cycles (348 → 348), mean frame +0.0. None.
- **Aims at:** both
- **Why it is correct:** X runs 216..255 and the addresses are the same as before, in the same order. X ends at 0, and that is the start value of the next loop.
- **What a compiler must know:** The index is used only for addressing, or its other uses can take the offset. For reads: whether the shifted base crosses a page (+1 cycle). For device registers: never let the base cross a page, because of the extra bus read.
- **How often:** often
- **Kind:** loop
- **Depends on:** nothing

### 25. Hardware set-up from a table

- **General problem:** A long list of "load constant, store in device register".
- **Before / after:**

```text
before                      after
   lda #$1b                    ldx #$f6
   sta $d011                l: ldy reg-$f6,x
   lda #8                      lda val-$f6,x
   sta $d016                   sta $d000,y
   ...                         inx
                               bne l
```

- **Measured:** code −26 bytes (377 → 351), tables +20; worst frame 0 cycles (348 → 348), mean frame +0.0. 20 bytes of table. Code and table together: 6 bytes less here, 12 less after step 28.
- **Aims at:** size; slower, but it runs once
- **Why it is correct:** Same registers and values in the same order.
- **What a compiler must know:** All targets lie within one 256-byte window. The indexed store reads the register once extra on the bus, so none of them may react to a read ($d01e, $d01f, $dc0d, $dd0d and similar). Pays from about 6 different values.
- **How often:** often: every program start and screen change
- **Kind:** data layout
- **Depends on:** nothing

### 26. A second set-up table

- **General problem:** As step 25, for the six sound registers.
- **Before / after:**

```text
before                      after
   lda #$50                    ldx #5
   sta $d400                l: ldy reg,x
   lda #$20                    lda val,x
   sta $d401                   sta $d400,y
   ...                         dex
                               bpl l
```

- **Measured:** code −16 bytes (351 → 335), tables +12; worst frame 0 cycles (348 → 348), mean frame +0.0. 12 bytes of table. Code and table together: 4 bytes less.
- **Aims at:** size
- **Why it is correct:** The tables are stored backwards, so the order of the writes stays the same.
- **What a compiler must know:** As step 25. A shared routine for both chips would cost more than it saves for two short lists; I counted that but did not build it.
- **How often:** often
- **Kind:** data layout
- **Depends on:** nothing

### 27. The next constant is one step away

- **General problem:** Neighbouring constants are loaded one by one, although a register already holds a value next to the new one.
- **Before / after:**

```text
before                      after
   lda #3                      ldx #3
   sta $d027                   stx $d027
   lda #2                      dex
   sta $d028                   stx $d028
   jsr publish                 jsr publish   ; leaves X = 2
   lda #3                      inx
   sta $d015                   stx $d015
```

- **Measured:** code −2 bytes (335 → 333); worst frame 0 cycles (348 → 348), mean frame +0.0. None.
- **Aims at:** size
- **Why it is correct:** DEX and INX give the same constants. The routine always ends with X = 2.
- **What a compiler must know:** Known constants in all three registers, also after a call.
- **How often:** often
- **Kind:** register allocation
- **Depends on:** 23 (for the value after the call)

### 28. Constant tables overlap, and fill the gap before aligned data

- **General problem:** Several small tables, and data with an alignment that leaves a gap or splits the code.
- **Before / after:**

```text
before                               after
reg: 18 04 06 05 01 00               reg: 18 04 06 05 01
val: 00 1b 08 14 00 00 00 00 00 00   val: 00 1b 08 14
(sprite: 00 00 00 ...)               sprite: 00 00 00 ...
```

- **Measured:** code 0 bytes (333 → 333), tables −7; worst frame 0 cycles (348 → 348), mean frame +0.0. 7 bytes of table less. The sprite data moves from $0ac0 to $0b00. The file shrinks from 1196 to 1036 bytes: earlier steps had left a hole of 154 bytes, and only 1 byte of padding is left.
- **Aims at:** size
- **Why it is correct:** Constant bytes may be shared when both readers want the same value. The new sprite address is a multiple of 64 in the same VIC bank, outside the character ROM.
- **What a compiler must know:** All tables involved are read-only and are never written through a pointer. Then it is the "shortest common string" puzzle plus packing around fixed blocks.
- **How often:** sometimes (overlap); often (packing)
- **Kind:** data layout
- **Depends on:** 25, 26

### 29. Move independent work to where the carry is known

- **General problem:** An addition needs CLC only because of where it stands.
- **Before / after:**

```text
before                         after
   ...           ; C unknown   frame:            ; always entered with C = 0
   clc                            lda x
   lda x                          adc step
   adc step
```

- **Measured:** code −1 bytes (333 → 332); worst frame −2 cycles (348 → 346), mean frame −2.0. None.
- **Aims at:** both. It also takes 22 to 24 cycles out of the time between the raster line and the sprite writes.
- **Why it is correct:** The caller enters with C = 0: the win test before it was false, or the BCC was taken. Nothing between the old and the new place reads or writes the enemy. In RAM the enemy is one step ahead during the wait, and nothing looks at it then.
- **What a compiler must know:** No dependency between the moved block and the code it passes, no interrupt that reads the variables, and flag values known at routine entry. If the interrupt draws the object, this is wrong.
- **How often:** sometimes
- **Kind:** whole program (scheduling)
- **Depends on:** 3, 4, 10, 13

### 30. A loop leaves the next start value in the register

- **General problem:** A loop ends with a known index, and the next loop loads that same constant.
- **Before / after:**

```text
before                      after
l: sta $06b3,x              l: sta $06b3,x
   inx                         inx
   cpx #5                      cpx #5
   bne l                       bne l         ; X = 5
...                         ...
   ldx #5                   s: ldy reg,x
s: ldy reg,x
```

- **Measured:** code −2 bytes (332 → 330); worst frame 0 cycles (346 → 346), mean frame +0.0. None.
- **Aims at:** both
- **Why it is correct:** The code between the loops uses only A, so X is still 5.
- **What a compiler must know:** The exit value of a loop counter as a known constant. Choosing the loop direction so that this happens is a small search over neighbouring loops.
- **How often:** often
- **Kind:** register allocation / loop
- **Depends on:** 26

## All steps, sorted by bytes saved

| Step | Technique | Code | Tables | Together | Worst frame |
|---|---|---:|---:|---:|---:|
| 15 | Shift input bits out; clamp by not storing | −14 | 0 | −14 | −4 |
| 03 | Inline functions that have one caller | −11 | 0 | −11 | −20 |
| 08 | Test an event on the only path that can cause it | −10 | 0 | −10 | −14 |
| 23 | Two near copies become a two-pass loop | −12 | 3 | −9 | 31 |
| 19 | A value stays in one register for the whole frame | −9 | 0 | −9 | −4 |
| 10 | An AND of "is at its maximum" becomes one sum | −8 | 0 | −8 | −4 |
| 05 | Value ranges settle carries and ninth bits | −7 | 0 | −7 | −9 |
| 28 | Constant tables overlap, and fill the gap before aligned data | 0 | −7 | −7 | 0 |
| 25 | Hardware set-up from a table | −26 | 20 | −6 | 0 |
| 07 | A variable in lockstep with another one is removed | −6 | 0 | −6 | −7 |
| 18 | The start value joins the countdown | −6 | 0 | −6 | −10 |
| 11 | Freed zero page goes to the most used variable | −5 | 0 | −5 | −4 |
| 12 | A direction flag becomes a signed step | −5 | 0 | −5 | 3 |
| 13 | A searched sequence gives the test and the new value at once | −5 | 0 | −5 | −4 |
| 22 | All live variables in zero page | −5 | 0 | −5 | −5 |
| 26 | A second set-up table | −16 | 12 | −4 | 0 |
| 02 | A call that never returns becomes fall-through | −4 | 0 | −4 | 0 |
| 04 | Enter the loop body half-way for the first pass | −4 | 0 | −4 | −11 |
| 20 | Use what the callee leaves in A; fold tests for zero | −4 | 0 | −4 | −5 |
| 09 | Two flags become one state byte | −3 | 0 | −3 | −4 |
| 14 | Two range tests share one compare | −3 | 0 | −3 | −2 |
| 16 | Edge detection with a history byte | −3 | 0 | −3 | −2 |
| 21 | Two pointers at a fixed distance share one | −3 | 0 | −3 | 0 |
| 01 | Keep the compared constant in the register | −2 | 0 | −2 | 0 |
| 06 | Drop a store of a value that is already there | −2 | 0 | −2 | 0 |
| 24 | Count up to the wrap | −2 | 0 | −2 | 0 |
| 27 | The next constant is one step away | −2 | 0 | −2 | 0 |
| 30 | A loop leaves the next start value in the register | −2 | 0 | −2 | 0 |
| 29 | Move independent work to where the carry is known | −1 | 0 | −1 | −2 |
| 17 | Keep last frame's answer as a history bit | 2 | 0 | 2 | 9 |

Sum: code −178, tables +28, together −150 bytes. The saving of a step depends on the order; 17 costs bytes alone and pays through 18 and 19.

## Final numbers

| | original | `final-size.asm` | `final-speed.asm` |
|---|---:|---:|---:|
| Application code | 508 | 330 | 454 |
| Tables (without the 256 bytes of sprites) | 0 | 28 | 123 |
| Code + tables | 508 | 358 | 577 |
| Program file (without load address) | 1182 | 1036 | 1265 |
| Worst frame, cycles | 414 | 346 | 198 |
| Mean over all reachable cases, cycles | 322.3 | 302.1 | 166.2 |
| Zero page in use | 10 | 9 | 8 |
| Other RAM for variables | 5 | 2 (only written by start-up) | 2 (only written by start-up) |
| Stack | 6 | 4 | 1 |

## The speed version

`final-speed.asm` was written as one program, so only the total is measured. The cycles below are counted from the
instructions, not tested one by one. The set-up code is that of the size version.

| Idea | Counted gain | Price | General rule |
|---|---|---|---|
| One path per situation (rising, above the ledge row, at it, below it, on the floor); each path tests only what can still happen | largest part, 40 to 90 cycles depending on the path | about 100 bytes | Turn repeated tests of the same variable into one decision tree |
| Coordinates from tables indexed by column and row | about 4 to 7 per coordinate | 38 bytes | Table for `a*8+b` when the range is small and the code is hot |
| Limits by table (`lda clamp,y`) | 4 | 30 bytes | Clamp by lookup |
| The patrol as an index 9..0 into tables for x, column and sprite block | about 15 | 30 bytes, 1 variable instead of 2 | A periodic motion is one counter plus tables |
| Straight code for both sprites | about 30 | 25 bytes | Do not reroll hot loops |
| Separate tail for the far right column, with the win test only there | about 10 on all other paths | 60 bytes | Copy the tail when one test decides two things |
| First picture computed in advance | 12 (no JSR/RTS) | about 50 bytes | Evaluate the first call with the known start values |

## The ten things a compiler should learn first

1. **Whole-program ranges and relations between small variables (5, 6, 7, 9, 10, 14).** Most of the other steps rest on them. The
   state space of game variables is often small enough to explore completely.
2. **Inline single-caller functions, then allocate registers over the whole loop (3, 19, 15).** The function borders hid
   almost everything else.
3. **Reroll near-identical code into a loop, and place variables to fit it (23).** The largest code saving after the tables, and two or
   more sprites or voices occur in nearly every game. For size only.
4. **Constant device writes as tables, with a "does it react to reads" list per register (25, 26, 28).** Easy to prove and present in
   every program.
5. **Known register and flag contents everywhere: constants, loop exits, after calls (1, 20, 24, 27, 30).** Each case is 1 to 3
   bytes, but they are everywhere, and they are cheap to prove.
6. **Move a test to the only path that can make it true (8).** Saves a variable, code and time together.
7. **Jump threading for counters and flags (18).** Common in jumps and timers.
8. **Choose the encoding of flags and small states (9, 12, 16).** 0/1 is rarely the best choice on this CPU; N, V and "the value I already have
   in A" are free.
9. **Fold "all must be zero" and "all at the maximum" (20, 10).** Local, once the ranges are known.
10. **Assign zero page again after each round, and pack code around aligned data (11, 22, 28).** Costs nothing at run time.

A small search tool as in step 13 belongs in the compiler's workshop, to find new rules, not in every build.

## What not to build in

- **The exact sequence of step 13.** It fits the values 18..23 and nothing else. The search is general, the result is not.
- **Letting an illegal value live on in a register (19) and the leftover `$fb` (20)** without a proof for each use. A small change in the
  source breaks them silently. With the reload they cost 2 bytes each and are safe.
- **Dropping the SEC in step 18.** It rests on a chain of facts over several frames. 1 byte is not worth that.
- **History bits for a computed answer (17).** The gain depends on the final shape of the code; alone it was a loss.
- **Data tables that overlap with the picture data of a sprite (28).** Fine inside one build, but it breaks when the art is loaded
  separately or changed at run time.
- **Using constants in ROM or in the KERNAL's zero page as data.** I looked at this idea and did not use it: other ROM versions break it.

## Tried and rejected

- **Both rows in one loop (changes store order).** `rejected/two-fills-share-one-loop-CHANGES-STORE-ORDER.asm` is tested and has 331
  bytes, against 330 without it. It saves 1 byte in the loops but destroys the start value that step 30 uses.
- **A shorter wall check or ground test.** I searched all sequences up to 4 bytes for the wall check, and one instruction plus a shared
  2-byte test for the ground test. Nothing was found within those limits.

## Ideas for the start-up code (counted, not built or tested)

- The start-up code has 406 bytes. **318 of them save the machine state to RAM, and nothing in the listing ever reads it back**,
  because `main` never returns. A compiler that knows this can drop them and 58 bytes of RAM.
- The start-up code writes eight VIC registers that `main` writes again at once with the same values. One of the two is
  enough if the platform contract allows it.
- Two variables that no longer exist (`notePlaying`, `animationFrame`) are still cleared: 6 bytes.
- If start values may change, storing "column + 3" would save the `adc #3` in the sprite loop (2 bytes).

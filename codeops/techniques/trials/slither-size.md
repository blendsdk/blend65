# From 1,419 to 322 bytes: what a hand rewrite teaches a compiler

> **Verified by someone else, 2026-12-24.** The lead reran the original and steps 8, 16, 22, 24, 37, 41 and the
> strict variant in a second simulator with 100 new inputs, 25 of them off screen. Steps 8 to 24 and the strict
> variant matched in memory, stack pointer, decimal flag, and the order of all input reads and all array stores.
> Step 37 matched except for the order and number of array stores, as marked. Step 41 differed only outside its
> input contract. The strict variant has not run in VICE. "How often" is the author's estimate.

## Result

| | Now | Goal | Every function kept (step 24) | Whole program, any input (step 37) | With input contracts (step 41) |
|---|---:|---:|---:|---:|---:|
| Application code | 1,419 | 790 | **597** | **322** | **300** |
| Constant tables | 0 | 73 | 0 | 0 | 0 |
| Variables and temporaries | 40 | 18 | **10** | **2** | **2** |
| of which zero page | 6 | 2 | **2** | **2** | **2** |
| Cycles before `inputsReady` | 99,019 | - | 99,031 | 95,126 | 95,126 |
| Cycles after it, average | 120,299 | - | 108,423 | 107,628 | 107,140 |

Both goals are met, and already with every source function kept as a real, called function.
The code drops below 790 bytes at step 16.

An extra variant, `variants/strict-3-registers.asm`, keeps **every single store to the arrays in the original
order**, zeros included, and accepts any input: 400 bytes of code, a 14-byte table, 3 bytes of RAM and 2 of zero page.

## How to read the numbers

- Bytes are counted from `main` to `restore`, from the assembler's symbol list.
- Variables are the addresses that the application code really uses. In the original I count 39: 6 in zero page and
  33 in RAM. The fortieth byte is reserved but never used.
- The stack is not included. The original goes 4 bytes deep below `main`, step 24 goes 6 and step 37 goes 2.
- Average cycles leave out one thing: a taken branch that crosses a page border costs 1 extra. That depends on where the
  code happens to land. It matters: in step 2 a fill loop happens to lie across such a border, which costs 7,999 extra
  cycles. **A compiler should place hot loops so that their branch stays inside one page.**
- "Worst case" is the slowest of the tested inputs, page crossings included. It is not a proven upper bound.
- The goal of this rewrite is `size`. Loaded bytes go from 2,088 to 1,266 (step 24), 991 (step 37) and 969 (step 41).
- Zero page is $02/$03 only. No step needs more zero page than the listing already used.
- "How often" is my estimate as a game programmer, not a count over real programs.
- All steps are cumulative. A saving therefore depends on what was done before it.
- In code samples `a / b` means two instructions on one line. `(ptr)` is the pointer in $02/$03.


## Part 1: every source function stays a real, called function

### 1. Drop code after something that never comes back

`steps/01-noreturn.asm`

**General problem.** A function ends in an endless loop, or in a call to a function that never returns. Everything after it is unreachable. A second, identical `rts` is the same kind of waste.

**Before / after**

```asm
; before                   | ; after
jsr completed              | jsr completed
jmp restore                |
...                        | ...
completed: jmp completed   | completed: jmp completed
  rts                      |
```

**Bytes and cycles.** -5 bytes (1419 → 1414); 0 cycles on average, 0 in the worst case; memory unchanged.

**Why it is correct.** `while (true) {}` has no exit, so no path reaches the next instruction. A branch to an extra `rts` can go to the `rts` that is already there.

**What a compiler must know.** The control-flow graph, plus one fact per function: "never returns". It is wrong if the function can still leave through a `break`, or if someone enters the dead code by address.

**How often.** Often: every game has a main loop that never ends.

**Kind.** Whole program (small).

**Depends on.** Nothing. It pays off more if the start-up code uses it too (see the end).

### 2. Do not reload what is still in the register

`steps/02-reload-after-store.asm`

**General problem.** A value is stored and then loaded again from the same place, often through a temporary that nobody else reads.

**Before / after**

```asm
; before             | ; after
adc #1               | adc #1
cld                  | cld
sta $02              | sta score
lda $02              | tax
sta score            | bne done
lda $02              |
bne done             |
```

This step also builds the constant record directly in place instead of through six temporaries, and drops a second `ldy #0`.

**Bytes and cycles.** -64 bytes (1414 → 1350); -77 cycles on average, +7,917 in the worst case; memory unchanged.

**Why it is correct.** `sta` does not change A, so A still holds the value. The temporary is never read again and disappears. **Note the `tax`:** on the NMOS 6502 the Z flag is not valid after a decimal `adc` (99+1 gives A=0 but Z=0). The reload used to repair Z; `tax` does that in one byte.

**What a compiler must know.** Which value each register holds, which temporaries are dead, and whether a removed load was also setting flags. It is wrong for volatile addresses, and for decimal results when the flag repair is forgotten.

**How often.** Often: in every routine that goes through temporaries.

**Kind.** Local peephole.

**Depends on.** Nothing. Later steps assume the temporaries are gone.

### 3. `condition ? 1 : 0` of a boolean is the boolean

`steps/03-boolean-diamond.asm`

**General problem.** A value that is already 0 or 1 is turned into a branch and then back into 0 or 1.

**Before / after**

```asm
; before             | ; after
jsr isOccupied       | jsr isOccupied
beq no               | sta result
jmp yes              |
no: lda #0           |
  sta tmp            |
end: lda tmp         |
  sta result         |
...                  |
yes: lda #1          |
  sta tmp            |
  jmp end            |
```

**Bytes and cycles.** -55 bytes (1350 → 1295); -47 cycles on average, -8,024 in the worst case; RAM 33 → 31.

**Why it is correct.** The function returns exactly 0 or 1 in A. Selecting 1 for 1 and 0 for 0 changes nothing.

**What a compiler must know.** That the value is a normalized boolean (only 0 or 1), and that both arms have no other effect. It is wrong if "true" can be any non-zero byte.

**How often.** Often: flags stored in tables, shown on screen or returned from functions.

**Kind.** Local peephole.

**Depends on.** Nothing.

### 4. Do not turn a byte into 0/1 if it is only tested for zero

`steps/04-truth-without-normalizing.asm`

**General problem.** `peek(x) != 0` is stored as a boolean, and the only use is `if (flag)`.

**Before / after**

```asm
; before             | ; after
lda inputs           | lda inputs
cmp #1               | sta up
lda #0               |
adc #0               |
sta up               |
```

**Bytes and cycles.** -24 bytes (1295 → 1271); -24 cycles on average, +184 in the worst case; memory unchanged.

**Why it is correct.** Every reader only asks "zero or not". The raw byte gives the same answer.

**What a compiler must know.** All uses of the stored value: each must be a zero test. It is wrong as soon as one use stores it as a number, compares it with 1 or with another boolean, or passes it to a function that does.

**How often.** Often: joystick bits, sprite-active flags, collision registers.

**Kind.** Data layout (representation).

**Depends on.** Needs the list of all uses, across the call. Independent of the order.

### 5. Keep a constant in a register that nobody needs

`steps/05-zero-in-idle-register.asm`

**General problem.** The same constant is loaded again and again between other stores. The usual case is the high byte 0 of a small value stored as a word.

**Before / after**

```asm
; before             | ; after
lda low              | ldx #0        ; once
sta word             | lda low
lda #0               | sta word
sta word+1           | stx word+1
; ... 20 times       |
```

**Bytes and cycles.** -36 bytes (1271 → 1235); -36 cycles on average, -76 in the worst case; memory unchanged.

**Why it is correct.** X is free in this whole stretch, and none of the called functions changes X. So the zero survives the calls.

**What a compiler must know.** Which registers each function changes (computed from its real code, not from a fixed convention). It is wrong if a callee uses X, directly or deeper down.

**How often.** Often: score, coordinates, table setup, clearing SID or VIC registers.

**Kind.** Register allocation + calling convention.

**Depends on.** Steps 2 and 3 first: they free the registers. To make it work the decimal routine had to use Y instead of X.

### 6. Range knowledge removes the shift guard

`steps/06-shift-count-already-masked.asm`

**General problem.** A variable shift checks for a count of 8 or more, although the count was just limited with `& 7`.

**Before / after**

```asm
; before                    | ; after
ldy #0        ; high byte   | and #7
bne too_big                 | tax
ldx count                   | lda #$80
lda #$80                    | cpx #0
cpx #8                      |
bcs too_big                 |
```

**Bytes and cycles.** -16 bytes (1235 → 1219); -24 cycles on average, -23 in the worst case; memory unchanged.

**Why it is correct.** `x & 7` is never 8 or more, so the "result is 0" path cannot run.

**What a compiler must know.** The value range of the count. It is wrong when the mask is missing or larger than 7.

**How often.** Often: all bitmap and character-pixel code uses `$80 >> (x & 7)`.

**Kind.** Local (value range).

**Depends on.** Nothing.

### 7. Build an address directly in the pointer, with the base added in

`steps/07-address-in-place-base-folded.asm`

**General problem.** `base + a + b` is first computed in a RAM temporary, then copied to a zero-page pointer, and the base is added in a separate addition.

**Before / after**

```asm
; before             | ; after
lda #$40             | lda #<(bitmap+320)
clc                  | clc
adc tile             | adc tile
sta tmp              | sta ptr
lda #$01             | lda #>(bitmap+320)
adc tile+1           | adc tile+1
sta tmp+1            | sta ptr+1
lda tmp              |
sta ptr              |
lda tmp+1            |
clc                  |
adc #>bitmap         |
sta ptr+1            |
```

**Bytes and cycles.** -103 bytes (1219 → 1116); -9,724 cycles on average, -9,725 in the worst case; memory unchanged.

**Why it is correct.** Addition modulo 65536 may be regrouped: `bitmap + 320` is known at build time. The sum can go straight to the pointer, because the pointer is not one of the inputs.

**What a compiler must know.** The base address (or a symbol the assembler fills in), and that the target does not overlap a source that is still to be read. Adding only a page number works only when the base is page-aligned.

**How often.** Often: every indexed access with a 16-bit index: screens, maps, bitmaps.

**Kind.** Local (address arithmetic).

**Depends on.** Nothing. Steps 8, 13 and 15 build on it.

### 8. Write a result directly to where it has to end up

`steps/08-result-straight-into-its-home.asm`

**General problem.** A function fills temporaries, copies them to its result, and the result is reached through a pointer although every caller passes the same address.

**Before / after**

```asm
; before             | ; after
adc #1               | adc #1
sta tmp              | sta q
lda p+1              | lda p+1
adc #0               | adc #0
sta tmp+1            | sta q+1
lda tmp              |
ldy #0               |
sta (dest),y         |
lda tmp+1            |
iny                  |
sta (dest),y         |
```

**Bytes and cycles.** -109 bytes (1116 → 1007); -770 cycles on average, -958 in the worst case; zero page 6 → 5, RAM 31 → 26.

**Why it is correct.** There is only one possible destination, so its address is a constant. Nothing reads the destination while it is being written, so no temporary is needed.

**What a compiler must know.** All callers and the address they pass; that source and destination do not overlap (`p = next(p)` would); that nobody sees a half-written result. It is wrong if a new caller passes something else. Then you need a second copy of the function, or the pointer.

**How often.** Often: functions that return a struct, such as a position, box or speed.

**Kind.** Calling convention.

**Depends on.** After step 7. The biggest single step here.

### 9. Copy everything, then change only what differs

`steps/09-copy-then-adjust.asm`

**General problem.** Every arm of an `if` builds the complete result, although the arms differ in only one field.

**Before / after**

```asm
; before                     | ; after
up:   lda p / sta q          |       ldx #2
      lda p+1 / sta q+1      | copy: lda p,x
      lda p+2 / sec          |       sta q,x
      sbc #1 / sta q+2       |       dex
      rts                    |       bpl copy
down: ... the same with +1   |       ...
left: ...                    | up:   dec q+2
right: ...                   |       rts
```

**Bytes and cycles.** -57 bytes (1007 → 950); +18 cycles on average, +17 in the worst case; memory unchanged.

**Why it is correct.** The unchanged fields are equal in every arm, so one shared copy will do. Adding or subtracting 1 in place is `inc` or `dec`. For a word: `inc low / bne / inc high`, and `lda low / bne / dec high / dec low`.

**What a compiler must know.** That the arms write equal values to the other fields and have no volatile accesses in between. `inc`/`dec` do not set C and write memory twice, so they are wrong on hardware registers.

**How often.** Often: movement, object updates, state changes.

**Kind.** Local (moving common code) + instruction choice.

**Depends on.** Step 8: the destination must be a fixed address.

### 10. A row of equal steps becomes a loop

`steps/10-byte-copy-loops-and-search-loop.asm`

**General problem.** Consecutive bytes are copied one by one. Or an `if` chain tests consecutive bytes and returns 0, 1, 2, 3.

**Before / after**

```asm
; before             | ; after
lda sample           |       ldx #0
bne ret0             | next: lda sample,x
lda sample+1         |       bne found
bne ret1             |       inx
...                  |       cpx #4
ret0: lda #0         |       bne next
  rts                |       ...
ret1: lda #1         | found: txa
  rts                |       rts
```

**Bytes and cycles.** -37 bytes (950 → 913); +65 cycles on average, +83 in the worst case; memory unchanged.

**Why it is correct.** The tested position equals the returned number, so the index is the answer. The loop runs upward, so volatile reads keep their order.

**What a compiler must know.** That addresses and results run in equal steps. A break-even rule: a copy loop costs about 13 bytes, separate copies 6 bytes each, so from 3 bytes on it wins on size. It is always slower.

**How often.** Often for copies, sometimes for `if` chains.

**Kind.** Loop.

**Depends on.** Step 4, because the raw bytes are tested directly.

### 11. Pass small arguments in a register

`steps/11-arguments-in-registers.asm`

**General problem.** The caller puts one byte in memory and the callee loads it from there.

**Before / after**

```asm
; before             | ; after
sta $02              | tay
jsr f                | jsr f
...                  | ...
f: ...               | f: ...
  lda $02            |   tya
```

**Bytes and cycles.** -2 bytes (913 → 911); -3 cycles on average, -3 in the worst case; memory unchanged.

**Why it is correct.** Y is free on both sides and survives until it is used.

**What a compiler must know.** All callers, and that the callee does not need the register for something else first.

**How often.** Often: nearly every small function.

**Kind.** Calling convention.

**Depends on.** The register use of steps 5 and 10.

### 12. Test the loop at the bottom, and only as much as needed

`steps/12-loop-test-at-bottom.asm`

**General problem.** The loop tests at the top, jumps back at the end, and compares a whole word.

**Before / after**

```asm
; before             | ; after
loop: lda i          | body: ...
  cmp #<8000         |   ...          ; A = i+1
  lda i+1            |   cmp #>8000
  sbc #>8000         |   bne body
  bcc body           |   rts
  rts                |
body: ...            |
  jmp loop           |
```

**Bytes and cycles.** -28 bytes (911 → 883); -2,853 cycles on average, -2,853 in the worst case; memory unchanged.

**Why it is correct.** The first test is always true because the start value is known. And of all values the counter takes, only the last one has high byte $1F, so one byte decides.

**What a compiler must know.** Start, step and end as constants. The one-byte test needs a check that no earlier value has that high byte. It is wrong if the loop body changes the counter.

**How often.** Often: nearly every loop.

**Kind.** Loop.

**Depends on.** Nothing.

### 13. Let the pointer itself be the loop variable

`steps/13-pointer-as-loop-variable.asm`

**General problem.** The loop keeps an index and calculates `base + index` again on every round.

**Before / after**

```asm
; before             | ; after
lda band             | inc ptr
clc                  | lda ptr
adc scan             | and #7
sta ptr              | bne same_band
lda band+1           |
adc #>bitmap         |
sta ptr+1            |
...                  |
inc scan             |
```

**Bytes and cycles.** -32 bytes (883 → 851); -5,402 cycles on average, -5,400 in the worst case; RAM 26 → 24.

**Why it is correct.** Index and pointer always differ by the same constant, so one of them is enough. The far edge (+312) is one page further (`inc ptr+1`) with Y=56. A band starts at a multiple of 64, so `inc ptr` cannot overflow inside a band.

**What a compiler must know.** That the index has no other use after the loop, and the alignment of the start address. It is wrong for a base that is not aligned: then `inc ptr` needs a carry.

**How often.** Often: drawing screens, maps, bitmaps.

**Kind.** Loop (strength reduction).

**Depends on.** Steps 7 and 12. Step 24 replaces it for size; for speed this one stays the better choice.

### 14. Split a loop of 257 to 512 steps into two byte loops

`steps/14-word-index-split-into-two-byte-loops.asm`

**General problem.** A word counter runs just past 255, and every round pays for 16-bit address arithmetic.

**Before / after**

```asm
; before             | ; after
lda #<(line)         | l1: lda #$ff
clc                  |   sta line,x
adc tile             |   txa / clc / adc #8 / tax
sta ptr              |   bne l1       ; 0..255
lda #>(line)         | l2: lda #$ff
adc tile+1           |   sta line+256,x
sta ptr+1            |   ...
lda #$ff             |   cpx #64 / bne l2
sta (ptr),y          |
```

**Bytes and cycles.** -37 bytes (851 → 814); -2,210 cycles on average, -2,212 in the worst case; RAM 24 → 22.

**Why it is correct.** With a fixed base `sta base,x` needs no pointer. X runs through 0..255, then a second loop does the rest from base+256. The order of the stores stays the same.

**What a compiler must know.** A fixed base address and fixed bounds. The step must divide 256, otherwise X does not land on 0. It is wrong if the base is a parameter that differs per call.

**How often.** Often: 320 columns, 1000 screen cells, 512-byte tables.

**Kind.** Loop.

**Depends on.** Step 12. Step 34 merges the two loops again.

### 15. Let `(ptr),y` do part of the addition

`steps/15-low-address-bits-in-y.asm`

**General problem.** Address = row + column + remainder, all three added with 16-bit additions, and then used with Y=0.

**Before / after**

```asm
; before             | ; after
lda y                | lda y
and #7               | and #7
clc                  | tay
adc ptr              | ...
sta ptr              | lda (ptr),y
lda ptr+1            |
adc #0               |
sta ptr+1            |
ldy #0               |
lda (ptr),y          |
```

**Bytes and cycles.** -17 bytes (814 → 797); -40 cycles on average, -37 in the worst case; RAM 22 → 21.

**Why it is correct.** The addressing mode adds Y with the carry included. That is the same sum. The row part changes to `lsr / ror ptr / lsr / ror ptr`: row*64 and row/4 in one go. After it, C is certainly 0, so `clc` can go.

**What a compiler must know.** That one part of the sum fits in a byte, and that Y stays free until the access. The full 16-bit address remains correct, also for coordinates outside the screen.

**How often.** Often: any tile, sprite or bitmap address.

**Kind.** Local (address arithmetic) + register allocation.

**Depends on.** Step 7. The mask function must not touch Y.

### 16. Keep the value in A and use memory as the operand

`steps/16-commutative-operand-order.asm`

**General problem.** `memory op value` first parks the value in a temporary.

**Before / after**

```asm
; before             | ; after
sta tmp              | ora (ptr),y
lda (ptr),y          |
ora tmp              |
```

**Bytes and cycles.** -8 bytes (797 → 789); -12 cycles on average, -15 in the worst case; zero page 5 → 4.

**Why it is correct.** AND, OR, XOR and addition give the same result in either order.

**What a compiler must know.** That the operation is commutative, and that memory is still read exactly once. It does not work for subtraction and comparison.

**How often.** Often: every mask on a bitmap or register.

**Kind.** Local peephole.

**Depends on.** Step 15 (Y is already set). Here the code drops below 790 for the first time.

### 17. Make a single-bit mask with `sec / ror`

`steps/17-mask-by-rotating-carry.asm`

**General problem.** `$80 >> n` needs a separate path for n = 0.

**Before / after**

```asm
; before             | ; after
tax                  | tax
lda #$80             | lda #0
cpx #0               | sec
beq done             | l: ror
l: lsr               |   dex
  dex                |   bpl l
  bne l              |
done:                |
```

**Bytes and cycles.** -3 bytes (789 → 786); +10 cycles on average, +10 in the worst case; memory unchanged.

**Why it is correct.** The first `ror` moves the carry into bit 7. The loop runs n+1 times, so it is also right for n = 0.

**What a compiler must know.** That n is at most 127 (here 7). An 8-byte table is faster: `lda bit,x`, 3 bytes per use plus 8 bytes once.

**How often.** Often: bitmap games, sprite-enable masks.

**Kind.** Local (idiom).

**Depends on.** Step 6.

### 18. Two functions that start the same share that start

`steps/18-shared-prefix-becomes-one-function.asm`

**General problem.** `mark` and `test` both calculate the address and then the mask, each with two calls.

**Before / after**

```asm
; before             | ; after
mark: jsr address    | mark: jsr locate
  jsr mask           |   ora (ptr),y
  ora (ptr),y        | test: jsr locate
test: jsr address    |   and (ptr),y
  jsr mask           |
  and (ptr),y        |
```

**Bytes and cycles.** -9 bytes (786 → 777); -28 cycles on average, -28 in the worst case; memory unchanged.

**Why it is correct.** Both helpers always run one after the other. Merged, they can share `x & 7`: `and #7 / tax / eor x` then gives the high bits of x for free.

**What a compiler must know.** That the calls always come as a pair, with nothing in between that changes the inputs. The combined function returns three things: pointer, Y and A.

**How often.** Often: read/write pairs on maps, screens, bitmaps.

**Kind.** Whole program (combining functions).

**Depends on.** Steps 15 to 17.

### 19. Two functions that differ in one constant share their body

`steps/19-two-functions-one-tail.asm`

**General problem.** Two functions fill the same record with nearly the same constants.

**Before / after**

```asm
; before                       | ; after
init: ... 8 stores, phase 0    | init: lda #0
  rts                          |   beq fill
start: ... 8 stores, phase 1   | start: lda #1
  rts                          | fill: sta phase
                               |   ... 7 stores
                               |   rts
```

**Bytes and cycles.** -31 bytes (777 → 746); +3 cycles on average, +3 in the worst case; memory unchanged.

**Why it is correct.** Only the phase differs, so it becomes an input in A. The order of stores to a private record cannot be seen by anyone.

**What a compiler must know.** That the bodies are equal apart from one constant, and that no interrupt reads the record halfway. If one does, the order (phase last) must stay.

**How often.** Often: init/reset pairs, spawning enemies.

**Kind.** Whole program (combining functions).

**Depends on.** Step 2.

### 20. A long repeated block becomes one function with an index

`steps/20-repeated-store-run-becomes-a-loop-function.asm`

**General problem.** The same row of fields is written twice, each time to a different place.

**Before / after**

```asm
; before                   | ; after
lda state / sta out+16     | ldx #16
stx out+17                 | jsr show
lda state+1 / sta out+18   | ...
... 20 more, and again     | ldx #38
    for out+38             | jsr show
```

**Bytes and cycles.** -92 bytes (746 → 654); +364 cycles on average, +364 in the worst case; memory unchanged.

**Why it is correct.** The two blocks differ only by a fixed distance in the target. With `sta out,x` that distance is the index.

**What a compiler must know.** That both blocks have equal shape and equal sources, and that the loop writes in the same order. The two-byte field needs an exception inside the loop.

**How often.** Often: showing score and lives, two players, sprite records.

**Kind.** Whole program (outlining).

**Depends on.** Step 5. In this program step 26 replaces it again.

### 21. The same operation on consecutive bytes becomes a loop

`steps/21-same-update-on-consecutive-bytes.asm`

**General problem.** Low, middle and high are each increased with their own copy of the code.

**Before / after**

```asm
; before                     | ; after
lda s / sed / clc / adc #1   |      ldy #$fd
cld / sta s / bne end        | l:   lda s-$fd,y
lda s+1 / sed / clc ...      |      sed / clc / adc #1 / cld
lda s+2 / ...                |      sta s-$fd,y
                             |      cmp #0 / bne end
                             |      iny / bne l
```

**Bytes and cycles.** -19 bytes (654 → 635); +6 cycles on average, +26 in the worst case; memory unchanged.

**Why it is correct.** The three blocks are equal and stand next to each other in memory. Counting from $FD up to 0 saves the `cpy #3`.

**What a compiler must know.** Equal bodies and consecutive addresses. The `s-$fd` base is read across a page border, which causes one extra read of a wrong address by the CPU. That is harmless in RAM, but not on hardware registers.

**How often.** Often: score, timers, multi-byte numbers.

**Kind.** Loop.

**Depends on.** Step 2.

### 22. Two identical fills become one function

`steps/22-same-fill-twice-one-function.asm`

**General problem.** The same memory is cleared in two places, each with its own loop.

**Before / after**

```asm
; before                  | ; after
main:  ... 24-byte fill   | main:  jsr clear
reset: ... 24-byte fill   | reset: jsr clear
                          | clear: ... 24-byte fill
                          |   rts
```

**Bytes and cycles.** -17 bytes (635 → 618); +24 cycles on average, +31 in the worst case; zero page 4 → 2.

**Why it is correct.** Same address, same length, same value. `clear` always ends with A=0 and Y=0; the code after it uses that.

**What a compiler must know.** Equality after register and pointer names are made equal (they used $04/$05 and $02/$03). Break-even: from 8 bytes on, for two uses.

**How often.** Often: clearing the screen, resetting tables.

**Kind.** Whole program (outlining).

**Depends on.** Nothing. It also frees two bytes of zero page.

### 23. Give values that never live at the same time the same memory

`steps/23-share-storage-of-values-not-alive-together.asm`

**General problem.** Every variable has its own bytes, although one is long finished when the next begins.

**Before / after**

```asm
; before              | ; after
sample = v      ; 4   | sample = v
p      = v+4    ; 3   | p      = v
q      = v+7    ; 3   | q      = v+3
score  = v+10   ; 3   | score  = v
state  = v+13   ; 8   | state  = v
```

**Bytes and cycles.** 0 bytes (stays 618); 0 cycles on average, 0 in the worst case; RAM 21 → 8.

**Why it is correct.** `sample` is finished before `p` is written; `p` and `q` before `score`; `score` before `state`.

**What a compiler must know.** The lifetime of each variable, including during calls and in interrupts. It is wrong for variables whose address is kept somewhere.

**How often.** Often: this is the core of static frame allocation.

**Kind.** Data layout.

**Depends on.** Last in this group: the earlier steps shorten the lifetimes. Saves no bytes, but does save RAM.

### 24. In size mode, call the existing address function inside the loop

`steps/24-reuse-address-function-in-the-loop.asm`

**General problem.** A drawing loop keeps its own pointer arithmetic while a function that calculates that address already exists.

**Before / after**

```asm
; before                     | ; after
same: ldy #0 / ...           | side: jsr rowAddress ; keeps X
  inc ptr / lda ptr          |   ...
  and #7 / bne same          |   inx
  lda ptr / clc / adc #$38   |   txa
  sta ptr / lda ptr+1        |   cpx #200
  adc #1 / sta ptr+1         |   bne side
  cmp #$9f / bne same        |
```

**Bytes and cycles.** -21 bytes (618 → 597); +8,896 cycles on average, +8,889 in the worst case; memory unchanged.

**Why it is correct.** The function gives the row address for any y. It leaves X alone, so X can be the loop counter. The order of the stores stays the same.

**What a compiler must know.** That the pointer sequence equals the function's result for y = 8..199, and that the function does not change X. This is hard to recognize; easier is to choose it when the source itself is written with `y`.

**How often.** Sometimes: size-optimized drawing code.

**Kind.** Loop + calling convention.

**Depends on.** Step 18. **Slower:** only for size, never in a drawing routine that must be fast.

## Part 2: whole-program steps, without assumptions about the input

### 25. Put functions with one call inside the caller

`steps/25-inline-functions-called-once.asm`

**General problem.** A function has one call site and still pays for `jsr`, `rts` and fixed argument places.

**Before / after**

```asm
; before             | ; after
jsr mark             | jsr locate
...                  | ora (ptr),y
mark: jsr locate     | sta (ptr),y
  ora (ptr),y        |
  sta (ptr),y        |
  rts                |
```

**Bytes and cycles.** -27 bytes (597 → 570); -103 cycles on average, -99 in the worst case; memory unchanged.

**Why it is correct.** One call means one copy: the code does not grow. At least the `jsr` (3) and the `rts` (1) disappear.

**What a compiler must know.** The number of calls after everything unreachable is gone. Early `rts` instructions turn into jumps and can cost bytes back.

**How often.** Often: program structure in modern source code.

**Kind.** Whole program.

**Depends on.** After phase 1. It mainly opens the door for steps 26 to 32.

### 26. A record that only ever holds known values needs no memory

`steps/26-object-with-only-constant-values-disappears.asm`

**General problem.** Fields get constants, a check reads them, and then they are copied out.

**Before / after**

```asm
; before             | ; after
jsr initState        | ldy #0
ldx #16              | sty out+16
jsr show             | ...
...                  | lda #1
lda state / bne no   | sta out+19
...                  | lda #$60
jsr startRound       | sta out+20
```

**Bytes and cycles.** -16 bytes (570 → 554); -558 cycles on average, -557 in the worst case; RAM 8 → 6.

**Why it is correct.** After merging, the compiler can see every write to the record. Each read has one known value; `phase == WAITING` is always true.

**What a compiler must know.** All writes and reads of the object, no pointer to it that escapes, and no interrupt that uses it. **This is large here because the program is a test:** in a real game the player changes the state.

**How often.** Rare for a whole game state, often for single fields and settings.

**Kind.** Whole program (constant propagation).

**Depends on.** Step 25. Without step 31 it only gives a little, because every zero is still written separately.

### 27. Remember "already found" by where you are, not in a variable

`steps/27-first-hit-kept-in-control-flow.asm`

**General problem.** All inputs must be read (volatile), but only the first non-zero one counts.

**Before / after**

```asm
; before                | ; after
read 4 bytes into RAM   | a: iny / lda in,y
then search the RAM     |   cpy #4 / beq done
                        |   tax / beq a
                        |   tya / tax      ; found
                        | b: iny / lda in,y ; only read
                        |   cpy #4 / bne b
                        |   txa
                        | done:
```

**Bytes and cycles.** -8 bytes (554 → 546); -27 cycles on average, -55 in the worst case; memory unchanged.

**Why it is correct.** Loop a means "nothing found yet", loop b means "found, read the rest". Both read each address once and in order. At `cpy #4` A holds the fifth input: exactly the default value.

**What a compiler must know.** That the reads may not be skipped or repeated, and that nothing else happens between them.

**How often.** Rare in this form. The simple variant, stop at the first hit, is common.

**Kind.** Loop (splitting by state).

**Depends on.** Steps 10 and 25. Saves 4 bytes of RAM as well.

### 28. Calculate the same address once

`steps/28-same-address-computed-once.asm`

**General problem.** Two operations after each other use the same element: `a[i] |= m` and then `a[i] & m`.

**Before / after**

```asm
; before             | ; after
jsr locate           | jsr locate
ora (ptr),y          | pha
sta (ptr),y          | ora (ptr),y
jsr locate           | sta (ptr),y
and (ptr),y          | pla
                     | and (ptr),y
```

**Bytes and cycles.** -5 bytes (546 → 541); -140 cycles on average, -164 in the worst case; memory unchanged.

**Why it is correct.** Position, pointer and Y do not change between the two. Only the mask is lost from A, so it goes on the stack for a moment. Memory is read again, so this stays correct for addresses outside the bitmap.

**What a compiler must know.** That the store does not change the inputs of the calculation. The compiler's own variables count as unreachable for the store.

**How often.** Often: read, change and test on maps and screens.

**Kind.** Local (common subexpression).

**Depends on.** Steps 18 and 25. With one use left, `locate` moves into the caller.

### 29. Use the carry as the loop's "still to do" flag

`steps/29-state-machine-in-the-carry.asm`

**General problem.** A multi-byte increase stops early, but all bytes must be read and written.

**Before / after**

```asm
; before                     | ; after
read 3 bytes into RAM        | l: lda in,x
increase them in a loop      |   bcs keep     ; done
copy 3 bytes to the result   |   sed / adc #1 / cld
                             |   cmp #1       ; C=0 if A=0
                             | keep: sta out,y
                             |   iny / iny / inx
                             |   bne l
```

**Bytes and cycles.** -38 bytes (541 → 503); +6 cycles on average, -30 in the worst case; memory unchanged.

**Why it is correct.** C=0 means "add one more". `cmp #1` leaves C clear exactly when the result is 0, which is the condition in the source. This also holds for invalid decimal digits, where the hardware carry would give another answer. `iny`, `inx` and `sta` leave C alone.

**What a compiler must know.** Which instructions change C, and that storing the result can move to the same loop. It is wrong once an addition or comparison is placed in the loop.

**How often.** Sometimes: score, clocks, long counters.

**Kind.** Loop + flags.

**Depends on.** Steps 21 and 25.

### 30. Do not store a zero that is already there

`steps/30-zero-already-in-memory.asm` · **changes store order**

**General problem.** Memory was just cleared and gets another explicit zero.

**Before / after**

```asm
; before             | ; after
clear out[]          | clear out[]
...                  | ...
lda #0               |
sta out+1            |
```

**Bytes and cycles.** -10 bytes (503 → 493); -12 cycles on average, -12 in the worst case; memory unchanged. Without this step the code stays at 503 bytes; with it, 493.

**Why it is correct.** Between the clear and this point nothing wrote to these bytes: the called function is empty and only `inputs` is filled from outside.

**What a compiler must know.** Memory contents per address, and what every call and store in between can hit. **It is only safe before the pixel store:** that store has an unchecked index and may hit any address.

**How often.** Often: initialization after a clear.

**Kind.** Whole program (known memory).

**Depends on.** Nothing. Removes stores.

### 31. Clear a block once, then write only the bytes that are not zero

`steps/31-clear-the-block-then-write-the-exceptions.asm` · **changes store order**

**General problem.** A block gets mostly zeros and a few other values, all with separate stores.

**Before / after**

```asm
; before             | ; after
sty out+16           |   lda #0
sty out+17           |   ldx #45
sty out+18           | l: sta out+6,x
lda #1               |   dex / bpl l
sta out+19           |   ...
lda #$60             |   inc out+19
sta out+20           |   sty out+20   ; $60
sty out+21           |   stx out+22   ; 2
... 36 stores        |
```

**Bytes and cycles.** -103 bytes (493 → 390); +310 cycles on average, +311 in the worst case; memory unchanged. Without this step the code stays at 493 bytes; with it, 390.

**Why it is correct.** A clear loop costs 8 to 10 bytes and replaces every store of zero. On a byte that is known to be 0, `inc` is a store of 1 in 3 bytes. $60 and 2 stay in Y and X. The clear comes after the pixel store, so it also repairs a hit from outside the screen, just like the original.

**What a compiler must know.** That nobody looks at the block between the clear and the final value (interrupt, volatile). From about 4 zeros on it wins on size.

**How often.** Often: filling records, sprite and SID tables.

**Kind.** Data layout / store combining.

**Depends on.** Steps 26 and 30. The largest step in phase 2.

### 32. Build a value in its final place

`steps/32-build-the-result-where-it-is-stored.asm` · **changes store order**

**General problem.** A result is built in a variable and then copied to the output.

**Before / after**

```asm
; before              | ; after
copy p to q           | copy inputs to p and out+2
adjust q              | adjust out+2 in place
lda q   / sta out+2   |
lda q+1 / sta out+3   |
lda q+2 / sta out+4   |
```

**Bytes and cycles.** -32 bytes (390 → 358); -56 cycles on average, -56 in the worst case; RAM 6 → 3. Without this step the code stays at 390 bytes; with it, 358.

**Why it is correct.** Nobody looks at the output in between, so an unfinished value may stand there for a moment. Because C is known, a 2-byte `bcs` replaces a 3-byte `jmp`.

**What a compiler must know.** That the target is ordinary memory that no interrupt or hardware reads. It is wrong for screen memory if the player could see the intermediate state.

**How often.** Often: sprite coordinates, screen text, records.

**Kind.** Data layout (copy removal).

**Depends on.** Steps 9 and 25.

### 33. Fill several pages in one loop

`steps/33-one-loop-for-equal-page-fills.asm` · **changes store order**

**General problem.** Each 256-byte page has its own loop with the same value.

**Before / after**

```asm
; before                         | ; after
l1: sta a,y / iny / bne l1       | l: sta a,y
l2: sta a+256,y / iny / bne l2   |   sta a+256,y
l3: sta b,y / iny / bne l3       |   sta b,y
l4: ...                          |   sta b+256,y
                                 |   iny
                                 |   bne l
```

**Bytes and cycles.** -9 bytes (358 → 349); -3,837 cycles on average, -3,837 in the worst case; memory unchanged. Without this step the code stays at 358 bytes; with it, 349.

**Why it is correct.** The four areas do not overlap, and only the final contents count. The loop overhead is paid once, so it is smaller and also faster.

**What a compiler must know.** Same count and same value, no overlap, no volatile memory. Pages only: other lengths need a different split.

**How often.** Often: every clear-screen routine works like this.

**Kind.** Loop (fusion).

**Depends on.** Nothing.

### 34. Cover a long row with two overlapping halves

`steps/34-overlapping-loops-that-write-the-same-value.asm` · **changes store order**

**General problem.** 320 columns do not fit in one byte index, so there are two loops.

**Before / after**

```asm
; before                        | ; after
loop X=0..255: sta line,x       | loop X=248..0: sta line,x
loop X=0..63:  sta line+256,x   |               sta line+64,x
```

**Bytes and cycles.** -12 bytes (349 → 337); +57 cycles on average, +57 in the worst case; memory unchanged. Without this step the code stays at 349 bytes; with it, 337.

**Why it is correct.** Both halves write the same value, so writing some bytes twice does no harm. Counting down, `sbc #8 / bcs` is step and end test in one: C stays set until X goes below zero.

**What a compiler must know.** That every store writes the same value, that doubling is allowed (not volatile), and that the two ranges together cover exactly the row and nothing outside it.

**How often.** Often: horizontal lines, status bars, 1000-byte screens.

**Kind.** Loop.

**Depends on.** Step 14.

### 35. Fill downward so the end tests come for free

`steps/35-fill-from-the-top-down.asm` · **changes store order**

**General problem.** An upward fill needs a page counter besides the pointer.

**Before / after**

```asm
; before                       | ; after
lda #<(b-$c0) / sta ptr        | ldy #$40
lda #>(b-$c0) / sta ptr+1      | lda #$9f / sta ptr+1
lda #0                         | lda #0 / sta ptr
ldx #32                        | l: dey
ldy #$c0                       |   sta (ptr),y
l: sta (ptr),y / iny / bne l   |   bne l        ; flags of dey
  inc ptr+1 / dex / bne l      |   dec ptr+1 / bmi l
```

**Bytes and cycles.** -5 bytes (337 → 332); -136 cycles on average, -136 in the worst case; memory unchanged. Without this step the code stays at 337 bytes; with it, 332.

**Why it is correct.** `sta` leaves the flags of `dey` alone. The high byte goes from $9F to $80, all negative; $7F ends the loop. So X is not needed.

**What a compiler must know.** That the area starts exactly at $8000. For other addresses use `cmp #>start` (2 bytes more) or keep the counter.

**How often.** Sometimes: clearing a screen or bitmap. The `bmi` trick itself is rare.

**Kind.** Loop.

**Depends on.** Step 22.

### 36. Use the old value first, then overwrite it

`steps/36-finish-with-a-value-before-overwriting-it.asm`

**General problem.** Old and new value both need memory, because the old one is still needed later.

**Before / after**

```asm
; before             | ; after
sta p,x              | sta out+2,x
sta out+2,x          | address from out+2
adjust out+2         | pha           ; mask
address from p       | adjust out+2
set pixel            | pla
                     | set pixel
```

**Bytes and cycles.** -1 bytes (332 → 331); -8 cycles on average, -8 in the worst case; RAM 3 → 0.

**Why it is correct.** The address calculation does not depend on the adjusted value, so it can go first. The pixel itself is still written afterwards. After that nobody needs the old value, and the variable disappears.

**What a compiler must know.** The dependencies between calculations; that the pointer and Y survive the adjustment (it uses only A and X); and that the volatile reads keep their order.

**How often.** Often: old/new position of a moving object.

**Kind.** Register allocation (ordering calculations).

**Depends on.** Steps 28 and 32. After this no RAM variable is left.

### 37. Know what is in the registers when a block starts

`steps/37-registers-and-flags-known-at-block-entry.asm`

**General problem.** A loop starts by loading a value that is already there, or that is fixed and can be hidden in the address.

**Before / after**

```asm
; before             | ; after
lda out+4     ; y    | jsr rowAddress ; A = y
jsr rowAddress       | ...
...                  | ldx #$fd
ldx #$fd             | l: ...
ldy #0               |   sta out+10-$3f,y ; Y=$3f
clc                  |
l: ...               |
  sta out+10,y       |
```

This also starts the line loop at X=200 with the second half at +112: 26 rounds instead of 32.

**Bytes and cycles.** -9 bytes (331 → 322); -196 cycles on average, -151 in the worst case; memory unchanged.

**Why it is correct.** After the copy loop A still holds y. After the side loop Y is always $3F and X is 200. After `bcs` falls through, C is 0. A fixed offset in Y can be subtracted from the base at build time.

**What a compiler must know.** Exact register and flag contents at the end of every loop and every call. It is wrong as soon as someone changes the previous block, so a compiler must recalculate it every time; a person should not do this by hand.

**How often.** Often for the simple cases (A, X or Y still correct). The offset trick: sometimes.

**Kind.** Register allocation.

**Depends on.** As the very last step: every earlier step changes these facts.

## Part 3: steps that need an input contract

### 38. A store that stays inside its array leaves other memory alone

`steps/38-store-cannot-reach-other-objects.asm` · **needs input contract** · **changes store order**

**General problem.** After a store with an unchecked index the compiler must forget everything it knew about other memory.

**Before / after**

```asm
; before                       | ; after
sta (ptr),y                    | sta (ptr),y
...                            | ...
cmp #1 / lda #0                | beq free
ldx #45                        | inc out+6
l: sta out+6,x / dex / bpl l   | free:
rol / sta out+6                |
```

**Bytes and cycles.** -11 bytes (322 → 311); -463 cycles on average, -508 in the worst case; memory unchanged. Without this step the code stays at 322 bytes; with it, 311.

**Why it is correct.** With x < 320 and y < 200 the address is always inside the bitmap. `out` was cleared at the start and is still zero, so the second clear is not needed.

**What a compiler must know.** The ranges of x and y. They cannot be derived here: both come from outside. It needs a type with a range, an assertion or a check.

**How often.** Often, if ranges are known: maps and sprites almost always have fixed bounds.

**Kind.** Whole program (aliasing).

**Depends on.** Step 31.

### 39. Do not test a bit you have just set

`steps/39-read-back-of-a-value-just-stored.asm` · **needs input contract**

**General problem.** `a[i] |= m`, followed by `(a[i] & m) != 0`.

**Before / after**

```asm
; before             | ; after
pla / pha            | pla
ora (ptr),y          | ora (ptr),y
sta (ptr),y          | sta (ptr),y
pla                  | inc out+6
and (ptr),y          |
beq free             |
inc out+6            |
free:                |
```

**Bytes and cycles.** -6 bytes (311 → 305); -14 cycles on average, -14 in the worst case; memory unchanged.

**Why it is correct.** The bitmap is RAM, so it reads back what was written, and the mask is never 0. The answer is always "yes".

**What a compiler must know.** That the address is RAM (outside the bitmap it could be ROM or a hardware register), and that the mask has at least one bit set.

**How often.** Rare in this extreme form; reading a value back after storing it is often seen.

**Kind.** Whole program (known memory).

**Depends on.** Step 38.

### 40. OR into a zero byte is a plain store

`steps/40-or-into-a-byte-known-to-be-zero.asm` · **needs input contract**

**General problem.** The first change after a clear still reads the old value.

**Before / after**

```asm
; before             | ; after
ora (ptr),y          | sta (ptr),y
sta (ptr),y          |
```

**Bytes and cycles.** -2 bytes (305 → 303); -5 cycles on average, -5 in the worst case; memory unchanged.

**Why it is correct.** The bitmap was cleared and not changed since. `0 | m = m`.

**What a compiler must know.** That the whole array is still zero. It is wrong for the second pixel.

**How often.** Rare.

**Kind.** Whole program (known memory).

**Depends on.** Step 38.

### 41. With valid digits the decimal carry does the work

`steps/41-valid-digits-let-the-carry-ripple.asm` · **needs input contract**

**General problem.** The source tests "result is zero", while the CPU already knows the carry.

**Before / after**

```asm
; before               | ; after
l: lda in,x            |   sed / sec
  bcs keep             | l: lda in,x
  sed / adc #1 / cld   |   adc #0
  cmp #1               |   sta out,y
keep: sta out,y        |   iny / iny / inx / bne l
  ...                  |   cld
```

**Bytes and cycles.** -3 bytes (303 → 300); -6 cycles on average, -8 in the worst case; memory unchanged.

**Why it is correct.** With valid digits 99+1 is the only addition that gives 0, and the only one that sets the carry. So the two tests are equal.

**What a compiler must know.** That every digit is 0 to 9. With $9A the result is 01 with carry: another answer than the source. Decimal mode also stays on longer, while KERNAL interrupts run.

**How often.** Often: every score routine. But only with a decimal type that guarantees valid digits.

**Kind.** Local (idiom).

**Depends on.** Step 29.

## All steps, sorted by bytes saved

| Step | Technique | Bytes saved | Cycles | How often | Marks |
|---:|---|---:|---:|---|---|
| 8 | Write a result directly to where it has to end up | 109 | -770 | Often |  |
| 7 | Build an address directly in the pointer, with the base added in | 103 | -9,724 | Often |  |
| 31 | Clear a block once, then write only the bytes that are not zero | 103 | +310 | Often | order |
| 20 | A long repeated block becomes one function with an index | 92 | +364 | Often |  |
| 2 | Do not reload what is still in the register | 64 | -77 | Often |  |
| 9 | Copy everything, then change only what differs | 57 | +18 | Often |  |
| 3 | `condition ? 1 : 0` of a boolean is the boolean | 55 | -47 | Often |  |
| 29 | Use the carry as the loop's "still to do" flag | 38 | +6 | Sometimes |  |
| 10 | A row of equal steps becomes a loop | 37 | +65 | Often |  |
| 14 | Split a loop of 257 to 512 steps into two byte loops | 37 | -2,210 | Often |  |
| 5 | Keep a constant in a register that nobody needs | 36 | -36 | Often |  |
| 13 | Let the pointer itself be the loop variable | 32 | -5,402 | Often |  |
| 32 | Build a value in its final place | 32 | -56 | Often | order |
| 19 | Two functions that differ in one constant share their body | 31 | +3 | Often |  |
| 12 | Test the loop at the bottom, and only as much as needed | 28 | -2,853 | Often |  |
| 25 | Put functions with one call inside the caller | 27 | -103 | Often |  |
| 4 | Do not turn a byte into 0/1 if it is only tested for zero | 24 | -24 | Often |  |
| 24 | In size mode, call the existing address function inside the loop | 21 | +8,896 | Sometimes |  |
| 21 | The same operation on consecutive bytes becomes a loop | 19 | +6 | Often |  |
| 15 | Let `(ptr),y` do part of the addition | 17 | -40 | Often |  |
| 22 | Two identical fills become one function | 17 | +24 | Often |  |
| 6 | Range knowledge removes the shift guard | 16 | -24 | Often |  |
| 26 | A record that only ever holds known values needs no memory | 16 | -558 | Rare |  |
| 34 | Cover a long row with two overlapping halves | 12 | +57 | Often | order |
| 38 | A store that stays inside its array leaves other memory alone | 11 | -463 | Often | contract, order |
| 30 | Do not store a zero that is already there | 10 | -12 | Often | order |
| 18 | Two functions that start the same share that start | 9 | -28 | Often |  |
| 33 | Fill several pages in one loop | 9 | -3,837 | Often | order |
| 37 | Know what is in the registers when a block starts | 9 | -196 | Often |  |
| 16 | Keep the value in A and use memory as the operand | 8 | -12 | Often |  |
| 27 | Remember "already found" by where you are, not in a variable | 8 | -27 | Rare |  |
| 39 | Do not test a bit you have just set | 6 | -14 | Rare | contract |
| 1 | Drop code after something that never comes back | 5 | 0 | Often |  |
| 28 | Calculate the same address once | 5 | -140 | Often |  |
| 35 | Fill downward so the end tests come for free | 5 | -136 | Sometimes | order |
| 17 | Make a single-bit mask with `sec / ror` | 3 | +10 | Often |  |
| 41 | With valid digits the decimal carry does the work | 3 | -6 | Often | contract |
| 11 | Pass small arguments in a register | 2 | -3 | Often |  |
| 40 | OR into a zero byte is a plain store | 2 | -5 | Rare | contract |
| 36 | Use the old value first, then overwrite it | 1 | -8 | Often |  |
| 23 | Give values that never live at the same time the same memory | 0 | 0 | Often |  |

"Contract" means the step needs a promise about the input. "Order" means it changes, repeats or drops ordinary
stores to arrays. The final contents are always equal. The volatile reads are identical in every step.

## Final result against the goals

**Goal 1, at most 790 bytes: met.** 597 bytes with all functions kept, 322 bytes with whole-program steps, and no
tables. The input contracts give only 22 bytes more. They are not needed to reach the goal.

**Goal 2, at most 18 bytes, of which 2 in zero page: met.** Step 24 uses 10 (8 RAM + 2 zero page). From step 36
on only the 2-byte pointer is left; one mask byte is on the stack for a moment.

**What did not get better:** size and speed pull apart in step 24. It saves 21 bytes and costs about 8,900 cycles.
A build for speed must skip it.

**Is 300 the minimum?** I cannot prove that. After step 41 I found nothing else that was worth its complexity.

**Do not use 322 as the yardstick for a normal game.** This program runs everything once and its game state never
changes. Steps 26, 31 and 32 together save 151 bytes, largely because of that. **597 is the fair target**: it needs no
knowledge that disappears once a player, a main loop or an interrupt is involved.

## The ten things a compiler should learn first

1. **Calculate results straight into their home** (steps 2, 7, 8: 276 bytes). By far the most. Nearly all other steps
   only become visible when the temporaries are gone.
2. **Know what is in A, X, Y and the flags, also across calls** (steps 5, 11, 37: 47 bytes). It needs one list per
   function: which registers it changes and what it leaves behind. That list also makes later steps possible.
3. **Merge repeated code, or make it a loop** (steps 9, 10, 18 to 22: 262 bytes). Start with exactly equal blocks,
   then blocks that differ by one constant or one fixed distance. Only for size.
4. **Pick the loop form per loop** (steps 12, 13, 14: 97 bytes, and about 10,500 cycles faster). Test at the bottom,
   pointer as the loop variable, and `abs,x` instead of a pointer when the base is fixed. This helps size *and* speed.
5. **Keep booleans as conditions** (steps 3, 4: 79 bytes). Only make a 0 or 1 when somebody needs the number.
6. **Clear a block once and then write the exceptions** (steps 30, 31: 113 bytes here). Almost every program
   initializes records and tables this way.
7. **Let the addressing mode calculate** (steps 15, 16: 25 bytes). Low part in Y, memory as the second operand.
8. **Build in the final place** (step 32: 32 bytes and 3 bytes of RAM). The same idea as number 1, but across functions.
9. **Merge functions with one call into the caller** (step 25: 27 bytes). The step itself is small, but it opens the
   next ones.
10. **Share memory by lifetime** (step 23: 13 bytes of RAM). No code bytes, but it is what goal 2 depends on.

Simple value ranges (step 6, 16 bytes) belong with number 5: `x & 7` is less than 8. It is cheap, and every
bitmap routine profits.

**A good order inside the compiler:** ranges and booleans, then direct homes, then loops, then merging functions, then
sharing memory, and register contents last. Step 37 shows why last: each earlier step changes what is in the registers.

## What not to build in

- **The `bmi` end test of step 35.** It works only for an area that starts exactly at $8000. The general form, filling
  downward with a compare, is fine.
- **The two loops of step 27 and the carry trick of step 29 as fixed patterns.** They fit this exact source. Better
  build the general parts: flags that stay valid across `iny`/`sta`, and splitting a loop by a condition.
- **The start at X=200 in step 37.** It works only because the previous loop happens to end there.
- **OR into a byte known to be zero (step 40)** and **skipping the read-back (step 39).** Together 8 bytes, but the
  compiler must know the contents of a whole array.
- **The decimal carry (step 41) without a type that guarantees valid digits.** With `$9A` it gives another answer than
  the source. For 3 bytes that is not worth it.
- **Removing the pixel store altogether.** The board is cleared afterwards, so in theory it could go. But that tests
  nothing any more and says nothing about a real game. I did not do it.
- **Recognizing the shape of step 24.** Replacing pointer arithmetic with an existing function is hard to find
  automatically. It is easy if the source writes the loop with `y` and the compiler can choose between the two forms.

## Ideas for start-up and restoration code (not carried out, not tested)

- `main` never returns, so the 306 bytes of restoration code can never run. The values that start-up saves for it are
  then not needed either; that is most of the 351 bytes of start-up. The start-up settings themselves must stay.
- If a program can return: save and restore the consecutive VIC registers and sprite pointers with a loop. Now every
  byte costs 6 bytes to save and 6 to restore.

## How it was tested

- **Simulator** (`sim6502.c`, written for this trial; all documented NMOS opcodes, including decimal mode). It runs
  the original and the new version on the same input and compares: all memory outside the program itself, the stack
  and the working zero page; the memory state at `inputsReady`; the stack pointer at both stops; the decimal flag at
  the end; and the exact order of all reads from `inputs` and all accesses to hardware registers.
- Memory and registers start with random values, so reading a variable that was never set shows up. In half of the
  cases an "interrupt" overwrites the bytes below the stack pointer now and then.
- **Every step:** 400 on-screen inputs, 400 on-screen inputs with valid decimal digits, and 400 with coordinates
  anywhere in 16 bits. Of those, 56 hit exactly one of the first 56 bytes of `observed`; others are aimed at `inputs`. Steps 38 to 40 ran only the on-screen sets, step 41 only
  the set with valid digits. 28 cases are chosen by hand: all directions, x across 255/256 both ways, y on tile edges, carries through one and two
  bytes, 99 99 99, both permission values, invalid digits and invalid directions.
- **Steps 24, 37 and 41 and the strict variant:** all 64,000 screen positions. Steps 24 and 37 and the strict variant
  also ran 20,000 positions outside the screen. No differences.
- **Does the test notice mistakes?** I planted 18 mistakes in step 37 (`mutate.py`, `mut2.py`). At first two slipped
  through: a missing `cld`, and a clear that was one byte too short. I made the test stricter and ran all steps again.
  Now 17 are caught. The last one is not a mistake: starting the side lines at row 9 instead of 8 gives the same
  picture, because the top line covers row 8.
- **VICE 3.10** (`x64sc`, PAL, one emulator at a time): the original and steps 24, 37 and 41, each with three input sets
  (x 255 to 256, x 256 to 255, and the corner 319,199 with score 99 99 99). `bitmap`, `observed`, `inputs` and the stack
  pointer were equal in all twelve runs. See `vice.log`. The strict variant did not run in VICE.

## What is not certain

- **Nobody else has checked this yet.** I made both the rewrite and the test. The project rule asks for someone else to
  verify it.
- **"How often" is an estimate.** I have not shown for any step that it helps a second real program.
- **Stores outside the bitmap.** An off-screen pixel can hit the program itself or its own variables. What happens then
  depends on where the compiler puts them, so I left those addresses out of the test.
- **Registers across `inputsReady`.** Step 37 uses that Y is still 0 after `inputsReady`. That is true for `nop / rts`.
  If the test harness changes registers at that stop, this one byte (`dey`) must become `ldy #$ff`.
- **Decimal mode and interrupts.** The original already runs decimal additions with KERNAL interrupts on. Up to step 40
  each decimal stretch stays as short or gets shorter (a few cycles). Step 41 makes it one stretch of about 60 cycles.
- **Unfinished values in `observed`.** From step 31 on, values stand there for a moment that the original never shows.
  Only someone who looks during the run would notice.
- **Real hardware** has not been used.

## Do it again

```
python3 mkbase.py                  # listing -> work.asm with short names, same bytes
gcc -O2 -o sim6502 sim6502.c
python3 run.py 400                 # build, test and measure all steps -> results.json
python3 variant_strict.py          # the variant with the original store order
python3 mutate.py steps/37-*.asm on
python3 vice-plan.py && REPLAY_PLAN=/tmp/opencode/slither/vice-plan.json <repository>/node_modules/.bin/vitest run --config vitest.replay.config.mts
python3 mkdoc.py                   # results.json + entries.py + closing.py -> techniques.md
```

`steps1.py` and `steps2.py` contain each step as a small text change.

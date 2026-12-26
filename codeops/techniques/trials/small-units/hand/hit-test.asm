; hit-test: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o hit-test.prg hit-test.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; |ax - bx| < 12 and |ay - by| < 16. The differences are real distances: 5 and 255 are 250 apart,
; so the short form (ax - bx + 11) < 23 in one byte would be wrong for two variables.
bx = $02              ; function only
by = $03              ; function only

* = $1000
; touches(ax = A, ay = Y, bx and by in zero page). Result in the carry: C = 0 means true.
fn_size:
  sec
  sbc bx             ; one subtraction gives difference and order [equal work twice]
  bcs +
  eor #$ff           ; negate in A, no second subtraction        [equal work twice]
  adc #1             ; C = 0 here
+ cmp #12            ; compared while in A                       [stored and reloaded]
  bcs +              ; too far: C = 1 is the answer already      [Boolean and comparison]
  tya
  sec
  sbc by
  bcs ++
  eor #$ff
  adc #1
++ cmp #16
+ rts                ; answer stays in the carry                 [Boolean and comparison]
fn_size_end:

* = $1100
; ax = a, ay = b, bx = c, by = 90; result chooses the border colour
loop_size:
  lda $c000
  ldy $c001
  sec
  sbc $c002          ; compare straight from the port            [argument traffic]
  bcs +
  eor #$ff
  adc #1
+ cmp #12            ;                                           [stored and reloaded]
  bcs +
  tya
  sbc #74            ; C = 0, so this subtracts 75               [known register or flag]
  cmp #31            ; 75 <= ay <= 105 is one range test         [constant at run time]
+ lda #0
  bcs +              ; the carry is the condition                [Boolean and comparison]
  lda #2
+ sta $d020          ; one store for both answers                [jumps]
  bpl loop_size      ; 0 and 2 are positive                      [jumps]
loop_size_end:

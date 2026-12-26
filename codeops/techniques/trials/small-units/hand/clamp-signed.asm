; clamp-signed: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o clamp-signed.prg clamp-signed.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; speed += amount; keep speed in -96 .. 160
; 160 = $00A0 and -96 = $FFA0 share their low byte. speed + 96 has high byte 0 exactly
; for -96 .. 159; at 160 "clamping" changes nothing. One test replaces two signed compares.
speed = $02           ; 2 bytes, program state

* = $1000
; push(amount low = A, high = X), any amount, any old speed
fn_size:
  clc
  adc speed          ; in zero page                              [not in zero page]
  tay                ; low byte stays in Y                       [stored and reloaded]
  txa
  ldx #0             ; X = high byte of the result, 0 or $ff
  adc speed+1
  bpl +
  dex
+ cpy #$a0           ; carry of low + 96                         [signed comparison]
  adc #0             ; high byte of speed + 96                   [signed comparison]
  beq +              ; in range: high byte equals X already
  ldy #$a0           ; both limits have this low byte            [constant at run time]
+ sty speed
  stx speed+1
  rts
fn_size_end:

* = $1100
; amount = a - 64
loop_size:
  lda $c000
  ldx $c001          ; read and forget, no store                 [value nobody uses]
  ldx $c002
  ldx speed+1
  sec
  sbc #64            ; amount is added byte by byte, never kept  [argument traffic]
  bcs +
  dex                ; its high byte is only 0 or -1             [16 bits where 8 suffice]
+ clc
  adc speed
  tay
  txa
  ldx #0
  adc #0
  bpl +
  dex
+ cpy #$a0           ; one range test for both limits            [signed comparison]
  adc #0
  beq +
  ldy #$a0
+ sty speed
  stx speed+1
  sty $c010          ; still in Y and X                          [stored and reloaded]
  stx $c011
  jmp loop_size
loop_size_end:

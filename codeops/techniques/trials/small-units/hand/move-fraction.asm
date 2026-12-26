; move-fraction: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o move-fraction.prg move-fraction.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; x += drift; the position is bits 14..7 of x
x     = $02           ; 2 bytes, program state
drift = $04           ; 2 bytes, program state

* = $1000
; move(), result in A
fn_size:
  clc
  lda x              ;                                           [not in zero page]
  adc drift
  sta x
  tay                ; keep the low byte for its bit 7           [stored and reloaded]
  lda x+1
  adc drift+1
  sta x+1
  cpy #$80           ; C = bit 7 of the low byte
  rol                ; one rotate left instead of 7 word shifts  [multiply/shift by constant]
  rts
fn_size_end:

* = $1100
; drift = a - 128
loop_size:
  lda $c000
  ldx $c001          ; read and forget                           [value nobody uses]
  ldx $c002
  ldx #0
  eor #$80           ; a - 128 in one byte; N = its sign         [16 bits where 8 suffice]
  bpl +
  dex                ; high byte 0 or $ff                        [16 bits where 8 suffice]
+ sta drift
  stx drift+1
  clc
  adc x              ; drift is still in A and X                 [stored and reloaded]
  sta x
  tay
  txa
  adc x+1
  sta x+1
  cpy #$80
  rol                ;                                           [multiply/shift by constant]
  sta $c010
  jmp loop_size
loop_size_end:

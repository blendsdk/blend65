; sound: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o sound.prg sound.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; five SID registers, six writes, in source order

* = $1000
; beep(pitch low = A, high = X, wave = Y)
fn_size:
  sta $d400          ; arguments arrive in registers             [argument traffic]
  stx $d401
  lda #9
  sta $d405
  lda #0
  sta $d406
  sty $d404
  tya
  ora #1
  sta $d404
  rts
fn_size_end:

* = $1100
; pitch = a << 4, wave = b & $f0
loop_size:
  ldx $c000          ; a and b wait in X and Y                   [argument traffic]
  ldy $c001
  lda $c002          ; read and forget                           [value nobody uses]
  txa
  asl                ; low byte = a*16                           [multiply/shift by constant]
  asl
  asl
  asl
  sta $d400
  txa
  lsr                ; high byte = a/16                          [multiply/shift by constant]
  lsr
  lsr
  lsr
  sta $d401
  lda #9
  sta $d405
  lda #0
  sta $d406
  tya
  and #$f0
  sta $d404
  ora #1             ; value is still in A                       [stored and reloaded]
  sta $d404
  bne loop_size      ; bit 0 is set, so never zero               [jumps]
loop_size_end:

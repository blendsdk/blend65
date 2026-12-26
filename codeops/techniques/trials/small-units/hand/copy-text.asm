; copy-text: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o copy-text.prg copy-text.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; nine bytes to screen + at. The size forms store from the last byte to the first: the nine
; addresses differ and the array is ordinary memory. The speed forms keep the source order.
screen = $8800
p      = $02          ; pointer, 2 bytes

* = $1000
; write(at low = A, high = X), any at
fn_size:
  sta p              ; screen starts on a page: low byte is done [constant at run time]
  txa
  clc
  adc #>screen
  sta p+1            ; address once, before the loop             [address calculated again]
  ldy #8
- lda fn_size_tab,y
  sta (p),y          ; Y is the index for both                   [address calculated again]
  dey
  bpl -              ; one test, at the bottom                   [loop form]
  rts
fn_size_tab:
  !byte 7,1,13,5,32,15,22,5,18
fn_size_end:

* = $1100
; Same arguments, unrolled, values as constants
fn_speed:
  sta p
  txa
  clc
  adc #>screen
  sta p+1
  ldy #0
!for i, 1, 9 {
  lda #[7,1,13,5,32,15,22,5,18][i-1] ; no table read             [loop form]
  sta (p),y
  !if i < 9 { iny }
}
  rts
fn_speed_end:

* = $1200
; at = a * 3
loop_size:
  lda $c000
  ldx $c001          ; read and forget                           [value nobody uses]
  ldx $c002
  sta p
  ldx #>screen       ; X = high byte: base plus carries          [constant at run time]
  asl                ; a*3 = a*2 + a                             [multiply/shift by constant]
  bcc +
  inx
  clc
+ adc p
  bcc +
  inx
+ sta p              ; straight into the pointer                 [argument traffic]
  stx p+1
  ldy #8
- lda loop_size_tab,y
  sta (p),y          ;                                           [address calculated again]
  dey
  bpl -              ;                                           [loop form]
  bmi loop_size      ; N is set when the loop ends               [jumps]
loop_size_tab:
  !byte 7,1,13,5,32,15,22,5,18
loop_size_end:

* = $1300
; Same, unrolled
loop_speed:
  lda $c000
  ldx $c001
  ldx $c002
  sta p
  ldx #>screen
  asl
  bcc +
  inx
  clc
+ adc p
  bcc +
  inx
+ sta p
  stx p+1
  ldy #0
!for i, 1, 9 {
  lda #[7,1,13,5,32,15,22,5,18][i-1]
  sta (p),y
  !if i < 9 { iny }
}
  bpl loop_speed     ; the last value is positive
loop_speed_end:

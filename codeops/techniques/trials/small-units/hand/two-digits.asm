; two-digits: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o two-digits.prg two-digits.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; tens to $0410, ones to $0411. 48 + points/10 reaches 73 for 255, exactly as in the source.

* = $1000
; show(points = A), any value
fn_size:
  ldx #47            ; X counts tens, starting at the character  [constant at run time]
  sec
- inx
  sbc #10            ; one division gives both digits            [equal work twice]
  bcs -              ; divide by 10 as repeated subtraction      [multiply/shift by constant]
  adc #58            ; C = 0: add back 10 and 48 in one step     [constant at run time]
  stx $0410          ;                                           [stored and reloaded]
  sta $0411
  rts
fn_size_end:

* = $1100
; show(points = A), any value: table on points/8, then at most one correction
fn_speed:
  tay
  lsr
  lsr
  lsr
  tax
  tya
  sec
  sbc fn_speed_ten,x ; minus ten times the first guess
  ldy fn_speed_q,x   ; first guess, as a character
  cmp #10
  bcc +              ; rest is at most 9 + 7
  iny
  sbc #10
+ ora #$30
  sty $0410
  sta $0411
  rts
fn_speed_tab:
fn_speed_q:   !for i, 0, 31 { !byte 48 + int(i*8/10) }
fn_speed_ten: !for i, 0, 31 { !byte 10 * int(i*8/10) }
fn_speed_end:

* = $1200
; points = a & 63
loop_size:
  lda $c000
  ldx $c001          ; read and forget                           [value nobody uses]
  ldx $c002
  and #63            ;                                           [argument traffic]
  ldx #47
  sec
- inx
  sbc #10            ;                                           [equal work twice]
  bcs -              ;                                           [multiply/shift by constant]
  adc #58            ;                                           [constant at run time]
  stx $0410          ;                                           [stored and reloaded]
  sta $0411
  bpl loop_size      ; a digit is positive                       [jumps]
loop_size_end:

* = $1300
; Same, with two tables for the 64 values
loop_speed:
  lda $c000
  ldx $c001
  ldx $c002
  and #63
  tax
  lda loop_speed_t,x
  sta $0410
  lda loop_speed_o,x
  sta $0411
  bpl loop_speed
loop_speed_tab:
loop_speed_t: !for i, 0, 63 { !byte 48 + int(i/10) }
loop_speed_o: !for i, 0, 63 { !byte 48 + i - 10*int(i/10) }
loop_speed_end:

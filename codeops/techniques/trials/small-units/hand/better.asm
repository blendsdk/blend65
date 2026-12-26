; Shorter or faster forms found while verifying. Assemble: acme --cpu 6502 --format cbm -o better.prg better.asm
; Each form starts on its own page. "needs" names a fact that the source as written does not give.
!cpu 6502
screen = $8800
p = $02
t = $04
r = $05

* = $1000
cell_address_loop:            ; row*8 + column <= 151 goes into Y, only row*32 goes into the pointer
  lda $c000
  and #31
  sta p
  lda $c001
  and #15
  asl
  asl
  asl
  tax                         ; row*8, C = 0
  adc p
  tay
  txa
  asl
  asl                         ; row*32, C = bit 8
  sta p
  lda #>screen/2
  rol
  sta p+1
  lda $c002
  sta (p),y
  bcc cell_address_loop
cell_address_loop_end:

* = $1100
hit_test_fn:                  ; A = ax, Y = ay, bx = $02, by = $03; C = 0 means true
  sec
  sbc p
  bcs +
  adc #11                     ; -11..-1 -> 0..10; -255..-12 -> 12..255: the same compare serves both signs
+ cmp #12
  bcs +
  tya
  sec
  sbc p+1
  bcs ++
  adc #15
++ cmp #16
+ rts
hit_test_fn_end:

* = $1200
hit_test_loop:
  lda $c000
  ldy $c001
  sec
  sbc $c002
  bcs +
  adc #11
+ cmp #12
  bcs +
  tya
  sbc #74
  cmp #31
+ lda #0
  bcs +
  lda #2
+ sta $d020
  bpl hit_test_loop
hit_test_loop_end:

* = $1300
enemies = $0c00
move_enemies_loop:            ; Y counts, X keeps the record, the amount waits in t
  lda $c000
  and #3
  sta t
  asl
  adc t
  tax
  lda $c001
  and #1
  sta enemies+2,x
  lda $c002
  sta t
  ldy #15
- lda enemies+2,y
  beq +
  lda t
  clc
  adc enemies,y
  sta enemies,y
+ dey
  dey
  dey
  bpl -
  lda enemies,x
  sta $c010
  jmp move_enemies_loop
move_enemies_loop_end:

* = $1400
range_test_loop:              ; the carry is the answer on every path
  ldx $c000
  ldy $c001
  sty r
  lda $c002
  asl
  asl
  asl
  sta t
  cpx t
  bcc +                       ; a < limit: C = 0
  adc #62                     ; limit + 63, C = 1 when that passes 255: true
  bcs +
  cmp r                       ; C = 1 when b <= limit + 63
+ lda #0
  rol
  sta $c010
  bpl range_test_loop
range_test_loop_end:

* = $1500
two_digits_loop_entry:
  sec                         ; once: adc #58 always ends with C = 1
two_digits_loop:
  lda $c000
  ldx $c001
  ldx $c002
  and #63
  ldx #47
- inx
  sbc #10
  bcs -
  adc #58
  stx $0410
  sta $0411
  bpl two_digits_loop
two_digits_loop_end:

* = $1600
x = $02
move_fraction_loop:           ; drift is not stored: no statement reads it after move()
  lda $c000
  ldx $c001
  ldx $c002
  ldx x+1
  clc
  adc x
  bcc +
  inx
+ eor #$80                    ; minus 128: borrow when the result has bit 7 set
  bpl +
  dex
+ sta x
  stx x+1
  asl                         ; C = bit 7 of the low byte
  txa
  rol
  sta $c010
  jmp move_fraction_loop
move_fraction_loop_end:

* = $1700
pixels = $a000
fill_tile_loop_entry:         ; speed form: low byte of the address in Y, p stays 0
  lda #0
  sta p
fill_tile_loop:
  clc
  lda $c000
  adc $c001
  ldx $c002
  tay
  ror
  lsr
  lsr
  lsr
  lsr
  ora #>pixels
  sta p+1
  tya
  asl
  asl
  asl
  tay
  txa
!for i, 1, 8 {
  sta (p),y
  !if i < 8 { iny }
}
  bne fill_tile_loop          ; Y ends in 7, never 0
fill_tile_loop_end:

; ---- the next three need a known start value ("= 0" in the source) ----
* = $1800
shipX = $02
shots = $03
joystick_loop:                ; needs shots <= 127
  lda $c000
  ldx $c001
  ldx $c002
  ldx shipX
  lsr
  lsr
  lsr
  bcs +
  dex
  dex
+ lsr
  bcs +
  inx
  inx
+ stx shipX
  stx $c010
  lsr
  ldx shots
  bcs +
  cpx #3
  bcs +
  inx
+ stx shots
  stx $c011
  bpl joystick_loop
joystick_loop_end:

* = $1900
state = $02
timer = $03
timer_state_loop:             ; needs state <= 2 and timer <= 128
  lda $c000
  ldx $c001
  ldx $c002
  ldx timer
  bne +
  ldy state
  ldx timer_next,y
  stx state
  ldx timer_time,y
+ clc
  adc state
  sta $c010
  dex
  stx timer
  bpl timer_state_loop
timer_next: !byte 1,2,0
timer_time: !byte 61,21,6
timer_state_loop_end:

* = $1a00
speed = $02
clamp_signed_loop:            ; needs speed+1 <> $7f
  lda $c000
  ldx $c001
  ldx $c002
  ldx speed+1
  sec
  sbc #64
  bcs +
  dex
+ clc
  adc speed
  tay
  txa
  ldx #0
  adc #0
  bpl +
  dex
+ cpy #$a0
  adc #0
  beq +
  ldy #$a0
+ sty speed
  stx speed+1
  sty $c010
  stx $c011
  bvc clamp_signed_loop
clamp_signed_loop_end:

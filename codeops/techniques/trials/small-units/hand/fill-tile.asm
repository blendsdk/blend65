; fill-tile: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o fill-tile.prg fill-tile.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; eight bytes at pixels + cell*8. The size forms store from high to low address, the speed forms
; in source order. A tile never crosses a page because its address is a multiple of 8.
pixels = $a000
p      = $02          ; pointer, 2 bytes

* = $1000
; tile(cell low = A, high = X, pattern = Y), any cell
fn_size:
  sta p
  txa
  clc
  adc #>pixels/8     ; base is shifted along                     [constant at run time]
  asl p              ; shifted in the pointer itself             [stored and reloaded]
  rol
  asl p
  rol
  asl p
  rol
  sta p+1            ; address once, before the loop             [address calculated again]
  tya
  ldy #7
- sta (p),y          ; Y is the loop counter and the index       [address calculated again]
  dey
  bpl -              ;                                           [loop form]
  rts
fn_size_end:

* = $1100
; Same arguments, unrolled
fn_speed:
  sta p
  txa
  clc
  adc #>pixels/8
  asl p
  rol
  asl p
  rol
  asl p
  rol
  sta p+1
  tya
  ldy #0
!for i, 1, 8 {
  sta (p),y          ; no counter test                           [loop form]
  !if i < 8 { iny }
}
  rts
fn_speed_end:

* = $1200
; cell = a + b (9 bits), pattern = c. The loop itself starts at loop_size.
loop_size_entry:
  clc                ; once: the loop always ends with C = 0     [known register or flag]
loop_size:
  lda $c000
  adc $c001          ; no copies of a and b                      [argument traffic]
  ldx $c002          ; keeps C = bit 8 of the cell
  sta p
  lda #>pixels/16
  rol                ; base/8 + bit 8: no 16-bit cell in RAM     [16 bits where 8 suffice]
  asl p
  rol
  asl p
  rol
  asl p
  rol
  sta p+1
  txa
  ldy #7
- sta (p),y          ;                                           [address calculated again]
  dey
  bpl -              ;                                           [loop form]
  bmi loop_size      ; N is set when the loop ends               [jumps]
loop_size_end:

* = $1300
; Same, unrolled. The loop itself starts at loop_speed.
loop_speed_entry:
  clc
loop_speed:
  lda $c000
  adc $c001
  ldx $c002
  sta p
  lda #>pixels/16
  rol
  asl p
  rol
  asl p
  rol
  asl p
  rol
  sta p+1
  txa
  ldy #0
!for i, 1, 8 {
  sta (p),y
  !if i < 8 { iny }
}
  bcc loop_speed     ; C = 0 from the last rol
loop_speed_end:

; fixed-offsets: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o fixed-offsets.prg fixed-offsets.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; three bytes in the tile of a cell. An index expression is 16 bits wide in Blend65: for a cell of
; 32 or more the function must reach past 256 bytes. In the loop the cell is at most 15.
pixels = $a000
p      = $02          ; pointer, 2 bytes, function only

* = $1000
; mark(cell = A), any cell 0-255
fn_size:
  sta p
  lda #>pixels/8     ; base is shifted along                     [constant at run time]
  asl p              ; cell*8 once, not three times              [address calculated again]
  rol
  asl p
  rol
  asl p
  rol
  sta p+1
  ldy #1             ; +1, +3, +4 go into Y                      [constant index not worked out]
  lda #$ff
  sta (p),y
  ldy #3
  lda #$3c
  sta (p),y
  iny
  lda #$18
  sta (p),y
  rts
fn_size_end:

* = $1100
; cell = a & 15
loop_size:
  lda $c000
  ldx $c001          ; read and forget                           [value nobody uses]
  ldx $c002
  and #15            ; cell*8 <= 120: a byte index, no pointer   [16 bits where 8 suffice]
  asl
  asl
  asl
  tax                ;                                           [address calculated again]
  lda #$ff
  sta pixels+1,x     ; offset in the address, index in X         [constant index not worked out] [pointer where an index would do]
  lda #$3c
  sta pixels+3,x
  lda #$18
  sta pixels+4,x
  bpl loop_size      ; $18 is positive                           [jumps]
loop_size_end:

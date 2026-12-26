; cell-address: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o cell-address.prg cell-address.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; screen[row * 40 + column] = code
screen = $8800
p      = $02          ; pointer, 2 bytes
r      = $04          ; function only

* = $1000
; put(column = Y, row = A, code = X), any row 0-255, any column 0-255
fn_size:
  sta p              ; row
  sta r
  lda #0             ; high byte lives in A, not in RAM          [stored and reloaded]
  asl p
  rol
  asl p
  rol                ; A:p = row*4, C = 0 because row*4 < 1024
  sta p+1
  lda p
  adc r              ; row*5; no clc needed                      [known register or flag]
  sta p
  lda p+1
  adc #>screen/8     ; base joins before the shifts: ($11+..)*8  [constant at run time]
  asl p              ; (row*4+row)*8: 5 shifts and 1 add instead [multiply/shift by constant]
  rol                ; of 5 shifts and 2 adds into a third word
  asl p
  rol
  asl p
  rol
  sta p+1            ; the sum is built in the pointer itself    [stored and reloaded]
  txa
  sta (p),y          ; Y adds the column, carry included         [pointer where an index would do]
  rts
fn_size_end:

* = $1100
; Same arguments. Rows on the screen use a table, other rows still give the right address.
fn_speed:
  cmp #25
  bcs fn_speed_slow
  stx r
  tax
  lda fn_speed_lo,x  ; row*40 is a table of 25 words             [multiply/shift by constant]
  sta p
  lda fn_speed_hi,x
  sta p+1
  lda r
  sta (p),y
  rts
fn_speed_slow:       ; same code as fn_size
  sta p
  sta r
  lda #0
  asl p
  rol
  asl p
  rol
  sta p+1
  lda p
  adc r
  sta p
  lda p+1
  adc #>screen/8
  asl p
  rol
  asl p
  rol
  asl p
  rol
  sta p+1
  txa
  sta (p),y
  rts
fn_speed_tab:
fn_speed_lo: !for i, 0, 24 { !byte <(screen + i*40) }
fn_speed_hi: !for i, 0, 24 { !byte >(screen + i*40) }
fn_speed_end:

* = $1200
; column = a & 31, row = b & 15
loop_size:
  lda $c000
  and #31
  tay                ; column waits in Y                         [argument traffic]
  lda $c001
  and #15            ; row*5 <= 75 and row*10 <= 150 fit a byte  [16 bits where 8 suffice]
  sta p
  asl
  asl
  adc p              ; row*5, C = 0                              [known register or flag]
  ldx #>screen/4     ; base is shifted along                     [constant at run time]
  stx p+1
  asl
  asl
  rol p+1            ; only two shifts can carry out             [16 bits where 8 suffice]
  asl
  rol p+1
  sta p              ; built in the pointer                      [stored and reloaded]
  lda $c002          ; read when it is needed                    [argument traffic]
  sta (p),y
  bcc loop_size      ; C = 0 from the last rol                   [jumps]
loop_size_end:

* = $1300
; Same, with a table for the 16 rows
loop_speed:
  lda $c000
  and #31
  tay
  lda $c001
  and #15
  tax
  lda loop_speed_lo,x
  sta p
  lda loop_speed_hi,x
  sta p+1
  lda $c002
  sta (p),y
  jmp loop_speed
loop_speed_tab:
loop_speed_lo: !for i, 0, 15 { !byte <(screen + i*40) }
loop_speed_hi: !for i, 0, 15 { !byte >(screen + i*40) }
loop_speed_end:

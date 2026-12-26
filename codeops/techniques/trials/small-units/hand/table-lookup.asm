; table-lookup: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o table-lookup.prg table-lookup.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; set one bit of a 320-pixel line, x = 0-255
line = $c100

* = $1000
; plot(x = A), no table
fn_size:
  tay
  lsr
  lsr
  lsr                ; a byte stays a byte                       [16 bits where 8 suffice]
  tax                ; one index for read and write              [address calculated again]
  tya
  and #7
  tay
  lda #0             ; 1 rotated in x&7 + 1 times: 7 bytes
  sec                ; instead of 3 + a table of 8                [table where code is shorter]
- ror
  dey
  bpl -
  ora line,x         ; or straight from memory                   [stored and reloaded]
  sta line,x         ; indexed, no pointer                       [pointer where an index would do]
  rts
fn_size_end:

* = $1100
; plot(x = A), with the table
fn_speed:
  tax
  lsr
  lsr
  lsr
  tay
  txa
  and #7
  tax
  lda fn_speed_tab,x
  ora line,y
  sta line,y
  rts
fn_speed_tab:
  !byte 128,64,32,16,8,4,2,1
fn_speed_end:

* = $1200
; x = a
loop_size:
  lda $c000
  ldx $c001          ; read and forget                           [value nobody uses]
  ldx $c002
  tay                ;                                           [argument traffic]
  lsr
  lsr
  lsr                ;                                           [16 bits where 8 suffice]
  tax                ;                                           [address calculated again]
  tya
  and #7
  tay
  lda #0
  sec
- ror
  dey
  bpl -
  ora line,x         ;                                           [stored and reloaded]
  sta line,x         ;                                           [pointer where an index would do]
  bne loop_size      ; at least one bit is set                   [jumps]
loop_size_end:

* = $1300
; Same, with the table
loop_speed:
  lda $c000
  ldx $c001
  ldx $c002
  tax
  lsr
  lsr
  lsr
  tay
  txa
  and #7
  tax
  lda loop_speed_tab,x
  ora line,y
  sta line,y
  bne loop_speed
loop_speed_tab:
  !byte 128,64,32,16,8,4,2,1
loop_speed_end:

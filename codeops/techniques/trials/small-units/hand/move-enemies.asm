; move-enemies: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o move-enemies.prg move-enemies.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; six records of 3 bytes (x, y, alive), record layout as in the source
t       = $02         ; index*3, loop only
enemies = $0c00       ; 18 bytes, program state

* = $1000
; step(amount = Y)
fn_size:
  ldx #15            ; X = offset of the record                  [loop form]
- lda enemies+2,x    ; indexed, no pointer in RAM                [pointer where an index would do]
  beq +
  tya                ; amount waits in Y                         [argument traffic]
  clc
  adc enemies,x
  sta enemies,x
+ dex                ; the offset is the only counter            [equal work twice]
  dex
  dex
  bpl -              ;                                           [loop form]
  rts
fn_size_end:

* = $1100
; step(amount = Y), unrolled
fn_speed:
!for i, 0, 5 {
  lda enemies+2+i*3  ; constant address per record               [constant index not worked out]
  beq +
  tya
  clc
  adc enemies+i*3
  sta enemies+i*3
+
}
  rts
fn_speed_end:

* = $1200
; enemies[a & 3].alive = b & 1; step(c); publish enemies[a & 3].x
loop_size:
  lda $c000
  and #3
  sta t
  asl                ; 0..9 fits a byte                          [16 bits where 8 suffice]
  adc t              ; C = 0
  sta t              ; kept for the end                          [address calculated again]
  tax                ; index, not a pointer                      [pointer where an index would do]
  lda $c001
  and #1             ; is 0 or 1 already                         [Boolean and comparison]
  sta enemies+2,x
  ldy $c002          ;                                           [argument traffic]
  ldx #15
- lda enemies+2,x    ;                                           [pointer where an index would do]
  beq +
  tya
  clc
  adc enemies,x
  sta enemies,x
+ dex
  dex
  dex
  bpl -              ;                                           [loop form]
  ldx t
  lda enemies,x
  sta $c010
  jmp loop_size
loop_size_end:

* = $1300
; Same, unrolled
loop_speed:
  lda $c000
  and #3
  sta t
  asl
  adc t
  tax                ; X is not needed by the unrolled part
  lda $c001
  and #1
  sta enemies+2,x
  ldy $c002
!for i, 0, 5 {
  lda enemies+2+i*3
  beq +
  tya
  clc
  adc enemies+i*3
  sta enemies+i*3
+
}
  lda enemies,x
  sta $c010
  jmp loop_speed
loop_speed_end:

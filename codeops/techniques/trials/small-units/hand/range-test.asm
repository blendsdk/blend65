; range-test: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o range-test.prg range-test.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; left >= edge*8 and right < (edge+8)*8, where edge + 8 is a byte and wraps at 256
left  = $02           ; 2 bytes, function only
right = $04           ; 2 bytes, function only
t     = $06           ; 2 bytes (loop: 1 byte)

* = $1000
; inside(left and right in zero page, edge = Y). Result in the carry: C = 1 means true.
fn_size:
  ldx #0
  jsr fn_size_below  ; the same test serves both limits          [equal work twice]
  bcc +
  clc                ; left < edge*8: false
  rts
+ tya
  adc #8             ; C = 0; wraps at 256 like the source
  tay
  ldx #2             ; right < (edge+8)*8 is the answer          [Boolean and comparison]
fn_size_below:       ; C = 1 when word X < Y*8
  tya
  lsr                ; edge*8: high byte = edge/32,              [multiply/shift by constant]
  lsr
  lsr
  lsr
  lsr
  sta t
  tya
  asl                ; low byte = edge*8 in A                    [stored and reloaded]
  asl
  asl
  clc                ; limit - word - 1 >= 0
  sbc left,x
  lda t
  sbc left+1,x
  rts
fn_size_end:

* = $1100
; Same arguments and result
fn_speed:
  tya
  lsr
  lsr
  lsr
  lsr
  lsr
  sta t+1
  tya
  asl
  asl
  asl
  sta t
  lda left
  cmp t
  lda left+1
  sbc t+1
  bcc +              ; C = 0: false
  lda t
  adc #63            ; C = 1: add 64, not a second edge*8        [equal work twice]
  sta t
  lda t+1
  adc #0
  and #7             ; edge + 8 wraps at 256
  tax
  clc
  lda t
  sbc right
  txa
  sbc right+1        ; C = 1 when right is below
+ rts
fn_speed_end:

* = $1200
; left = a, right = b, edge = c & 31
loop_size:
  ldx $c000          ; a and b wait in X and Y                   [argument traffic]
  ldy $c001
  lda $c002
  asl                ; (c & 31)*8 is a byte; the mask falls off  [16 bits where 8 suffice]
  asl
  asl
  sta t
  cpx t              ;                                           [16 bits where 8 suffice]
  ldx #0             ; keeps C
  bcc ++
  tya
  sbc #64            ; b < limit + 64 as b - 64 < limit          [equal work twice]
  bcc +              ; b < 64: always true
  cmp t
  bcs ++
+ inx                ; the condition becomes 0 or 1 once         [Boolean and comparison]
++ stx $c010         ; one store for both answers                [jumps]
  jmp loop_size
loop_size_end:

; timer-state: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o timer-state.prg timer-state.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; count down, then go to the next of three states
state = $02           ; program state
timer = $03           ; program state

* = $1000
; advance(), keeps A
fn_size:
  ldx timer          ; loaded for the test and for the minus one [stored and reloaded]
  bne +              ;                                           [Boolean and comparison]
  ldy state
  iny                ; 0 -> 1 -> 2                               [equal work twice]
  cpy #3
  bcc ++
  ldy #0             ; 2 and every other value -> 0
++ sty state
  ldx fn_size_tab,y  ; one arm with a table for three arms       [equal work twice]
+ dex                ; new times are one higher and fall in here [jumps]
  stx timer          ;                                           [plus/minus one]
  rts
fn_size_tab:
  !byte 6,61,21
fn_size_end:

* = $1100
; publishes state + a
loop_size:
  lda $c000          ; a stays in A: the rest uses X and Y       [stored and reloaded]
  ldx $c001          ; read and forget                           [value nobody uses]
  ldx $c002
  ldx timer          ;                                           [not in zero page]
  bne +              ;                                           [Boolean and comparison]
  ldy state
  iny                ;                                           [equal work twice]
  cpy #3
  bcc ++
  ldy #0
++ sty state
  ldx loop_size_tab,y
+ dex                ;                                           [plus/minus one]
  stx timer
  clc
  adc state
  sta $c010          ;                                           [stored and reloaded]
  jmp loop_size
loop_size_tab:
  !byte 6,61,21
loop_size_end:

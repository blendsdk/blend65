; joystick: hand-written reference (NMOS 6502, C64). Assemble: acme --format cbm -o joystick.prg joystick.asm
; [cause] in a comment names what the compiler does instead. See table.md for the numbers.
; Holds for every loop form: the function is joined into main, so jsr and rts are gone
; [call of a function used once], and nothing follows the endless loop [code after an endless loop].
; Every form is complete on its own and starts on its own page, so no branch crosses a page.
!cpu 6502
; three active-low bits of the stick
shipX = $02           ; program state
shots = $03           ; program state

* = $1000
; control(stick = A)
fn_size:
  ldx shipX          ; in zero page, and in X while it changes   [not in zero page]
  lsr
  lsr
  lsr                ; bit 2 in the carry: the stick stays in A  [stored and reloaded]
  bcs +
  dex                ;                                           [plus/minus one]
  dex
+ lsr                ; bit 3
  bcs +
  inx
  inx
+ stx shipX
  lsr                ; bit 4
  bcs +
  ldx shots
  cpx #3
  bcs +
  inc shots          ;                                           [plus/minus one]
+ rts
fn_size_end:

* = $1100
; stick = a, both variables are published
loop_size:
  lda $c000
  ldx $c001          ; read and forget                           [value nobody uses]
  ldx $c002
  ldx shipX          ;                                           [not in zero page]
  lsr
  lsr
  lsr                ;                                           [stored and reloaded]
  bcs +
  dex                ;                                           [plus/minus one]
  dex
+ lsr
  bcs +
  inx
  inx
+ stx shipX
  stx $c010          ; still in X                                [stored and reloaded]
  lsr
  ldx shots          ; loaded once, for test, add and output     [stored and reloaded]
  bcs +
  cpx #3
  bcs +
  inx
+ stx shots
  stx $c011
  jmp loop_size
loop_size_end:

; Hand-written NMOS 6510 twin for Ledge Room. Assemble with ACME.
!to "twin.prg", cbm
!cpu 6502

CPU_PORT_DDR = $00
CPU_PORT = $01
CIA1_PORT_A = $dc00
CIA2_PORT_A_DDR = $dd02

VIC_PLAYER_X = $d000
VIC_PLAYER_Y = $d001
VIC_ENEMY_X = $d002
VIC_ENEMY_Y = $d003
VIC_SPRITE_X_MSB = $d010
VIC_CONTROL_Y = $d011
VIC_RASTER = $d012
VIC_SPRITE_ENABLE = $d015
VIC_CONTROL_X = $d016
VIC_SPRITE_EXPAND_Y = $d017
VIC_MEMORY = $d018
VIC_SPRITE_PRIORITY = $d01b
VIC_SPRITE_MULTICOLOR = $d01c
VIC_SPRITE_EXPAND_X = $d01d
VIC_BORDER = $d020
VIC_BACKGROUND = $d021
VIC_PLAYER_COLOR = $d027
VIC_ENEMY_COLOR = $d028

SID_FREQ_LO = $d400
SID_FREQ_HI = $d401
SID_CONTROL = $d404
SID_ATTACK_DECAY = $d405
SID_SUSTAIN_RELEASE = $d406
SID_VOLUME = $d418

SCREEN = $0400
COLOR_RAM = $d800
GROUND = SCREEN + 20 * 40
LEDGE = SCREEN + 17 * 40 + 11
TOKEN = SCREEN + 16 * 40 + 13
GATE = SCREEN + 19 * 40 + 29
PLAYER_POINTER = SCREEN + $3f8
ENEMY_POINTER = SCREEN + $3f9
SPRITE_BLOCK = spriteFrames / 64

COLUMN_PIXELS = 8
PLAYER_START_X = 24 + 4 * COLUMN_PIXELS
PLAYER_MIN_X = 24 + 2 * COLUMN_PIXELS
LEDGE_LEFT_X = 24 + 11 * COLUMN_PIXELS
LEDGE_PAST_X = 24 + 16 * COLUMN_PIXELS
TOKEN_X = 24 + 13 * COLUMN_PIXELS
ENEMY_START_X = 24 + 18 * COLUMN_PIXELS
GROUND_Y = 29 + 20 * 8
LEDGE_HEIGHT = 20 - 17

FIRE_BIT = $10
DIRECTION_BITS = $0c
LEFT_ONLY = $08
RIGHT_ONLY = $04
SID_TRIANGLE = $10
RASTER_STEP = 251

; BASIC is suspended. Stock KERNAL IRQ preserves Y and does not use this
; BASIC scratch space. Height is measured in rows up from the ground.
playerHeight = $02
jumpSteps = $03
previousFire = $04
enemyPhase = $05
tokenState = $06                 ; 0: on screen; $80: note on; 1: collected

; 10 SYS 2061
* = $0801
!byte $0b, $08, $0a, $00, $9e, $32, $30, $36, $31, $00, $00, $00

start:
  cld
  ; Keep KERNAL and I/O visible. Set the latch before making bits outputs.
  lda CPU_PORT
  and #$f8
  ora #$06
  sta CPU_PORT
  lda CPU_PORT_DDR
  ora #$07
  sta CPU_PORT_DDR
  ; Select VIC bank 0 through the pull-ups, preserving the CIA2 latch.
  lda CIA2_PORT_A_DDR
  and #$fc
  sta CIA2_PORT_A_DDR

  lda #0
  sta VIC_SPRITE_ENABLE
  sta VIC_SPRITE_X_MSB
  sta VIC_SPRITE_PRIORITY
  sta VIC_SPRITE_MULTICOLOR
  sta VIC_SPRITE_EXPAND_X
  sta VIC_SPRITE_EXPAND_Y
  sta VIC_BORDER
  sta VIC_BACKGROUND
  sta playerHeight
  sta jumpSteps
  sta enemyPhase
  sta tokenState

  lda #$50
  sta SID_FREQ_LO
  lda #$20
  sta SID_FREQ_HI
  lda #$04
  sta SID_ATTACK_DECAY
  lda #$80
  sta SID_SUSTAIN_RELEASE
  lda #SID_TRIANGLE
  sta SID_CONTROL
  lda #15
  sta SID_VOLUME

  lda #FIRE_BIT                  ; Treat fire as released before the first sample.
  sta previousFire
  lda #$1b                       ; 25 rows, standard text mode, display enabled.
  sta VIC_CONTROL_Y
  lda #$08                       ; 40 columns, no multicolor text or X scroll.
  sta VIC_CONTROL_X
  lda #$14                       ; Screen at $0400, upper/graphics character ROM.
  sta VIC_MEMORY

  ldx #0
clearRoom:
  lda #32
  sta SCREEN,x
  sta SCREEN + 250,x
  sta SCREEN + 500,x
  sta SCREEN + 750,x
  lda #1
  sta COLOR_RAM,x
  sta COLOR_RAM + 250,x
  sta COLOR_RAM + 500,x
  sta COLOR_RAM + 750,x
  inx
  cpx #250
  bne clearRoom

  lda #160
  ldx #39
drawGround:
  sta GROUND,x
  dex
  bpl drawGround
  ldx #4
drawLedge:
  sta LEDGE,x
  dex
  bpl drawLedge
  lda #42
  sta TOKEN
  lda #62
  sta GATE

  ; Y holds the low byte of the player's pixel X throughout play.
  ldy #PLAYER_START_X
  sty VIC_PLAYER_X
  lda #ENEMY_START_X
  sta VIC_ENEMY_X
  lda #GROUND_Y
  sta VIC_PLAYER_Y
  sta VIC_ENEMY_Y
  lda #SPRITE_BLOCK
  sta PLAYER_POINTER
  lda #SPRITE_BLOCK + 2
  sta ENEMY_POINTER
  lda #3
  sta VIC_PLAYER_COLOR
  lda #2
  sta VIC_ENEMY_COLOR
  lda #3
  sta VIC_SPRITE_ENABLE

waitForUpdate:
  ldx #4
waitOffStepLine:
  lda VIC_RASTER
  cmp #RASTER_STEP
  beq waitOffStepLine
waitForStepLine:
  lda VIC_RASTER
  cmp #RASTER_STEP
  bne waitForStepLine
waitCounted:
  dex
  bne waitOffStepLine
frameStep:
  lda CIA1_PORT_A
  tax
  and #FIRE_BIT
  bne rememberFire
  cmp previousFire
  beq movePlayer
  sta previousFire
  ; An upward crossing of the ledge is still part of the current jump.
  lda jumpSteps
  bne movePlayer
  lda playerHeight
  beq startJump
  cmp #LEDGE_HEIGHT
  bne movePlayer
  cpy #LEDGE_LEFT_X
  bcc movePlayer
  cpy #LEDGE_PAST_X
  bcs movePlayer
startJump:
  lda #4
  sta jumpSteps
  bne movePlayer
rememberFire:
  sta previousFire

movePlayer:
  txa
  and #DIRECTION_BITS
  cmp #LEFT_ONLY
  beq moveLeft
  cmp #RIGHT_ONLY
  bne updateHeight
  tya
  beq updateHeight
  clc
  adc #COLUMN_PIXELS
  tay
  bne updateHeight
  ; Only column 29 is at pixel X = 256. The enemy never needs a high bit.
  lda #1
  sta VIC_SPRITE_X_MSB
  bne updateHeight
moveLeft:
  tya
  bne checkLeftEdge
  sta VIC_SPRITE_X_MSB
checkLeftEdge:
  cmp #PLAYER_MIN_X
  beq updateHeight
  sec
  sbc #COLUMN_PIXELS
  tay

updateHeight:
  lda jumpSteps
  beq maybeFall
  dec jumpSteps
  inc playerHeight
  bne noLanding
maybeFall:
  lda playerHeight
  beq noLanding
  cmp #LEDGE_HEIGHT
  bne fallOneRow
  cpy #LEDGE_LEFT_X
  bcc fallOneRow
  cpy #LEDGE_PAST_X
  bcc noLanding
fallOneRow:
  dec playerHeight
  lda playerHeight
  cmp #LEDGE_HEIGHT
  beq moveEnemy
noLanding:
  clc

; Carry marks a descent from feet row 16 to 17. An upward crossing or
; walking along row 17 never sets it.
moveEnemy:
  ldx enemyPhase
  dex
  bpl storePhase
  ldx #9
storePhase:
  stx enemyPhase
  lda playerHeight
  bne updateToken
  tya
  cmp enemyXByPhase,x
  bne noGroundCollision
  ; Only a ground collision can reach here, so no jump steps remain.
  ldy #PLAYER_START_X
noGroundCollision:
  clc

updateToken:
  lda tokenState
  bmi releaseNote
  bne publishSprites
  bcc publishSprites
  cpy #TOKEN_X
  bne publishSprites
  lda #32
  sta TOKEN
  lda #$80
  sta tokenState
  lda #SID_TRIANGLE + 1
  sta SID_CONTROL
  bne publishSprites
releaseNote:
  lda #SID_TRIANGLE
  sta SID_CONTROL
  lda #1
  sta tokenState

publishSprites:
  sty VIC_PLAYER_X
  ldx playerHeight
  lda playerYByHeight,x
  sta VIC_PLAYER_Y
  ldx enemyPhase
  lda enemyXByPhase,x
  sta VIC_ENEMY_X
  ; A ten-step patrol has even length, so phase parity also animates both
  ; sprites, including the first transition from phase 0 to phase 9.
  txa
  and #1
  tax
  lda playerPointerByFrame,x
  sta PLAYER_POINTER
  lda enemyPointerByFrame,x
  sta ENEMY_POINTER
frameEnd:
  ; Column 29 wraps to zero in the low byte of the player's pixel X.
  cpy #0
  bne keepPlaying
  lda playerHeight
  bne keepPlaying
  lda tokenState
  beq keepPlaying
  lda #5
  sta VIC_BORDER
won:
  jmp won
keepPlaying:
  jmp waitForUpdate

playerYByHeight:
  !byte GROUND_Y, GROUND_Y - 8, GROUND_Y - 16, GROUND_Y - 24
  !byte GROUND_Y - 32, GROUND_Y - 40, GROUND_Y - 48, GROUND_Y - 56
enemyXByPhase:
  !byte ENEMY_START_X, 176, 184, 192, 200, 208, 200, 192, 184, 176
playerPointerByFrame:
  !byte SPRITE_BLOCK, SPRITE_BLOCK + 1
enemyPointerByFrame:
  !byte SPRITE_BLOCK + 2, SPRITE_BLOCK + 3

!macro spriteFrame .r13, .r14, .r15, .r16, .r17, .r18, .r19, .r20 {
  !fill 39, 0
  !byte .r13, 0, 0, .r14, 0, 0, .r15, 0, 0, .r16, 0, 0
  !byte .r17, 0, 0, .r18, 0, 0, .r19, 0, 0, .r20, 0, 0
  !byte 0
}

roomCodeEnd:
!align 63, 0, 0
spriteFrames:
  +spriteFrame $18, $3c, $18, $7e, $5a, $3c, $24, $42
  +spriteFrame $18, $3c, $18, $7e, $5a, $3c, $18, $24
  +spriteFrame $3c, $7e, $db, $ff, $7e, $3c, $66, $42
  +spriteFrame $3c, $7e, $db, $ff, $7e, $3c, $24, $66

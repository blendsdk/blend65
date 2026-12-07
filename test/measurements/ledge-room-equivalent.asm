; Ledge Room, stock PAL C64 BASIC SYS entry. Assemble with ACME --format cbm.
!cpu 6502

CPU_DDR = $00
CPU_PORT = $01
SCREEN = $0400
SPRITE_POINTER_0 = SCREEN + $3f8
SPRITE_POINTER_1 = SCREEN + $3f9
COLOR_RAM = $d800
VIC_SPRITE_0_X = $d000
VIC_SPRITE_0_Y = $d001
VIC_SPRITE_1_X = $d002
VIC_SPRITE_1_Y = $d003
VIC_SPRITE_X_MSB = $d010
VIC_CONTROL_1 = $d011
VIC_RASTER = $d012
VIC_SPRITE_ENABLE = $d015
VIC_CONTROL_2 = $d016
VIC_SPRITE_DOUBLE_HEIGHT = $d017
VIC_MEMORY = $d018
VIC_SPRITE_PRIORITY = $d01b
VIC_SPRITE_MULTICOLOR = $d01c
VIC_SPRITE_DOUBLE_WIDTH = $d01d
VIC_BORDER = $d020
VIC_BACKGROUND = $d021
VIC_SPRITE_0_COLOR = $d027
VIC_SPRITE_1_COLOR = $d028
SID_FREQUENCY = $d400
SID_CONTROL = $d404
SID_ATTACK_DECAY = $d405
SID_SUSTAIN_RELEASE = $d406
SID_VOLUME = $d418
CIA1_JOYSTICK_2 = $dc00
CIA2_DDRA = $dd02

GROUND = 20
LEDGE = 17
PLAYER_LEFT = 2
GATE_COLUMN = 29
START_COLUMN = 4
TOKEN_COLUMN = 13
TOKEN_CELL = SCREEN + 16 * 40 + TOKEN_COLUMN
TRIANGLE = $10
TRIANGLE_GATE = $11
FIRE_BIT = $10

; Free zero page on the cooperative machine. X holds the player column outside startup.
enemy_phase = $02
feet = $fb
jump_steps = $fc
previous_joystick = $fd
token_state = $fe  ; 0: absent, $11: collected with gate on, $10: collected with gate off.

* = $0801
basic_stub:
    !byte $0b, $08, $0a, $00, $9e, $32, $30, $36, $31, $00, $00, $00

entry:
    ; Stores leave the incoming flags intact until PHP. The pull balances the push
    ; before TSX samples the stock SYS stack pointer. Keep the incoming IRQ mask.
    sta incoming_a
    stx incoming_x
    sty incoming_y
    php
    pla
    sta incoming_p
    tsx
    stx incoming_sp
    cld

    lda CPU_DDR
    sta incoming_ddr
    lda CPU_PORT
    sta incoming_port

    ldy #0
capture_vic_setup:
    ldx vic_setup_offsets,y
    lda VIC_SPRITE_0_X,x
    sta incoming_vic_setup,y
    iny
    cpy #9
    bne capture_vic_setup

    ; Pack the three ranges in one RAM record. Each indexed read stays within
    ; its address page, including the last sprite pointer at $07ff.
    ldx #0
capture_sprite_positions:
    lda VIC_SPRITE_0_X,x
    sta incoming_sprite_state,x
    inx
    cpx #16
    bne capture_sprite_positions
capture_sprite_colors:
    lda VIC_SPRITE_0_COLOR - 16,x
    sta incoming_sprite_state,x
    inx
    cpx #24
    bne capture_sprite_colors
capture_sprite_pointers:
    lda SPRITE_POINTER_0 - 24,x
    sta incoming_sprite_state,x
    inx
    cpx #32
    bne capture_sprite_pointers

    lda incoming_port
    and #$f8
    ora #$06
    sta CPU_PORT
    lda incoming_ddr
    ora #$07
    sta CPU_DDR
    lda CIA2_DDRA
    sta incoming_ddra
    and #$fc              ; Bank 0 via input pull-ups; leave the PRA latch alone.
    sta CIA2_DDRA

    lda #$14
    sta VIC_MEMORY
    lda #0
    sta VIC_SPRITE_ENABLE
    sta VIC_SPRITE_DOUBLE_HEIGHT
    sta VIC_SPRITE_PRIORITY
    sta VIC_SPRITE_MULTICOLOR
    sta VIC_SPRITE_DOUBLE_WIDTH
    sta VIC_BORDER
    sta VIC_BACKGROUND

initialize_room:
    lda #START_COLUMN
    pha                   ; Keep the initial column while X draws the screen.
    lda #GROUND
    sta feet
    lda #0
    sta enemy_phase       ; Phase zero is column 18, moving right.
    sta jump_steps
    lda #FIRE_BIT
    sta previous_joystick ; Fire is initially released (active-low bit 4).
    lda #0
    sta token_state       ; No token and no note. Phase zero also selects animation frame zero.

draw_room:
    sta VIC_SPRITE_ENABLE
    lda #$1b
    sta VIC_CONTROL_1
    lda #$08
    sta VIC_CONTROL_2
    lda #$14
    sta VIC_MEMORY
    lda #0
    sta VIC_SPRITE_DOUBLE_HEIGHT
    sta VIC_SPRITE_DOUBLE_WIDTH
    sta VIC_SPRITE_MULTICOLOR
    sta VIC_SPRITE_PRIORITY
    sta VIC_BACKGROUND
    sta VIC_BORDER

    tax
    ldy #4
fill_cell:
    ; Patch the absolute stores so NMOS indexed-store dummy reads never reach color RAM.
    stx fill_screen + 1
    stx fill_color + 1
    lda #32
fill_screen:
    sta SCREEN
    lda #1
fill_color:
    sta COLOR_RAM
    inx
    bne check_last_cell
    inc fill_screen + 2
    inc fill_color + 2
    dey
check_last_cell:
    cpx #232              ; The fourth page has 232 cells, for 1000 total.
    bne fill_cell
    cpy #1
    bne fill_cell

    ldx #0
    lda #160
draw_ground:
    sta SCREEN + GROUND * 40,x
    inx
    cpx #40
    bne draw_ground
draw_ledge:
    ; Reuse X = 40 from the ground loop; the first effective address is ledge column 11.
    sta SCREEN + LEDGE * 40 + 11 - 40,x
    inx
    cpx #45
    bne draw_ledge
    lda #42
    sta TOKEN_CELL
    lda #62
    sta SCREEN + 19 * 40 + GATE_COLUMN

    lda #$50
    sta SID_FREQUENCY
    lda #$20
    sta SID_FREQUENCY + 1
    pla
    tax
    stx SID_ATTACK_DECAY ; The initial column and the required envelope byte are both 4.
    lda #$80
    sta SID_SUSTAIN_RELEASE
    lda #TRIANGLE
    sta SID_CONTROL
    lda #15
    sta SID_VOLUME

    lda #3
    sta VIC_SPRITE_0_COLOR
    lda #2
    sta VIC_SPRITE_1_COLOR
    ldy #0
first_publication:
    jsr publish_actors
    lda #3
    sta VIC_SPRITE_ENABLE

room_ready:
    ldy #4
    lda #251
leave_raster:
    cmp VIC_RASTER
    beq leave_raster
reach_raster:
    ; On PAL the only line with raster low byte 251 is line 251 itself.
    cmp VIC_RASTER
    bne reach_raster
    dey
    bne leave_raster
    jmp joystick_sample

; Return the one-way floor row for the current X and feet. Y retains the joystick observation.
floor_at:
    cpx #11
    bcc ground_floor
    cpx #16
    bcs ground_floor
    lda feet
    cmp #LEDGE + 1
    bcs ground_floor
    lda #LEDGE
    rts
ground_floor:
    lda #GROUND
    rts

enemy_columns:
    !byte 18, 19, 20, 21, 22, 23, 22, 21, 20, 19
vic_setup_offsets:
    !byte $18, $15, $10, $17, $1b, $1c, $1d, $20, $21
pre_art_end:
    !align $3f, $00, $00
sprite_art:
!macro sprite .r0, .r1, .r2, .r3, .r4, .r5, .r6, .r7 {
    !fill 39, 0
    !byte .r0,0,0, .r1,0,0, .r2,0,0, .r3,0,0
    !byte .r4,0,0, .r5,0,0, .r6,0,0, .r7,0,0, 0
}
    +sprite $18, $3c, $18, $7e, $5a, $3c, $24, $42
    +sprite $18, $3c, $18, $7e, $5a, $3c, $18, $24
    +sprite $3c, $7e, $db, $ff, $7e, $3c, $66, $42
    +sprite $3c, $7e, $db, $ff, $7e, $3c, $24, $66
sprite_art_end:

SPRITE_BLOCK = sprite_art / 64

joystick_sample:
    lda CIA1_JOYSTICK_2
    tay
    eor previous_joystick
    and previous_joystick
    and #FIRE_BIT
    sty previous_joystick
    beq move_horizontally
    lda jump_steps
    bne move_horizontally
    jsr floor_at
    cmp feet
    bne move_horizontally
    lda #4
    sta jump_steps

move_horizontally:
    ; The fire decision uses the column before this movement.
    tya
    and #$0c
    cmp #$08
    bne try_right
    cpx #PLAYER_LEFT
    beq move_vertically
    dex
    bne move_vertically  ; A legal column cannot decrement to zero.
try_right:
    cmp #$04
    bne move_vertically
    cpx #GATE_COLUMN
    beq move_vertically
    inx

move_vertically:
    lda feet
    sta previous_feet
    lda jump_steps
    beq fall
    dec jump_steps
    dec feet
    bne move_enemy        ; Even a jump from the ledge bottoms out at row 13.
fall:
    jsr floor_at
    cmp feet
    beq move_enemy        ; floor_at cannot return a row above the current feet.
    inc feet

move_enemy:
    ; A ten-step patrol encodes both position and direction. Its parity is the sprite frame.
    ldy enemy_phase
    dey
    bpl keep_enemy_phase
    ldy #9
keep_enemy_phase:
    sty enemy_phase
    lda feet
    cmp #GROUND
    bne update_token
    txa
    cmp enemy_columns,y
    bne update_token
    ldx #START_COLUMN     ; Reaching ground already implies jump_steps = 0.

update_token:
    lda token_state
    beq try_token
    cmp #TRIANGLE_GATE
    bne publish_frame
    lda #TRIANGLE
    sta SID_CONTROL
    sta token_state
    bne publish_frame
try_token:
    cpx #TOKEN_COLUMN
    bne publish_frame
    lda previous_feet
    cmp #LEDGE
    bcs publish_frame
    lda feet
    cmp #LEDGE
    bne publish_frame
    lda #32
    sta TOKEN_CELL
    lda #TRIANGLE_GATE
    sta SID_CONTROL
    sta token_state

publish_frame:
    jsr publish_actors
    cpx #GATE_COLUMN
    bne next_tick
    lda feet
    cmp #GROUND
    bne next_tick
    lda token_state
    beq next_tick
    lda #5
    sta VIC_BORDER
terminal_nop:
    nop
    jmp terminal_nop
next_tick:
    jmp room_ready

; X is the player column and Y is the patrol phase. Both survive publication.
publish_actors:
    txa
    asl
    asl
    asl
    adc #24              ; Scaling a column of at most 29 leaves carry clear.
    sta VIC_SPRITE_0_X
    lda feet
    asl
    asl
    asl
    adc #29              ; The row scaling never carries out of the byte.
    sta VIC_SPRITE_0_Y
    cpx #GATE_COLUMN     ; Only column 29 reaches pixel X = 256.
    lda VIC_SPRITE_X_MSB
    and #$fe
    adc #0               ; Carry sets bit 0 without changing any other sprite's bit.
    sta VIC_SPRITE_X_MSB

    lda enemy_columns,y
    asl
    asl
    asl
    adc #24              ; Enemy columns also scale without carrying out.
    sta VIC_SPRITE_1_X
    lda #29 + GROUND * 8
    sta VIC_SPRITE_1_Y
    lda VIC_SPRITE_X_MSB
    and #$fd              ; The patrol never reaches a ninth X bit.
    sta VIC_SPRITE_X_MSB
    tya
    and #1
    adc #SPRITE_BLOCK    ; The enemy X computation left carry clear.
    sta SPRITE_POINTER_0
    adc #2               ; The first pointer is well below the bank-0 limit.
    sta SPRITE_POINTER_1
    rts

load_end:
incoming_a = load_end
incoming_x = incoming_a + 1
incoming_y = incoming_x + 1
incoming_p = incoming_y + 1
incoming_sp = incoming_p + 1
incoming_ddr = incoming_sp + 1
incoming_port = incoming_ddr + 1
incoming_vic_setup = incoming_port + 1
incoming_sprite_state = incoming_vic_setup + 9
incoming_ddra = incoming_sprite_state + 32
previous_feet = incoming_ddra + 1
resident_end = previous_feet + 1

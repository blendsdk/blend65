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
SCREEN_CELLS = 1000
TOKEN_COLUMN = 13
TOKEN_CELL = SCREEN + 16 * 40 + TOKEN_COLUMN
TRIANGLE = $10
TRIANGLE_GATE = $11
FIRE_BIT = $10

; BASIC's homes are available after the cooperative mapping write. X holds the player column
; during play. The two pairs are private to the ordered clear; neither pair overlaps game state.
enemy_phase = $03
feet = $04
jump_steps = $05
previous_joystick = $06
token_state = $07  ; 0: absent, $11: collected with gate on, $10: collected with gate off.
screen_fill_pointer = $08
color_fill_pointer = $0a

!if ((SCREEN | COLOR_RAM) & $ff) != 0 {
    !error "The ordered clear requires page-aligned screen and color bases."
}

!macro snapshot .source, .home {
    lda .source
    sta .home
}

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

    ; Carry the original readbacks in X and Y as well as recording them. A returning stock
    ; interrupt preserves both registers and status, including between each load and store.
    ldx CPU_DDR
    stx incoming_ddr
    ldy CPU_PORT
    sty incoming_port

    ; The matched entry takes a sample every eight CPU cycles, with the write four cycles
    ; after the read. Unroll the pairs so there is no intervening counter or branch.
capture_vic_setup:
    +snapshot VIC_MEMORY,               incoming_vic_setup + 0
    +snapshot VIC_SPRITE_ENABLE,        incoming_vic_setup + 1
    +snapshot VIC_SPRITE_X_MSB,         incoming_vic_setup + 2
    +snapshot VIC_SPRITE_DOUBLE_HEIGHT, incoming_vic_setup + 3
    +snapshot VIC_SPRITE_PRIORITY,      incoming_vic_setup + 4
    +snapshot VIC_SPRITE_MULTICOLOR,     incoming_vic_setup + 5
    +snapshot VIC_SPRITE_DOUBLE_WIDTH,  incoming_vic_setup + 6
    +snapshot VIC_BORDER,               incoming_vic_setup + 7
    +snapshot VIC_BACKGROUND,           incoming_vic_setup + 8
capture_sprite_positions:
    !for .offset, 0, 15 {
        +snapshot VIC_SPRITE_0_X + .offset, incoming_sprite_state + .offset
    }
capture_sprite_colors:
    !for .offset, 0, 7 {
        +snapshot VIC_SPRITE_0_COLOR + .offset, incoming_sprite_state + 16 + .offset
    }
capture_sprite_pointers:
    !for .offset, 0, 7 {
        +snapshot SPRITE_POINTER_0 + .offset, incoming_sprite_state + 24 + .offset
    }
capture_zero_page:
    ; Save the actual borrowed homes before selecting the BASIC-out mapping or writing any
    ; of them. The zero-page loads shorten the interval to seven cycles per pair.
    !for .home, enemy_phase, color_fill_pointer + 1 {
        +snapshot .home, incoming_zero_page + .home - enemy_phase
    }

    tya
    and #$f8
    ora #$06
    sta CPU_PORT
    txa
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

    ; The low bytes stay zero. Y visits each of the first three pages in full and then
    ; only offsets 0–231 on the last page. For each indexed store, the discarded NMOS
    ; read and final write address the same screen byte or Color RAM nibble; no carries
    ; reach the page byte, and neither read changes device state.
    sta screen_fill_pointer
    sta color_fill_pointer
    tay
    ; Enter through the same page advance used on Y wrap. No pointer is used before it
    ; reaches its first page.
    ldx #(>SCREEN - 1)
    lda #(>COLOR_RAM - 1)
    sta color_fill_pointer + 1
fill_next_page:
    inx
    stx screen_fill_pointer + 1
    inc color_fill_pointer + 1
fill_cell:
    lda #32
fill_screen:
    sta (screen_fill_pointer),y
    lda #1
fill_color:
    sta (color_fill_pointer),y
    iny
    beq fill_next_page
check_last_cell:
    cpy #<(SCREEN + SCREEN_CELLS)
    bne fill_cell
    cpx #>(SCREEN + SCREEN_CELLS)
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
    bcs move_horizontally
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
    bcc move_enemy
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

!macro enemy_patrol .scale, .offset {
    !byte .offset + .scale * 18, .offset + .scale * 19, .offset + .scale * 20
    !byte .offset + .scale * 21, .offset + .scale * 22, .offset + .scale * 23
    !byte .offset + .scale * 22, .offset + .scale * 21, .offset + .scale * 20
    !byte .offset + .scale * 19
}

enemy_columns:
    +enemy_patrol 1, 0
enemy_pixels:
    ; Store the VIC X coordinates in space available before the aligned art.
    +enemy_patrol 8, 24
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

; Return carry clear if the player is supported, preserving X and Y. Feet stay in rows 13–20.
floor_at:
    lda feet
    cmp #LEDGE
    bne ground_floor
    txa
    sbc #11               ; The equal compare set carry; columns below 11 wrap above the span.
    cmp #5
    rts
ground_floor:
    lda #GROUND - 1
    cmp feet              ; Only ground-level feet exceed this value.
    rts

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
    adc #0               ; Set bit 0 if needed; the even value plus at most one cannot carry out.
    sta VIC_SPRITE_X_MSB

    lda enemy_pixels,y
    sta VIC_SPRITE_1_X
    lda #29 + GROUND * 8
    sta VIC_SPRITE_1_Y
    lda VIC_SPRITE_X_MSB
    and #$fd              ; The patrol never reaches a ninth X bit.
    sta VIC_SPRITE_X_MSB
    tya
    and #1
    adc #SPRITE_BLOCK    ; Carry is still clear from the player high-X update.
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
incoming_zero_page = incoming_ddra + 1
previous_feet = incoming_zero_page + 9
resident_end = previous_feet + 1

# Ledge Room

A one-room C64 platformer for measuring Blend65 against hand-written 6510
assembly. The first target is `c64-pal-prg-kernal-6581` in VICE 3.10. Use
joystick port 2: left and right move, and a new fire press jumps. Collect the
token above the ledge, avoid the moving enemy, and reach the right-hand gate.
The border turns green on completion. Reset the machine to play again.

From the repository root, after `yarn build`:

```sh
node packages/cli/dist/bin.js run --project examples/ledge-room/blend65.json
yarn vitest run --config vitest.vice.config.ts test/measurements/ledge-room-vice.spec.test.ts
```

The replay builds each compiler mode through the public compiler API, assembles
the independent ACME twin, and runs each artifact serially in pinned VICE. It
reports complete PRG size, compiler resource counts and the PAL raster-line
distance modulo 312 from just before the joystick sample to the final sprite
pointer write. See [the first measurements](measurements.md).

## Behavior contract

The room uses the stock screen at `$0400` in VIC bank 0, character ROM and
standard text mode. Blank screen cells use screen code 32 and color 1. The
ground is row 20 across all 40 columns; the ledge is row 17, columns 11–15.
Both use screen code 160. The token is screen code 42 at row 16, column 13.
The gate uses screen code 62 at row 19, column 29. Rows and columns start at zero.

At startup the player is at column 4 with feet at row 20. The enemy starts at
column 18, feet at row 20, moving right. The initial border and background
are black. Two unexpanded, single-color sprites represent the player and
enemy, with colors 3 and 2. A sprite at column `x`, feet row `y`, is published
at pixel coordinates `24 + 8*x`, `29 + 8*y`. Both sprites alternate their two
frames on each game update, beginning at frame zero.

For each 64-byte frame, rows 0–12 are transparent. Rows 13–20 use the
following eight row values in the first byte, with the other two bytes transparent.
Byte 63 is zero.

| Frame | Row bytes, hexadecimal |
|---|---|
| Player 0 | `18 3C 18 7E 5A 3C 24 42` |
| Player 1 | `18 3C 18 7E 5A 3C 18 24` |
| Enemy 0 | `3C 7E DB FF 7E 3C 66 42` |
| Enemy 1 | `3C 7E DB FF 7E 3C 24 66` |

The intended PAL cadence is one update every four frames. The program counts
four completed polls for a new occurrence of raster line 251 before sampling
port 2 once. The replay verifies the poll count; it does not prove that the
polling loop catches every frame.
The following steps describe the observable state at the next update boundary:

1. Move the player one column left or right if exactly one direction is pressed;
   clamp to columns 2–29. A new fire press starts a four-step jump only if
   the player was supported before horizontal movement and was not already
   jumping. The previous fire
   state updates on every playing tick.
2. Move the player up one row per jump step. Otherwise fall one row when
   above the applicable floor. The ledge is the floor when the new column
   is 11–15 and the feet are already at or above row 17. Else use row 20.
3. Move the enemy one column within 18–23, reversing at each endpoint.
   If the player's feet are at row 20 in the enemy's new column, reset the
   player to column 4, feet row 20, with no pending jump steps. Keep any token.
4. On landing at column 13, feet row 17 from above, collect the token once and erase its
   screen cell. Sound one SID voice-1 triangle note (frequency `$2050`,
   envelope `$04/$80`, volume 15). Raise the gate bit on collection, then
   lower it on the next update. The gate writes occur after actor movement
   and before sprite publication. No tune player or custom interrupt is used.
5. At column 29, feet row 20, with the token collected, turn the border green
   (5) and keep the last published room state. Stop updating the game. The
   program does not return to BASIC.

The stock KERNAL interrupt route stays available. A comparison must keep
the same input cadence, display and SID effects, and skip only work proved
unobservable under this contract. Sprite block numbers may differ with
placement; compare the sprite bytes or frame identity they select.

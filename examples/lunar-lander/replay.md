# Needle Ridge replay: one landing, then a crash

Start a new game with the joystick in port 2. Keep the stick centered
throughout. **Hold fire for frames 144–193 of the first flight only.**
The frame numbers below count joystick samples, starting at 1 on each
launch. The first sample follows the initial white ship at (172, 82).
The game samples once per PAL frame during flight.

| Flight       | Frames (inclusive) | Input    |                                   Duration |
| ------------ | ------------------ | -------- | -----------------------------------------: |
| 1            | 1–143              | Released |                                 143 frames |
| 1            | 144–193            | Fire     |                                  50 frames |
| 1            | 194–203            | Released |                                  10 frames |
| Intermission | 1–60               | Released | 60 steps, then keep released during redraw |
| 2            | 1–182              | Released |                                 182 frames |

Read each row **after** the indicated step. X and Y are sprite 0 coordinates
(`$D000` plus the high bit from `$D010`, and `$D001`). The midpoint of the
skids in bitmap pixels is (X − 12, Y − 34). Fuel is the length of one green
middle line in pixels. Speed is downward in 1/128 pixel per frame.

| Flight | Frame |   X |   Y | Speed | Fuel | Score | Lives | What to look for           |
| -----: | ----: | --: | --: | ----: | ---: | ----: | ----: | -------------------------- |
|      1 |     1 | 172 |  82 |     1 |  128 |    00 |     3 | White ship                 |
|      1 |    64 | 172 |  98 |    64 |  128 |    00 |     3 | Coasting                   |
|      1 |   143 | 172 | 162 |   143 |  128 |    00 |     3 | Red speed arrow            |
|      1 |   144 | 172 | 163 |   141 |  127 |    00 |     3 | First burn, yellow ship    |
|      1 |   160 | 172 | 179 |   109 |  111 |    00 |     3 | Still too fast             |
|      1 |   193 | 172 | 198 |    43 |   78 |    00 |     3 | Last burn                  |
|      1 |   202 | 172 | 201 |    52 |   78 |    00 |     3 | One pixel above the pad    |
|      1 |   203 | 172 | 202 |    53 |   78 |    01 |     3 | Green ship, soft landing   |
|      2 |    64 | 172 |  98 |    64 |  128 |    01 |     3 | New hills, pad on the left |
|      2 |   144 | 172 | 163 |   144 |  128 |    01 |     3 | Falling without thrust     |
|      2 |   182 | 172 | 210 |   160 |  128 |    01 |     2 | Explosion on the slope     |

## Repeating the check

For frame-accurate input in VICE, start with `-controlport2device 37`
(port simulation). Use the binary monitor's **Joyport set** command
(`0xA2`, port index 1) with `$1F` for released and `$0F` for fire.
Watch for a store of 82 to sprite Y (`$D001`) at launch. Then watch reads
of `$DC00`, numbering the first read 1. VICE stops **after** a read, so
set fire at stop 143 and release at stop 193. At the next stop after each
step, the sprite and gauges show the completed step. Keep the stick
released across the redraw; flight 2 starts on the first read after the
ship returns to (172, 82).

Leave the joystick alone for two more flights. Both repeat the second
crash, leaving **GAME OVER** and score 01. Press fire to restore the
first landscape, a full tank, three lives and score 00.

## Timing observed in VICE

Both `none` and `size` ran in VICE 3.10 `x64sc` with PAL video (MOS 8565),
KERNAL 901227-03 and a 6581 SID. The joystick reads were one PAL frame
apart during flight. The check used the raster position and CIA1 timer A
to count frames and read the sprite registers and bitmap to check play.
It required no game memory edits.

The last step of the pause prepares the next screen. In this replay the
interval from that step's joystick read to the next read was 66 frames
for the new landscape, 3 for a retry and 2 for GAME OVER. Flight physics
stays paused while drawing. Count from launch when repeating the inputs.

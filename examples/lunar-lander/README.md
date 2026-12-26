# Lunar Lander: Needle Ridge

Set both skids on the gold strip. Your first approach is straight down.
Let the ship fall for a while, then hold fire to brake. On later approaches,
push towards the pad early and push the other way to cancel your drift.
The side jets do not use main fuel.

Build from this directory with `blendc build --project blend65.json`.
The default is `none` on `c64-pal-prg-kernal-6581`. Load and run the resulting
PRG on a PAL C64. Flight begins automatically after the landscape is drawn.
See the [frame-by-frame replay](replay.md) for a first landing and a crash,
and [authoring notes](friction.md) for the placement constraints encountered.

## Controls and instruments

Use joystick **port 2**. Left and right accelerate sideways. Release to
coast. Fire applies upward thrust while fuel remains. After **GAME OVER**,
fire starts a new game. A held button counts; there is no release requirement.

Read the top eight pixels from left to right:

| Bitmap x (inclusive) | Instrument                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 8–135                | Green tank. The two middle lines contain one pixel per remaining fuel unit, filled from the left.                                            |
| 144–231              | Vertical speed. Each dot to the right adds 16 velocity units. The arrow points up when climbing, down otherwise. Red means too fast to land. |
| 248–263              | Gold score, from 00 to 99.                                                                                                                   |
| 280–303              | One cyan ship per life, including this flight.                                                                                               |

## Flight rules

Coordinates start at the upper left of a 320×200 high-resolution bitmap.
Right and down are positive. Positions use **128 units per pixel** and
velocities use the same units per frame. Every launch starts with the
midpoint between the feet at (160, 48) pixels, both speeds zero and 128 fuel.
A new game starts with three lives, zero points and seed 0.

One flight step starts at the PAL raster crossing into line 256. The game
reads the joystick once and follows this order:

1. Decide whether to burn from fire and the fuel at the start of the step.
   Left adds −3 to horizontal speed; right adds +3. Both together cancel.
   Clamp speed to [−128, 128], then add it to x. If x leaves [12, 308]
   pixels, snap to the nearest limit and zero the horizontal speed.
2. Gravity adds +1 to vertical speed. A burn spends one fuel unit and adds
   −3, for a net −2. Clamp speed to [−96, 160] and add it to y. Above
   the ceiling at y = 32 pixels, set y to 32 and vertical speed to zero.
3. Keep the fractional position for the next step. For display and contact,
   round both coordinates down to whole pixels X and Y. Move sprite 0 and
   update the gauges. The arrow occupies column `18 + floor(abs(speed)/16)`
   in the 40-cell row. A burn turns the white ship yellow and gates SID noise.
4. Test **only** the two probes (X − 8, Y) and (X + 8, Y). Contact occurs
   if either reaches or passes the surface at its x. A landing requires
   both x coordinates inside the gold pad, vertical speed **0 through 80**
   and horizontal speed **−48 through 48**, all inclusive. Any other
   contact is a crash. There is no bounce or correction of the final position.

A landing scores one point (99 rolls over to 00), turns the ship green
and plays a chime. A crash costs one life and replaces the ship with a
flashing explosion and falling noise. Contact starts a 60-step pause.
Each following frame decrements the counter instead of advancing flight.
At 40 the sound releases; at 10 the explosion disappears. At zero, a
surviving pilot launches again, with new hills after success or the same
hills after a crash. With no lives, the game writes GAME OVER at (120, 96)
and waits for fire. Drawing a fresh landscape blanks the display and takes
place outside flight time. The next flight starts at the next frame wait.

## Landscape and screen

After each success advance the seed with `(5 * seed + 17) mod 256`.
The low two bits select a pad left edge from `[128, 64, 192, 96]` pixels.
Each pad is 64 pixels wide with its top at y = 168. For the first pad,
the valid midpoint range is X = 136 through 183.

Terrain uses a separate byte starting at `(seed + 41) mod 256` and the
same recurrence, advancing before each use. The first 48 draws place stars.
Then build 8-pixel diagonals from the pad out to the left edge, then from
the pad out to the right. Each side begins at height 168. A set high bit
raises the next edge by 8 pixels, otherwise it drops by 8. Force a drop at
120 and a rise at 184. From an edge at height h, the outward pixels are
h−1 through h−8 on a rise, h through h+7 on a drop. The same values draw
the ridge and decide contact.

The VIC bank starts at `$8000`. The ship and burst occupy `$8000` and
`$8040`; the screen matrix is at `$8800`, sprite pointer at `$8BF8` and
bitmap at `$A000`. Sprite 0 is an unexpanded 24×21 single-color image.
Its bitmap origin is (X − 12, Y − 16), so the VIC position is
(X + 12, Y + 34), initially (172, 82). Both skids are on sprite row 16.

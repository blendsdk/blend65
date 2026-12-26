# Lunar Lander: independent check of `expert/lander-size.asm`

Verdict: **correct**. 1,781,937 comparisons in the simulator and 2,180 stops in VICE 3.10 without a difference in lasting state.

- `verify.sh [seed] [1 = short]`: simulator with the real KERNAL interrupt and a beam model (`run-seed7.txt`)
- `mutants.sh`: 11 planted errors, all noticed (`mutants.txt`)
- `vice_replay.py` (start through `heavy.sh`) and `vice_look.py`: `vice.txt`, `vice-details.txt`

Corrections to `expert/attribution.md`: 17 variable bytes leave RAM, not 13. A third store difference is missing there: `drawMoon`
writes the colour of a star's cell a second time with the same value (48 stores, screen off).
The 197 replay cases are 196 flight steps faster than 80 (cyan store left out) and one new landscape.

Assumptions the source does not state:

| Assumption | Can a compiler prove it? |
|---|---|
| drift stays in -131..131 and fall in -98..161 before the clamp, so one low byte serves both limits | yes: ranges over all writers, `launch` included |
| fuel <= 128, points <= 99, lives <= 3, wreck = 0 at contact | yes for the first three; wreck needs the link with delay |
| pad is 8, 12, 16 or 24 and center 12..308, so `onPad` needs only the low byte | yes, with sets of table values |
| y never reaches 308 pixels (shared upper limit; the carry in `show`) | not by ranges alone: needs surface <= 191 and the stop at contact |
| x, y, drift and fall are free while a landscape is drawn | yes: every path runs `launch` first; no interrupt routine in the program |
| the high byte in `c+1` stays $88 between frames | yes, with facts carried across calls and frames |
| $02-$17 are left alone by the KERNAL | no proof, a platform contract; confirmed here with the ROM |
| soil may be drawn in another order | yes: ordinary arrays, only peek/poke are ordered; needs index ranges, because arrays may not overlap |
| surface starts 8 past a page, sprites at block 0 | yes: own placement and pinned addresses |

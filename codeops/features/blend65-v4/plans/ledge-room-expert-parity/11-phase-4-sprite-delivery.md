# Phase 4 — Sprite coordinates and pointer delivery

Baseline: `24ebc451`, tree `afd04e6053ca2a1ff6912e1af9c73f3dc0cf90d5`.
Context: PAL C64 NMOS 6510, VIC-II 6569, SID 6581, CIA model 0, stock KERNAL
901227-03 and VIC bank 0, ACME 0.97, VICE 3.10. Authority: Specification 4.0
and qualified expert `2.0.4` at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`.

## Independent tests

The public oracle, SHA-256
`fe1b3463612edbff9b02b8e43b72c927b8c7d8dce5928efb3a345e20aa9c7d1b`,
recorded four independent high-byte-rotation failures and two pointer-reload
failures, with the whole-file cost control passing on the baseline. All seven
public cases passed with the two transformations. The native oracle SHA-256
`fb0877095318e760bbd06669cc209dce2040004d24607a9eff2caf2ce4338957`
recorded seven baseline controls, including the typed alternate-screen
stimulus. The runtime `$0200` result clears bit 8; the known literal-only
form still sets it and remains separately owned.

The independent review found a qualification gap: the exhaustive frozen
fixture directly reads and writes VIC registers without an art proof. Its
passing results cover fallback. A separate public 729 B output selected
`:sprite-coordinates`, SHA-256
`a6ce8004a464a06f112af9d4b275f569b7e009fb6e83c1868ef73df06735e4eb`.
Its ACME listing reassembles to identical bytes and has both projected
producers. The authentic SYS launch reached that exact body. With the
monitor supplying input and status and collecting effects, 512 executions
covered all 256 inputs independently at both sites and both carry seeds.
Every execution matched X/Y stores, the single shared read/write per
site, sibling bits, exit flags and stack state at the device effects.
Concatenated raw trace SHA-256:
`94e226189b214a50085a27bf81d4397d593fb6229fef82995ac8580a4c05d0cb`.
The frozen fixtures remain in the gate as independent behavior controls.
The disposable native probe copies `coordinateSource` from the host fixture,
assembles the emitted listing with `acme --strict-segments -f cbm`, and uses
the public selected `Game.main` and restore symbols (`$0953`, `$09BF`) in
eight serial monitor batches of 64 executions. Each batch enters through SYS.
Subsequent rows restart the main body from its return boundary with the live
stack unchanged. The monitor seeds `$C100–$C102`, `$D010`, and binary P at
each restart and traces the input load and the eight device accesses.

## Closed artifact movement

Both named locals keep their original, separately live two-byte homes. The low
byte and ninth bit replace full-word intermediate products; the next use in
each case is a fixed sprite slot. Observable full-word consumers and intervening
status and call boundaries retain general lowering. The pointer change feeds a
sole adjacent fixed default-screen store from the already selected accumulator
value. Final typed device and raw-memory observers run against actual layouts.

| Recipe | Complete PRG | Resident RAM | ZP | Generated stack | Scratch |
|---|---:|---:|---:|---:|---:|
| `none` control | 2,335 B | 2,424 B | 2 B | 6 B | 0 B |
| Phase 3 dead-restore incumbent | 1,857 B | 1,950 B | 10 B | 6 B | 0 B |
| Coordinate trial | 1,793 B | 1,880 B | 10 B | 6 B | 0 B |
| Coordinate and pointer trial | 1,729 B | 1,816 B | 10 B | 6 B | 0 B |

The new trial leads `size`, `balanced` and `speed` under their existing
objectives. The 2,375 B ordinary and 2,183 B earlier-art full-restore
contenders remain separately feasible. Whole-path timing remains `unknown`.
The best complete PRG remains 623 B above the 1,106 B ceiling.

All three optimized modes emit SHA-256
`ede3def72c6235b4debe979b967051a9fa124d7b5ab0964e057bbc88af65e337`;
`none` remains
`c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327`.

ACME reassembles the compared artifacts byte-for-byte. The actor publication
routine shrinks from 233 to 143 B: −39 B per coordinate and −12 B for the
two redundant pointer store/reload pairs. The fill drops from 40 to 2 B.
Total: −90 B code and −38 B fill. The exact 256 art bytes move from
`[$0E40,$0F40)` to `[$0DC0,$0EC0)`; initial pointers `$39/$3B` become
`$37/$39`. The 149 startup instructions still occupy `[$080D,$09A7)`, 410 B,
at the same PCs and widths. The 58 private snapshot targets and nine
global-initializer targets are the only relocated entry operands. The
snapshot range moves from `[$0F49,$0F83)` to `[$0EC9,$0F03)`.
The six removed logical homes are the two word products, two word sums
and two saved pointer bytes in `publishActors`. The RAM SFA arena falls from
18 B at `[$0F83,$0F95)` to 12 B at `[$0F03,$0F0F)`. This accounts for
the additional six resident bytes beyond the 128 loaded bytes saved.

The initial coordinate sequence used `ROL A; CLV` to materialize the ninth
bit and restore overflow. Independent machine review found the equal-byte
`ADC #$00` sequence after `LDA #$00`. In binary mode this materializes the
same bit, clears both carry and overflow and saves two clocks per producer.
The final coordinate windows are 19 B and 26 nominal CPU clocks each, down
from 58 B and 88 clocks each. The two pointer pairs remove another 16 clocks.
The local actor reduction totals 140 nominal clocks; this does not establish
a whole-path deadline.

The affected checkpoint before this equal-width substitution passed 2,491
compiler tests (two existing skips), 101 public/integration cases, and all
32 serial native cases. Final evidence is separately bound to the exact
equal-width replacement: build/typecheck, 8 focused public cases, 12
serial native cases, and the candidate-active proof above pass. The native
set includes all four public winning playthroughs and the historical twin.

## Exact startup and ordered effects

The final Room artifact and the Phase 3 incumbent match all 122 timed
startup capture/use events, including the latch-444 retained NMI case.
Stock DDRA remains `$A7→$A4` at +456/+466 clocks; retained NMI writes
`$87` at +487, then the entry reads `$87` and writes `$84` at +505/+515.

Both paired neutral runs match 2,164 ordered application effects, including
the independently expected 2,000 screen/Color RAM stores. The pointer
values refer to the same 64-byte frames at the verified new addresses.
Each trace has eight groups of four actual waits and the sample in the
fourth frame. Only frame 160 misses; the exact stock IRQ covers its whole
line-251 window, with the same `$09DA` polling read immediately before and
after. Samples can move by up to eight clocks within the accepted frame.

| Seed | Baseline trace SHA-256 | Final trace SHA-256 |
|---|---|---|
| Stock | `e7167c8d58a991e4460062b2dfac8249580cfa65fbdf36aecee25587bb25efaa` | `429d603ef0672f90e158b9cdfc3b36ad5273b915fae8840166314d5e139bd1f9` |
| Latch 444 | `d7768e0af9f6f1818c7af3e3801623c9c04b0b084f660f0988baf6bd5f4975d9` | `e91ce02f8e004963371d2673b971760c087789c0d40c41963d66cb678fd2998c` |

An isolated returning pointer build selected `:sprite-pointers`, 668 B,
SHA-256 `1c3193ef6e48d85dc1051d5bc9755860eb5b6650596d14917912c2f5ce6361fb`.
The 680 B baseline and selected output both entered SYS in raster line 40,
with the first two sprite enables set, sprite Y set to 40 and pointer
bytes `$60/$61`. Both publish `$34/$36` to the stock table and return to
the actual BASIC continuation after restoring the same addresses, values
and order. This checks CPU writes and caller state without claiming
inactive inherited DMA or unchanged unscheduled display pixels.

Evidence is **VICE-verified / hardware-unverified**. Unrestricted native
firmware timing, reentry and aggregate interrupt stack remain unknown.

## Remaining loaded bytes

| Component | Compiler | Expert | Difference |
|---|---:|---:|---:|
| PRG header and BASIC stub | 14 B | 14 B | 0 B |
| Startup and initial setup | 410 B | 371 B | +39 B |
| Application code and tables | 1,047 B | 462 B | +585 B |
| Alignment fill | 2 B | 3 B | −1 B |
| Sprite art | 256 B | 256 B | 0 B |
| Complete PRG | 1,729 B | 1,106 B | +623 B |

The compiled `drawRoom` body is 337 B. The expert `draw_room` through
`first_publication` spans `[$0995,$0A26)`, 145 B, in the hash-pinned image.
The 192 B difference identifies the drawing region, rather than a projected
standalone saving for changing the loops. Compiled `movePlayer` and `playFrame`
use 241 B and 153 B respectively. The 143 B compiled actor body compares with
64 B of expert actor code, which can reuse proved small columns, a table of
pre-scaled enemy positions, and register-resident gameplay values. Neither
the 39 B startup difference nor the remaining application differences are
established savings.

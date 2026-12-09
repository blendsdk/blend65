# S1: body placement and memory unit updates

The unchanged public Ledge Room `size` build is **1,314 B**, down **19 B**
from the 1,333 B `3190fa3c` incumbent. The independently qualified expert PRG
is **1,106 B**. T-304 stays at **36/37**; the frozen ST-10 fails only at
`1314 <= 1106`. DEF-21 remains open at **208 B**.

## What changed

| Change | Effect | Proof |
|---|---|---|
| The five byte unit updates (`feet` ±1, `jumpSteps − 1`, `enemyColumn` ±1) become NMOS `INC`/`DEC abs` instead of `LDX m; INX/DEX; STX m` | 7→3 B and 10→6 cycles each; −20 B, all before the sheet | Plain private RAM under AR-13: no interrupt route, no device or raw access to these bytes. N/Z are unchanged; the final continuation proof discharges A, X, C and V at every window. Blocks holding proved register positions are left alone. |
| The bodies that precede the 64-byte-aligned sheet are chosen by remainder search over the final body sizes | Fill before the sheet 20→1 B instead of absorbing the saving | Only whole bodies move: each keeps its size and block offsets; `main` stays first after entry; storage is re-closed through the existing shared transaction. One trial is closed, only when its prediction beats every priced placement. |

New candidate: `…:frame-register-state:tight-bodies:memory-unit-updates:sprite-between-bodies`.
The 1,333 B `…:tight-bodies:sprite-before-suffix` incumbent stays feasible and
pinned, as do all earlier entrants.

## Selected artifact

Independent ACME 0.97 assembly reproduces the public image, SHA-256
`3441aa1bd0553cbff7be1fe350308ce3598eae9578f654f0c6372b7cb7407452`.

| Linked extent | Range |
|---|---|
| `main` | `$09A7–$09DB` |
| `floorAt` | `$09DC–$09F0` |
| `publishActors` | `$09F1–$0A4A` |
| `playFrame` | `$0A4B–$0ABA` |
| `finishRoom` | `$0ABB–$0ABE` |
| Fill | `$0ABF` |
| Sprite sheet, 256 B | `$0AC0–$0BBF` (pointers `$2B–$2E`) |
| `drawRoom` | `$0BC0–$0C50` |
| `movePlayer` | `$0C51–$0CE4` |
| `moveEnemy` | `$0CE5–$0D20` |
| Globals, startup state | `$0D21–$0D63` |

Zero page, resident RAM, generated stack and scratch are **10 / 1,393 / 6 /
0 B** (incumbent 10 / 1,412 / 6 / 0). `none` 2,335 B `c89bd57c…`,
`balanced` and `speed` 1,589 B `cc599d2c…` are byte-identical.

## Timing

Gameplay ticks are 2–16 nominal cycles faster, but this is not a
no-slower-path result: drawing is slower (below). The raster poll keeps its
origins and branches. Each executed update saves 4 cycles; four `movePlayer` and four
`playFrame` branch sites stop crossing pages; two new `moveEnemy` crossings
(0–2 cycles) are outweighed by its update saving. The initial screen and
Color RAM fill now crosses a page on its taken loop branch: **+996 cycles
once** during drawing. With today's sizes the selected subset is the only one
with 1 B of fill, and avoiding the crossing costs 1 B, so `size` keeps the
bytes. A page-crossing tie break for equal fills is tracked on
[blend65#247](https://github.com/blendsdk/blend65/issues/247).

The new recipe adds exactly three closures (ordinary, earlier suffix and
between-bodies placement); every other recipe and contender is unchanged.

## Exact runtime

Serial VICE 3.10 on the exact image:

| Run | Result |
|---|---|
| Fixed 28-update win, incumbent and selected | Both pass; largest raster span 10 lines in both |
| Ordered effect differential | 8,431 events each; every device, capture, screen and Color RAM event identical in order once plain game RAM (AR-13) and the firmware's CPU-port housekeeping are set aside |
| Matched entry, stock and retained latch-444 NMI | Identical: stock captures DDRA `$A4`; latch-444 handled once, application writes `$84`, handler writes `$87`, ICR `$81` |
| Public emulator suites | 41/41: Ledge Room win, equivalent reference, player guard and snapshot, actor publication and wrap, ordered fill |

The status is **VICE-verified / hardware-unverified**.

## Verification and approvals

An implementation-blind specification witness,
[`body-placement-size.spec.test.ts`](../../../../../test/rd06/body-placement-size.spec.test.ts)
(SHA-256 `fb06fa5faba71a7660d45252e5bc8d1e836bae3e8ee6afc2366150264d64417f`),
was RED at 1,333 B and 1,412 B resident RAM before the change and passes now.

New implementation tests cover the fold (operand, NMOS read and two writes,
N/Z only, refusals for live X, A and C, a hardware operand and an interrupt
writer) and the placement (brute-force optimum, no proposal once minimal,
fixed-body refusal, and the whole-body guard with a mutation check).

Under the standing authority (AR-10) the
[cost fixture](../../../../../packages/compiler/test-support/sprite-suffix-cost-fixture.ts)
gains one entrant; the [cost reversal](../../../../../test/rd05/vic-sprite-cost-reversal.impl.test.ts)
keeps all eleven earlier entrants, pins the 1,333 B winner as a retained
incumbent with a strict comparison and moves its public equality and selected
ID; the [actor wrap](../../../../../test/rd06/actor-publication-wrap-vice.impl.test.ts),
[frame delivery evidence](../../../../../test/rd06/frame-delivery-evidence.impl.test.ts)
and [frame register evidence](../../../../../test/rd06/frame-register-evidence.impl.test.ts)
selectors accept the new winner.

Independent reviews: the correctness review found no miscompile and asked for
a documented tie break, stronger fold tests and non-vacuous placement tests
(RV-001–003, applied and closed on recheck). The SFA/ABI audit found no issues: no new storage,
stack or zero page demand, storage re-closed after relocation. The platform
audit found no issues and measured the timing above. The emitted-code audit
found no correctness issue and confirmed the 19 B and the 1 B minimum fill;
it recorded the cold drawing cost (MC-001) and a larger existing gap in actor
publication, 90 B against 64 B (MC-002), now a design lever.

**Task verify:** `yarn build`, `yarn typecheck`, targeted Prettier; 17
directed compiler files, 160 cases; the 16-file Room integration set; the
serial VICE runs above; frozen ST-10 in isolation.

Authority: frozen Specification 4.0; AR-10, AR-11, AR-13, AR-14; expert 2.0.4
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`; PAL 6510/6569/6581, VIC bank 0,
CIA model 0, KERNAL 901227-03, ACME 0.97, VICE 3.10.

# S3 spike: hot globals in borrowed zero page

> **Status**: Spike complete; the compiler shape needs a user decision (AR-14).
> **Baseline**: public `size` 1,297 B at `bbc99e0c` / `10dab4fa`, SHA-256
> `cdf5c1196b7776b1c3b5a9fc654c69c15075021b42e46ee8b4dd9855efaf3011`.

## Runtime: hand probe

The S2 image borrows `$02–$0B` and captures `$03–$0B` at entry. Code uses
`$02–$05`, `$08` and `$0A`; `$06`, `$07`, `$09` and `$0B` are captured but
never accessed. The probe takes the exact S2 source, binds `feet`,
`playerColumn`, `enemyColumn` and `jumpSteps` to `$06/$07/$09/$0B`, rewrites
the 33 non-initializer accesses to zero page, keeps the four initializer
stores absolute (`STA $00nn`), and packs the bodies with the same remainder
rule the compiler uses. Two controls reproduce S2 byte for byte: the packer
in S2's own order, and the sprite block number written as a label expression.

| Measure | Result |
|---|---|
| Size | **1,264 B** (−33 B), SHA-256 prefix `ce17a68d9db4ce0e` |
| Body sizes | `publishActors` 90→87, `playFrame` 112→107, `movePlayer` 131→115, `moveEnemy` 60→51; others unchanged |
| Placement | Minimum fill still 1 B; earliest sheet `$0A80` after `main`, `floorAt`, `publishActors`, `finishRoom`, `moveEnemy` |
| Capture order | Every capture (`$03…$0B`) precedes the initializer stores |

Serial VICE 3.10 against S2:

| Run | Result |
|---|---|
| Fixed 28-update win | Pass; largest raster span 9 lines (S2: 10) |
| Nine globals at 28 frame entries and the win; screen; Color RAM | Identical to S1 and S2 |
| Ordered device, capture and screen differential | Identical, including the startup capture reads of the four bytes |
| Matched entry, stock and retained latch-444 NMI | Identical: DDRA `$84`, handler `$87`, ICR `$81` |

The runtime premise holds: −33 B with unchanged captures and device effects.

## Compiler: what the approved shape meets

The approved shape releases the proved-dead homes at projection, then gives
the freed bytes to the hottest eligible globals as permanent owners. Paths are
under `packages/compiler/src/`.

| Check | Evidence | Effect |
|---|---|---|
| Projection never reads `unmaterializedHomes`; dead homes stay reserved | `storage/selection.ts:572–753` | New release rule needed |
| Frame delivery requires the stage home at its original zero page address | `services/size-frame-delivery.ts:217–266` | Rejects a released stage |
| Frame delivery expects `requiredStorage` minus only the call-first releases | `services/size-frame-delivery.ts:202–206, 254` | Must learn the new releases |
| Saved-input observer requires the `right` home to exist | `services/size-observer-input-guards.ts:310–311, 355` | Rejects a released `right` |
| Saved-input observer admits the column only at `$0400–$CFFF` | `services/size-observer-input-guards.ts:308–309`; `services/size-observer-raw-layout.ts:97–100` | Rejects `playerColumn` in zero page |
| Startup authentication: initializer labels must be BSS at `$0200` or above | `services/size-observer-c64-effects.ts:15–67, 179–184` | Rejects `STA $00nn` as a label or as a number |
| Startup comparison deep-equals the unsorted `borrowedZeroPage` array | `layout/startup.ts:162–173`; `services/size-selection.ts:1325, 1371` | Order changes when a home becomes data |
| The only zero page route marks a global `zeropage` | `services/zero-page-globals.ts:12–86` | No ordinary-global route exists |
| INC/DEC folds, call-first comparisons and actor publication exclude `zeropage` globals and need absolute operands | `machine/byte-unit-updates.ts:20–58`; `machine/actor-publication-shape.ts:213–230` | S1, S2 and the actor recipe would stop matching |
| Debug evidence lists symbols from the inventory; a released request has none | `services/evidence-records.ts:719–728`; precedent for retained `notMaterialized` symbols at `954–1012` | Two root tests pin one unavailable symbol each for the stage, `fire` and `remaining` |

The alternative of keeping the homes reserved and overlaying the globals on
them is the case the challenge ruled out ("an unmaterialized home is not a
free byte").

## Observed: the existing `zeropage` route

Scratch copies of the room declare globals in a Spec 4.0 `zeropage { }`
block, the only existing zero page route, and build `size`:

| Source change | `size` | Selected |
|---|---|---|
| none | 1,297 B | full recipe chain |
| one initialized global (`enemyColumn` or `feet`) | 2,380 B | `canonical`: every size candidate fails startup authentication |
| all four hot globals, initialized | 2,395 B | `canonical` |
| `jumpSteps` without an initializer | 1,473 B | loses `two-pointers`, `direct-actor-publication`, `byte-unit-updates` and the frame recipes |

The uninitialized variant passes startup, which isolates the initializer
store as the startup cause. The idiomatic source form therefore costs 176 to
1,098 B today. This is a defect independent of automatic promotion, filed as
[#249](https://github.com/blendsdk/blend65/issues/249) with the measured path
to the win.

## Decision rule outcome

The design's stop rule applies: the approved shape needs more than two
observers relaxed (frame delivery, saved-input, startup authentication,
startup order) plus three matchers widened, and the overlay route puts a
global on a still-certified home. S3 therefore returns to the user under
AR-14, and S4 runs first.
